import { NextResponse } from "next/server";
import { requireAdminAccess } from "@/lib/org-rbac/policy";
import { approveAndEnableUser, resetOrgUserPassword, toggleOrgUserStatus, updateOrgUser } from "@/lib/org-rbac/service";
import { orgFailure, orgJson } from "@/lib/org-rbac/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request: Request, { params }: { params: Promise<{ email: string }> }) {
  // Always authenticate & check CSRF/origin BEFORE decoding params or parsing JSON body.
  const ctx = await requireAdminAccess(request, { requireBossOrSuper: true, write: true });
  if (ctx instanceof NextResponse) return ctx;

  const { email: rawEmail } = await params;
  let targetEmail: string;
  try {
    targetEmail = decodeURIComponent(rawEmail);
  } catch {
    return orgJson({ error: "账号参数编码无效" }, 400);
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return orgJson({ error: "请求体无效" }, 400);
  }

  const action = String(body?.action || "update");
  const requiredMenu = action === "manager" ? "org-reporting-tree" : "org-users";
  if (!ctx.isSuperAdmin && !ctx.allowedMenus.includes(requiredMenu)) {
    return orgJson({ error: "当前账号未被授予该后台模块权限" }, 403);
  }

  try {
    if (action === "approve") {
      await approveAndEnableUser(ctx, targetEmail, {
        roleIds: Array.isArray(body.roleIds) ? body.roleIds.map(String) : [],
        password: typeof body.password === "string" && body.password ? body.password : undefined,
        initialCredits: Number(body.initialCredits || 0),
        deptId: typeof body.deptId === "string" ? body.deptId : null,
        reason: typeof body.reason === "string" ? body.reason : undefined,
      });
    } else if (action === "toggle-status") {
      await toggleOrgUserStatus(ctx, targetEmail, Boolean(body.banned), typeof body.reason === "string" ? body.reason : undefined);
    } else if (action === "reset-password") {
      await resetOrgUserPassword(ctx, targetEmail, String(body.password || ""), typeof body.reason === "string" ? body.reason : undefined);
    } else if (action === "manager") {
      await updateOrgUser(ctx, targetEmail, {
        managerEmail: body.managerEmail ? String(body.managerEmail) : null,
        clearManager: !body.managerEmail,
        reason: typeof body.reason === "string" ? body.reason : "调整直属上级",
      });
    } else {
      await updateOrgUser(ctx, targetEmail, {
        name: typeof body.name === "string" ? body.name : undefined,
        realName: typeof body.realName === "string" ? body.realName : undefined,
        flowerName: typeof body.flowerName === "string" ? body.flowerName : undefined,
        jobTitle: typeof body.jobTitle === "string" ? body.jobTitle : undefined,
        phone: typeof body.phone === "string" ? body.phone : undefined,
        deptId: body.deptId === undefined ? undefined : (typeof body.deptId === "string" ? body.deptId : null),
        managerEmail: body.managerEmail === undefined ? undefined : (typeof body.managerEmail === "string" ? body.managerEmail : null),
        clearManager: Boolean(body.clearManager),
        roleIds: Array.isArray(body.roleIds) ? body.roleIds.map(String) : undefined,
        whitelistExempt: typeof body.whitelistExempt === "boolean" ? body.whitelistExempt : undefined,
        reason: typeof body.reason === "string" ? body.reason : undefined,
      });
    }
    return orgJson({ ok: true });
  } catch (err) {
    return orgFailure(err, "更新员工资料失败");
  }
}
