import { NextResponse } from "next/server";
import { biAuthorize, biJson, biReadFailure } from "@/lib/bi/access";
import { logBiAccess } from "@/lib/bi/repository";
import { parseUsageQuery } from "@/lib/bi/usage-contracts";
import { queryUserUsage } from "@/lib/bi/usage-repository";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const auth = await biAuthorize(request); if (auth instanceof NextResponse) return auth;
  const params = new URL(request.url).searchParams;
  const view = params.get("view") === "export" ? "export" : undefined;
  let query;
  try { query = parseUsageQuery(params); }
  catch (error) { return biJson({ error: error instanceof Error ? error.message : "筛选条件无效" }, 400); }
  try {
    request.signal.throwIfAborted();
    const [, data] = await Promise.all([
      logBiAccess(auth.actor, "view", "usage", query.email),
      queryUserUsage(query, request.signal, view),
    ]);
    return biJson(data);
  } catch (error) {
    return biReadFailure(error, request.signal, "用户用量读取失败，请稍后重试");
  }
}
