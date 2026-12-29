import { NextResponse } from "next/server";
import { biAuthorizeScoped, biJson, biReadFailure } from "@/lib/bi/access";
import { logBiAccess } from "@/lib/bi/repository";
import { parseUsageQuery } from "@/lib/bi/usage-contracts";
import { queryUserUsage } from "@/lib/bi/usage-repository";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const auth = await biAuthorizeScoped(request, "usage"); if (auth instanceof NextResponse) return auth;
  const params = new URL(request.url).searchParams;
  const view = params.get("view") === "export" ? "export" : undefined;
  let query;
  try { query = parseUsageQuery(params); }
  catch (error) { return biJson({ error: error instanceof Error ? error.message : "筛选条件无效" }, 400); }
  if (auth.visibleEmails !== undefined && query.email && !auth.visibleEmails.includes(query.email.toLowerCase())) {
    return biJson({ error: "所选账号不在当前可见成员范围" }, 403);
  }
  if (auth.visibleEmails !== undefined && query.tenantId) {
    return biJson({ error: "当前账号权限范围不支持按企业筛选" }, 403);
  }
  const scope = auth.visibleEmails !== undefined
    ? { allowedEmails: auth.visibleEmails, tenantId: "", tenantName: "" }
    : undefined;
  try {
    request.signal.throwIfAborted();
    const [, data] = await Promise.all([
      logBiAccess(auth.actor, "view", "usage", query.email),
      queryUserUsage(query, request.signal, view, scope),
    ]);
    return biJson(data);
  } catch (error) {
    return biReadFailure(error, request.signal, "用户用量读取失败，请稍后重试");
  }
}
