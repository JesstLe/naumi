import { NextResponse } from "next/server";
import { requireAdminAccess } from "@/lib/org-rbac/policy";
import { listRbacAuditLogs } from "@/lib/org-rbac/service";
import { orgFailure, orgJson } from "@/lib/org-rbac/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const ctx = await requireAdminAccess(request, { menu: "org-permissions", requireBossOrSuper: true });
  if (ctx instanceof NextResponse) return ctx;
  try {
    const sp = new URL(request.url).searchParams;
    return orgJson(await listRbacAuditLogs(Number(sp.get("page") || 1), Number(sp.get("size") || 30)));
  } catch (err) {
    return orgFailure(err, "加载权限操作日志失败");
  }
}
