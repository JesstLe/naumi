"use client";
import { useLayoutEffect, useMemo, useRef } from "react";
import { authHeader } from "@/lib/supabase";
export function useAssetClient(account: string, enterprise: string) {
  const lifetime = useRef(0),
    previous = useRef("");
  const identity = JSON.stringify([account, enterprise]);
  if (previous.current !== identity) {
    previous.current = identity;
    lifetime.current++;
  }
  const epoch = lifetime.current;
  const client = useMemo(() => {
    let controller = new AbortController(),
      disposed = false,
      generation = 0;
    const current = () => !disposed && lifetime.current === epoch;
    const request = async (path: string, init: RequestInit = {}) => {
      const started = generation,
        auth = await authHeader();
      if (!current() || started !== generation)
        throw new DOMException("范围已切换", "AbortError");
      const headers = new Headers(auth);
      new Headers(init.headers).forEach((v, k) => headers.set(k, v));
      const url = new URL("/api/shared-assets" + path, window.location.origin);
      url.searchParams.set("enterpriseId", enterprise);
      const response = await fetch(url.pathname + url.search, {
        ...init,
        headers,
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(60000),
        ]),
      });
      if (!current() || started !== generation)
        throw new DOMException("范围已切换", "AbortError");
      return response;
    };
    return {
      current,
      request,
      async json<T>(path: string, init: RequestInit = {}): Promise<T> {
        const started = generation,
          response = await request(path, init);
        const result = await response.json();
        if (!current() || started !== generation)
          throw new DOMException("范围已切换", "AbortError");
        if (!response.ok)
          throw Object.assign(new Error(result.error || "操作未完成"), {
            status: response.status,
            uncertain: result.uncertain,
          });
        return result;
      },
      activate() {
        if (disposed) {
          generation++;
          controller = new AbortController();
          disposed = false;
        }
      },
      dispose() {
        disposed = true;
        generation++;
        controller.abort();
      },
    };
  }, [identity, epoch, enterprise]);
  useLayoutEffect(() => {
    client.activate();
    return () => client.dispose();
  }, [client]);
  return client;
}
export const jsonBody = (data: unknown, method = "POST") => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(data),
});
