import { NextResponse } from "next/server";
import { requireAdminAccess } from "@/lib/org-rbac/policy";
import { createRole, listRoles } from "@/lib/org-rbac/service";
import { orgFailure, orgJson } from "@/lib/org-rbac/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROLE_READ_MENUS = ["org-users", "org-permissions", "org-reporting-tree"];

export async function GET(request: Request) {
  const ctx = await requireAdminAccess(request);
  if (ctx instanceof NextResponse) return ctx;
  if (!ctx.isSuperAdmin && !ROLE_READ_MENUS.some((m) => ctx.allowedMenus.includes(m))) {
    return orgJson({ error: "当前账号无权查看岗位角色目录" }, 403);
  }
  try {
    return orgJson({ roles: await listRoles(ctx) });
  } catch (err) {
    return orgFailure(err, "加载角色列表失败");
  }
}

export async function POST(request: Request) {
  const ctx = await requireAdminAccess(request, { menu: "org-permissions", requireBossOrSuper: true, write: true });
  if (ctx instanceof NextResponse) return ctx;
  try {
    const body = await request.json();
    const role = await createRole(ctx, body);
    return orgJson({ ok: true, role });
  } catch (err) {
    return orgFailure(err, "新建角色失败");
  }
}
