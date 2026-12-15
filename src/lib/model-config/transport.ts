import { applicationAPIMartImages } from "./apimart-image-policy";
import "server-only";
import { guardChannelSubmission, assertAcceptedImageReadOnly } from "./channel-availability";
import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { HttpsProxyAgent } from "https-proxy-agent";
import { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { privateModelHost, modelMetadataHost, validateModelEndpoint, type ValidationOptions } from "./schema";
import { ModelConfigError } from "./types";
import { capacityFetch } from "./capacity";
import { dbEnabled, getPool } from "@/platform/db/pool";
import { supplierCostFetch } from "../supplier-cost/collect";
import {noteImageSupplierDispatch} from "../image-gateway";
import type { ModelExecutionScope } from "./context";

const proxyAgentPool = new Map<string, HttpsProxyAgent<string>>();
function getPooledProxyAgent(proxy: URL): HttpsProxyAgent<string> {
  const key = proxy.href;
  let agent = proxyAgentPool.get(key);
  if (agent) {
    proxyAgentPool.delete(key);
    proxyAgentPool.set(key, agent);
    return agent;
  }
  agent = new HttpsProxyAgent(proxy, { keepAlive: true, maxSockets: 64, maxFreeSockets: 16 });
  proxyAgentPool.set(key, agent);
  if (proxyAgentPool.size > 16) {
    const oldestKey = proxyAgentPool.keys().next().value!;
    const evicted = proxyAgentPool.get(oldestKey);
    proxyAgentPool.delete(oldestKey);
    evicted?.destroy();
  }
  return agent;
}

/** Pins validated DNS answers for the actual connection; redirects never carry supplier credentials. */
export function modelEndpointFetch(baseUrl: string, options: ValidationOptions = {}, provider?: { providerId: string; maxConcurrent?: number; timeoutMs: number; apiKey?: string; wireModel?: string; protocol?: string; credentialRef?: string; costScope?: ModelExecutionScope; costDisabled?: boolean; actor?:{userEmail:string;feature:string} }, responsePolicy?:{redirectResponse?:boolean}): typeof fetch {
  const base = new URL(validateModelEndpoint(baseUrl, options));
  const trusted = options.trustedOrigins?.includes(base.origin);
  // Only server-approved origins can use a proxy. Other destinations retain DNS pinning and private-address rejection.
  const proxyOrigins = (process.env.MODEL_CONFIG_PROXY_ORIGINS || "").split(/[\s,]+/).filter(Boolean);
  let proxyAgent: HttpsProxyAgent<string> | undefined;
  if (base.protocol === "https:" && proxyOrigins.includes(base.origin) && process.env.MODEL_CONFIG_PROXY_URL) {
    const proxy = new URL(process.env.MODEL_CONFIG_PROXY_URL);
    if (!["http:", "https:"].includes(proxy.protocol) || proxy.search || proxy.hash || modelMetadataHost(proxy.hostname)) throw new ModelConfigError("INVALID_ENDPOINT", "服务端模型代理配置无效");
    proxyAgent = getPooledProxyAgent(proxy);
  }
  const transport: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin !== base.origin || url.username || url.password || url.hash) throw new ModelConfigError("INVALID_ENDPOINT", "模型请求超出已配置接口范围");
    if (request.signal.aborted) throw request.signal.reason;
    if (request.method === "POST") assertAcceptedImageReadOnly();
    // Recheck after cost-ledger preparation too: its DB waits must not create
    // a window in which an administrator's completed disable is ignored.
    if (request.method === "POST" && provider?.costScope?.channelGuard) await guardChannelSubmission(getPool(), provider.costScope, !applicationAPIMartImages(provider.costScope.connection.protocol,provider.costScope.parameterMap) || /\/images\/generations$/.test(url.pathname));
    request.signal.throwIfAborted();
    if(request.method==="POST")noteImageSupplierDispatch();
    return new Promise<Response>((resolve, reject) => {
      const headers = Object.fromEntries(request.headers.entries());
      const transport = url.protocol === "https:" ? httpsRequest : httpRequest;
      const upstream = transport(url, { method: request.method, headers, signal: request.signal, ...(proxyAgent ? { agent: proxyAgent } : {}), lookup: (host, _opts, callback) => {
        void lookup(host, { all: true, verbatim: true }).then(answers => {
          if (!answers.length || answers.some(a => modelMetadataHost(a.address) || !trusted && privateModelHost(a.address))) throw new ModelConfigError("INVALID_ENDPOINT", "模型域名解析到禁止访问的地址");
          // Node may request all addresses when auto-selecting address families.
          if ((_opts as { all?: boolean }).all) (callback as unknown as (error: null, addresses: typeof answers) => void)(null, answers);
          else callback(null, answers[0].address, answers[0].family);
        }).catch(error => callback(error, "", 0));
      } }, response => {
        const status = response.statusCode || 502;
        if (status >= 300 && status < 400 && !responsePolicy?.redirectResponse) { response.resume(); reject(new ModelConfigError("INVALID_ENDPOINT", "模型接口重定向已拒绝", 503)); return; }
        const responseHeaders = new Headers();
        for (const [key, value] of Object.entries(response.headers)) if (value !== undefined) responseHeaders.set(key, Array.isArray(value) ? value.join(", ") : value);
        response.on("error", reject);
        const encoding = response.headers["content-encoding"]?.trim().toLowerCase();
        const decoder = encoding === "gzip" || encoding === "x-gzip" ? createGunzip() : encoding === "deflate" ? createInflate() : encoding === "br" ? createBrotliDecompress() : null;
        if (decoder) {
          responseHeaders.delete("content-encoding"); responseHeaders.delete("content-length");
          response.on("error", error => decoder.destroy(error));
        }
        const body = status === 204 || status === 304 || request.method === "HEAD" ? null : Readable.toWeb(decoder ? response.pipe(decoder) : response) as ReadableStream<Uint8Array>;
        if (body === null) response.resume();
        resolve(new Response(body, { status, headers: responseHeaders }));
      });
      upstream.on("error", reject);
      if (request.body) {
        const body = Readable.fromWeb(request.body as never);
        body.on("error", error => upstream.destroy(error)); body.pipe(upstream);
      } else upstream.end();
    });
  };
  // Acquire the local capacity gate FIRST: a locally rejected request is not a supplier attempt.
  const observed = provider && !provider.costDisabled ? supplierCostFetch(transport, { ...provider, baseUrl }) : transport;
  const guarded: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    request.signal.throwIfAborted();
    if (request.method === "POST") assertAcceptedImageReadOnly();
    if (request.method === "POST" && provider?.costScope?.channelGuard) await guardChannelSubmission(getPool(), provider.costScope, false);
    request.signal.throwIfAborted();
    return observed(request);
  };
  return !provider?.costScope?.capacityReserved && provider?.maxConcurrent && dbEnabled && process.env.NAUMI_ROUTER_MANAGEMENT_URL ? capacityFetch(guarded, getPool(), { ...provider, baseUrl, maxConcurrent: provider.maxConcurrent }) : guarded;
}
