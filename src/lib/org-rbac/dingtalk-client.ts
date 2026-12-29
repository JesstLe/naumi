import "server-only";
import { decryptAtRest, encryptAtRest } from "@/lib/settings";
import { getSetting, setSetting } from "@/lib/settings/repository";
import type { DingTalkConfigPublic } from "./contracts";
import { OrgRbacError } from "./schema";

const KEY_ENABLED = "dingtalk_sync_enabled";
const KEY_AUTO = "dingtalk_auto_sync_enabled";
const KEY_OFFBOARD = "dingtalk_offboarding_enabled";
const KEY_APP_KEY = "dingtalk_app_key";
const KEY_APP_SECRET_ENC = "dingtalk_app_secret_enc";
const KEY_API_BASE = "dingtalk_api_base";
const KEY_OAPI_BASE = "dingtalk_oapi_base";
const KEY_ROOT_DEPT_ID = "dingtalk_root_dept_id";
const KEY_ROOT_DEPT_NAME = "dingtalk_root_dept_name";
const KEY_HRM_FLOWER_FIELD = "dingtalk_hrm_flower_field";
const DEFAULT_FLOWER_FIELD = "45976330-6be4-4838-8f94-d4b0ac752608";

export type DingTalkCreds = {
  enabled: boolean;
  autoSyncEnabled: boolean;
  offboardingEnabled: boolean;
  appKey: string;
  appSecret: string;
  apiBase: string;
  oapiBase: string;
  rootDeptId: string;
  rootDeptName: string;
  hrmFlowerFieldCode: string;
};

export function hasValidDingTalkCreds(creds: DingTalkCreds): boolean {
  return Boolean(creds.enabled && creds.appKey.trim() && creds.appSecret.trim());
}

export async function readDingTalkCreds(): Promise<DingTalkCreds> {
  const [enabled, autoSync, offboard, appKey, secretEnc, apiBase, oapiBase, rootDeptId, rootDeptName, flowerField] =
    await Promise.all([
      getSetting(KEY_ENABLED),
      getSetting(KEY_AUTO),
      getSetting(KEY_OFFBOARD),
      getSetting(KEY_APP_KEY),
      getSetting(KEY_APP_SECRET_ENC),
      getSetting(KEY_API_BASE),
      getSetting(KEY_OAPI_BASE),
      getSetting(KEY_ROOT_DEPT_ID),
      getSetting(KEY_ROOT_DEPT_NAME),
      getSetting(KEY_HRM_FLOWER_FIELD),
    ]);
  const appSecret = secretEnc ? (decryptAtRest(secretEnc) || "") : (process.env.DINGTALK_APP_SECRET || "");
  return {
    enabled: enabled === "1" || enabled === "true",
    autoSyncEnabled: autoSync === null ? true : autoSync === "1" || autoSync === "true",
    offboardingEnabled: offboard === null ? true : offboard === "1" || offboard === "true",
    appKey: (appKey ?? process.env.DINGTALK_APP_KEY ?? "").trim(),
    appSecret: appSecret.trim(),
    apiBase: ((apiBase || process.env.DINGTALK_API_BASE || "https://api.dingtalk.com").trim()).replace(/\/+$/, ""),
    oapiBase: ((oapiBase || process.env.DINGTALK_OAPI_BASE || "https://oapi.dingtalk.com").trim()).replace(/\/+$/, ""),
    rootDeptId: ((rootDeptId || process.env.DINGTALK_ROOT_DEPT_ID || "1").trim()) || "1",
    rootDeptName: (rootDeptName || process.env.DINGTALK_ROOT_DEPT_NAME || "").trim(),
    hrmFlowerFieldCode: ((flowerField || DEFAULT_FLOWER_FIELD).trim()) || DEFAULT_FLOWER_FIELD,
  };
}

export async function readDingTalkPublicConfig(): Promise<DingTalkConfigPublic> {
  const c = await readDingTalkCreds();
  return {
    configured: Boolean(c.appKey && c.appSecret),
    enabled: c.enabled,
    autoSyncEnabled: c.autoSyncEnabled,
    offboardingEnabled: c.offboardingEnabled,
    appKey: c.appKey,
    hasAppSecret: Boolean(c.appSecret),
    apiBase: c.apiBase,
    oapiBase: c.oapiBase,
    rootDeptId: c.rootDeptId,
    rootDeptName: c.rootDeptName,
    hrmFlowerFieldCode: c.hrmFlowerFieldCode,
  };
}

function assertAllowedDingTalkBaseUrl(raw: string): string {
  const cleaned = raw.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new OrgRbacError("钉钉接口地址格式无效", 400, "INVALID_DINGTALK_URL");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname && parsed.pathname !== "/")) {
    throw new OrgRbacError("钉钉接口地址不得包含路径、查询参数或凭据", 400, "INVALID_DINGTALK_URL");
  }
  const isOfficialHttps = parsed.protocol === "https:" && /^[a-z0-9-]+\.dingtalk\.com$/i.test(parsed.hostname);
  const isIsolatedTestLocalhost =
    process.env.NAUMI_VERIFY_ISOLATED_DB === "1" &&
    parsed.protocol === "http:" &&
    parsed.hostname === "127.0.0.1";
  if (!isOfficialHttps && !isIsolatedTestLocalhost) {
    throw new OrgRbacError("钉钉接口地址仅允许官方 HTTPS 域名 (*.dingtalk.com)", 400, "INVALID_DINGTALK_URL");
  }
  return cleaned;
}

export async function saveDingTalkConfig(input: {
  enabled: boolean;
  autoSyncEnabled: boolean;
  offboardingEnabled: boolean;
  appKey: string;
  appSecret?: string;
  apiBase: string;
  oapiBase: string;
  rootDeptId: string;
  rootDeptName: string;
  hrmFlowerFieldCode: string;
}): Promise<DingTalkConfigPublic> {
  const safeApiBase = assertAllowedDingTalkBaseUrl(input.apiBase);
  const safeOapiBase = assertAllowedDingTalkBaseUrl(input.oapiBase);
  const writes: Promise<void>[] = [
    setSetting(KEY_ENABLED, input.enabled ? "1" : "0"),
    setSetting(KEY_AUTO, input.autoSyncEnabled ? "1" : "0"),
    setSetting(KEY_OFFBOARD, input.offboardingEnabled ? "1" : "0"),
    setSetting(KEY_APP_KEY, input.appKey.trim()),
    setSetting(KEY_API_BASE, safeApiBase),
    setSetting(KEY_OAPI_BASE, safeOapiBase),
    setSetting(KEY_ROOT_DEPT_ID, input.rootDeptId.trim() || "1"),
    setSetting(KEY_ROOT_DEPT_NAME, input.rootDeptName.trim()),
    setSetting(KEY_HRM_FLOWER_FIELD, input.hrmFlowerFieldCode.trim() || DEFAULT_FLOWER_FIELD),
  ];
  if (input.appSecret && input.appSecret.trim()) {
    writes.push(setSetting(KEY_APP_SECRET_ENC, encryptAtRest(input.appSecret.trim())));
  }
  await Promise.all(writes);
  tokenCache.clear();
  return readDingTalkPublicConfig();
}

// -------------------- DingTalk OpenAPI HTTP Client --------------------

type CachedToken = { token: string; expiresAtMs: number };
const tokenCache = new Map<string, CachedToken>();

async function runBounded<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

export async function getDingTalkAccessToken(creds: DingTalkCreds, forceRefresh = false): Promise<string> {
  const cacheKey = `${creds.apiBase}|${creds.appKey}`;
  const cached = tokenCache.get(cacheKey);
  if (!forceRefresh && cached && cached.expiresAtMs > Date.now()) {
    return cached.token;
  }
  const resp = await fetch(`${creds.apiBase}/v1.0/oauth2/accessToken`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ appKey: creds.appKey, appSecret: creds.appSecret }),
    signal: AbortSignal.timeout(12_000),
    cache: "no-store",
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new OrgRbacError(`钉钉获取 AccessToken 失败 (HTTP ${resp.status})`, 502, "DINGTALK_AUTH_FAILED");
  }
  let parsed: { accessToken?: string; expireIn?: number };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new OrgRbacError("钉钉 OAuth2 响应解析失败", 502, "DINGTALK_PARSE_FAILED");
  }
  const token = (parsed.accessToken || "").trim();
  if (!token) {
    throw new OrgRbacError("钉钉响应未包含有效 accessToken", 502, "DINGTALK_TOKEN_EMPTY");
  }
  const expireSec = Math.max(300, Number(parsed.expireIn || 7200) - 200);
  tokenCache.set(cacheKey, { token, expiresAtMs: Date.now() + expireSec * 1000 });
  return token;
}

async function postOapi(creds: DingTalkCreds, path: string, token: string, payload: Record<string, unknown>) {
  const url = `${creds.oapiBase}${path}?access_token=${encodeURIComponent(token)}`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(18_000),
    cache: "no-store",
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new OrgRbacError(`钉钉通讯录接口 ${path} 返回 HTTP ${resp.status}`, 502, "DINGTALK_OAPI_HTTP");
  }
  const json = JSON.parse(text) as { errcode?: number; errmsg?: string; result?: any };
  if (typeof json.errcode === "number" && json.errcode !== 0) {
    throw new OrgRbacError(`钉钉通讯录接口 ${path} 错误(${json.errcode}): ${json.errmsg || "未知错误"}`, 502, "DINGTALK_OAPI_ERR");
  }
  return json.result;
}

async function postNewApi(creds: DingTalkCreds, path: string, token: string, payload: Record<string, unknown>) {
  const resp = await fetch(`${creds.apiBase}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-acs-dingtalk-access-token": token,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(18_000),
    cache: "no-store",
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new OrgRbacError(`钉钉开放接口 ${path} 失败 (HTTP ${resp.status}): ${text.slice(0, 180)}`, 502, "DINGTALK_API_HTTP");
  }
  return JSON.parse(text) as { result?: any };
}

export type DingDeptItem = {
  dingDeptId: string;
  parentDingDeptId: string | null;
  name: string;
};

export type DingMemberRaw = {
  dingUserId: string;
  unionId: string;
  nickName: string;
  flowerName: string;
  jobTitle: string;
  mobile: string;
  email: string;
  avatarUrl: string;
  dingDeptId: string;
  extensionRaw: string;
};

export async function fetchDingDepartmentSubtree(
  creds: DingTalkCreds,
  token: string,
  rootDeptId: string,
  rootDeptName: string,
  onProgress?: (found: number) => void,
): Promise<DingDeptItem[]> {
  const visited = new Set<string>([rootDeptId]);
  const ordered: DingDeptItem[] = [
    {
      dingDeptId: rootDeptId,
      parentDingDeptId: null,
      name: rootDeptName || (rootDeptId === "1" ? "全公司" : `钉钉部门#${rootDeptId}`),
    },
  ];
  let level: string[] = [rootDeptId];
  while (level.length > 0 && visited.size < 500) {
    const levelResults = await runBounded(level, 6, async (parentId) => {
      const res = await postOapi(creds, "/topapi/v2/department/listsub", token, {
        dept_id: Number(parentId),
        language: "zh_CN",
      });
      return { parentId, subs: Array.isArray(res) ? res : [] };
    });
    const nextLevel: string[] = [];
    for (const { parentId, subs } of levelResults) {
      for (const item of subs) {
        const dId = String(item?.dept_id ?? "").trim();
        const name = String(item?.name ?? "").trim();
        if (!dId || !name || visited.has(dId)) continue;
        visited.add(dId);
        ordered.push({ dingDeptId: dId, parentDingDeptId: parentId, name });
        nextLevel.push(dId);
      }
    }
    level = nextLevel;
    onProgress?.(ordered.length);
  }
  return ordered;
}

export async function fetchDingDeptUsers(
  creds: DingTalkCreds,
  token: string,
  deptIds: readonly string[],
  onProgress?: (done: number, total: number) => void,
): Promise<Map<string, DingMemberRaw>> {
  let done = 0;
  const total = deptIds.length;
  const perDept = await runBounded(deptIds, 6, async (deptId) => {
    const list: DingMemberRaw[] = [];
    let cursor = 0;
    let hasMore = true;
    let guard = 0;
    while (hasMore && guard < 20) {
      guard++;
      const res = await postOapi(creds, "/topapi/v2/user/list", token, {
        dept_id: Number(deptId),
        cursor,
        size: 100,
        language: "zh_CN",
      });
      const rows = Array.isArray(res?.list) ? res.list : [];
      for (const m of rows) {
        const dingUserId = String(m?.userid ?? "").trim();
        const nickName = String(m?.name ?? "").trim();
        if (!dingUserId || !nickName) continue;
        list.push({
          dingUserId,
          unionId: String(m?.unionid ?? "").trim(),
          nickName,
          flowerName: "",
          jobTitle: String(m?.title ?? "").trim(),
          mobile: String(m?.mobile ?? "").trim(),
          email: String(m?.email || m?.org_email || "").trim(),
          avatarUrl: String(m?.avatar ?? "").trim(),
          dingDeptId: deptId,
          extensionRaw: typeof m?.extension === "string" ? m.extension : "",
        });
      }
      hasMore = Boolean(res?.has_more);
      cursor = Number(res?.next_cursor || 0);
    }
    done++;
    onProgress?.(done, total);
    return list;
  });

  // Preserve department traversal order so primary department membership is deterministic
  const deduped = new Map<string, DingMemberRaw>();
  for (const list of perDept) {
    for (const member of list) {
      if (!deduped.has(member.dingUserId)) {
        deduped.set(member.dingUserId, member);
      }
    }
  }
  return deduped;
}

export function extractFlowerFromExtension(extRaw: string): string {
  if (!extRaw) return "";
  try {
    const parsed = JSON.parse(extRaw) as Record<string, unknown>;
    for (const key of ["花名", "flower_name", "flowerName", "昵称"]) {
      const v = typeof parsed[key] === "string" ? parsed[key].trim() : "";
      if (v) return v;
    }
  } catch {
    // ignore malformed extension JSON
  }
  return "";
}

function parseHrmRosterResult(
  resultArr: unknown,
  flowerCode: string,
  reportCode: string,
  flowers: Map<string, string>,
  reports: Map<string, string>,
): number {
  if (!Array.isArray(resultArr)) return 0;
  let matched = 0;
  for (const item of resultArr) {
    const uid = String(item?.userId ?? "").trim();
    const fields = Array.isArray(item?.fieldDataList) ? item.fieldDataList : [];
    if (!uid) continue;
    for (const f of fields) {
      const code = String(f?.fieldCode ?? "").trim();
      const name = String(f?.fieldName ?? "").trim();
      const values = Array.isArray(f?.fieldValueList) ? f.fieldValueList : [];
      const first = values[0];
      const val = String(first?.label || first?.value || "").trim();
      const rawVal = String(first?.value || first?.label || "").trim();
      if (!val && !rawVal) continue;
      if (code === flowerCode || name === "花名") {
        flowers.set(uid, val || rawVal);
        matched++;
      } else if (code === reportCode || name === "汇报对象") {
        reports.set(uid, rawVal || val);
      }
    }
  }
  return matched;
}

/**
 * Batch-query DingTalk Smart HR Roster for flower names & reportTo (100 users/batch).
 * Gracefully degrades to empty maps if the app lacks `qyapi_hrm_read_user`.
 */
export async function fetchDingHrmMeta(
  creds: DingTalkCreds,
  token: string,
  userIds: readonly string[],
  preferredFieldCode: string,
): Promise<{ flowerNames: Map<string, string>; reportToValues: Map<string, string> }> {
  const flowerNames = new Map<string, string>();
  const reportToValues = new Map<string, string>();
  if (userIds.length === 0) return { flowerNames, reportToValues };
  let effectiveField = (preferredFieldCode || DEFAULT_FLOWER_FIELD).trim();
  const reportCode = "sys00-reportTo";
  let triedDiscovery = false;

  for (let i = 0; i < userIds.length; i += 100) {
    const batch = userIds.slice(i, i + 100);
    try {
      const json = await postNewApi(creds, "/v1.0/hrm/rosters/lists/query", token, {
        userIdList: batch,
        fieldFilterList: [effectiveField, reportCode],
        appAgentId: 0,
      });
      const hits = parseHrmRosterResult(json.result, effectiveField, reportCode, flowerNames, reportToValues);
      if (i === 0 && hits === 0 && !triedDiscovery) {
        triedDiscovery = true;
        try {
          const probe = await postNewApi(creds, "/v1.0/hrm/rosters/lists/query", token, {
            userIdList: [batch[0]],
            appAgentId: 0,
          });
          const firstFields = Array.isArray(probe.result?.[0]?.fieldDataList) ? probe.result[0].fieldDataList : [];
          const found = firstFields.find((f: any) => String(f?.fieldName || "").trim() === "花名");
          const discoveredCode = String(found?.fieldCode || "").trim();
          if (discoveredCode && discoveredCode !== effectiveField) {
            effectiveField = discoveredCode;
            const retry = await postNewApi(creds, "/v1.0/hrm/rosters/lists/query", token, {
              userIdList: batch,
              fieldFilterList: [effectiveField, reportCode],
              appAgentId: 0,
            });
            parseHrmRosterResult(retry.result, effectiveField, reportCode, flowerNames, reportToValues);
          }
        } catch {
          // probe is best-effort only
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("qyapi_hrm_read_user")) break;
    }
  }
  return { flowerNames, reportToValues };
}

export async function fetchDingUserManagers(
  creds: DingTalkCreds,
  token: string,
  userIds: readonly string[],
  onProgress?: (done: number, total: number) => void,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const total = userIds.length;
  if (total === 0) return result;
  const deadline = Date.now() + Math.max(25_000, Math.min(90_000, total * 350 + 20_000));
  let done = 0;

  await runBounded(userIds, 8, async (uid) => {
    if (Date.now() > deadline) {
      done++;
      return;
    }
    try {
      const res = await postOapi(creds, "/topapi/v2/user/get", token, { userid: uid, language: "zh_CN" });
      const mgr = String(res?.manager_userid ?? "").trim();
      if (mgr) result.set(uid, mgr);
    } catch {
      // single-user manager fetch degrades gracefully
    } finally {
      done++;
      if (done === total || done % 8 === 0) onProgress?.(done, total);
    }
  });
  return result;
}

export async function fetchDingDepartmentLeaders(
  creds: DingTalkCreds,
  token: string,
  deptIds: readonly string[],
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  const deadline = Date.now() + 25_000;
  await runBounded(deptIds, 6, async (deptId) => {
    if (Date.now() > deadline) return;
    try {
      const res = await postOapi(creds, "/topapi/v2/department/get", token, { dept_id: Number(deptId), language: "zh_CN" });
      const arr = Array.isArray(res?.dept_manager_userid_list)
        ? res.dept_manager_userid_list.map((v: unknown) => String(v || "").trim()).filter(Boolean)
        : [];
      if (arr.length > 0) result.set(deptId, arr);
    } catch {
      // best-effort department leader enrichment
    }
  });
  return result;
}
