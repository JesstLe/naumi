import { NextResponse } from "next/server";
import { biAuthorizeScoped, biJson, biReadFailure, biSectionMenu } from "@/lib/bi/access";
import { parseBiQuery } from "@/lib/bi/contracts";
import { logBiAccess, queryBi } from "@/lib/bi/repository";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  let query;
  try {
    query = parseBiQuery(new URL(request.url).searchParams);
  } catch (error) {
    // Unauthenticated callers must still receive 404 before query validation details leak.
    const authCheck = await biAuthorizeScoped(request);
    if (authCheck instanceof NextResponse) return authCheck;
    return biJson(
      { error: error instanceof Error ? error.message : "筛选条件无效" },
      400,
    );
  }
  const auth = await biAuthorizeScoped(request, biSectionMenu(query.section));
  if (auth instanceof NextResponse) return auth;
  if (auth.visibleEmails !== undefined && query.email && !auth.visibleEmails.includes(query.email.toLowerCase())) {
    return biJson({ error: "所选账号不在当前可见成员范围" }, 403);
  }
  try {
    request.signal.throwIfAborted();
    const [, data] = await Promise.all([
      logBiAccess(auth.actor, "view", query.section, query.email),
      queryBi(query, undefined, request.signal, auth.visibleEmails),
    ]);
    return biJson(data);
  } catch (error) {
    return biReadFailure(error, request.signal, "BI 查询失败，请稍后重试或检查数据库状态");
  }
}
