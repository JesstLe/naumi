import { NextResponse } from "next/server";
import { requireAdminAccess } from "@/lib/org-rbac/policy";
import { listDepartmentTree, upsertDepartment } from "@/lib/org-rbac/service";
import { orgFailure, orgJson } from "@/lib/org-rbac/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEPT_READ_MENUS = ["org-users", "org-permissions", "org-reporting-tree"];

export async function GET(request: Request) {
  const ctx = await requireAdminAccess(request);
  if (ctx instanceof NextResponse) return ctx;
  if (!ctx.isSuperAdmin && !DEPT_READ_MENUS.some((m) => ctx.allowedMenus.includes(m))) {
    return orgJson({ error: "当前账号无权查看部门架构" }, 403);
  }
  try {
    return orgJson(await listDepartmentTree(ctx));
  } catch (err) {
    return orgFailure(err, "加载部门树失败");
  }
}

export async function POST(request: Request) {
  const ctx = await requireAdminAccess(request, { menu: "org-users", requireBossOrSuper: true, write: true });
  if (ctx instanceof NextResponse) return ctx;
  try {
    const body = await request.json();
    const dept = await upsertDepartment(ctx.actor, body);
    return orgJson({ ok: true, department: dept });
  } catch (err) {
    return orgFailure(err, "保存部门失败");
  }
}
