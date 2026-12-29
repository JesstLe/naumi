import { NextResponse } from "next/server";
import { requireAdminAccess } from "@/lib/org-rbac/policy";
import { createOrgUser, listOrgUsers } from "@/lib/org-rbac/service";
import { orgFailure, orgJson } from "@/lib/org-rbac/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const ctx = await requireAdminAccess(request, { menu: "org-users" });
  if (ctx instanceof NextResponse) return ctx;
  try {
    const sp = new URL(request.url).searchParams;
    const data = await listOrgUsers(ctx, {
      deptId: sp.get("deptId") || undefined,
      keyword: sp.get("keyword") || undefined,
      status: sp.get("status") || undefined,
      dingBound: sp.get("dingBound") || undefined,
      page: Number(sp.get("page") || 1),
      size: Number(sp.get("size") || 25),
    });
    return orgJson(data);
  } catch (err) {
    return orgFailure(err, "加载人员列表失败");
  }
}

export async function POST(request: Request) {
  const ctx = await requireAdminAccess(request, { menu: "org-users", requireBossOrSuper: true, write: true });
  if (ctx instanceof NextResponse) return ctx;
  try {
    const body = await request.json();
    const res = await createOrgUser(ctx, {
      identifier: String(body?.identifier || ""),
      name: String(body?.name || ""),
      realName: typeof body?.realName === "string" ? body.realName : undefined,
      flowerName: typeof body?.flowerName === "string" ? body.flowerName : undefined,
      password: String(body?.password || ""),
      deptId: body?.deptId || null,
      managerEmail: body?.managerEmail || null,
      jobTitle: typeof body?.jobTitle === "string" ? body.jobTitle : "",
      phone: typeof body?.phone === "string" ? body.phone : "",
      roleIds: Array.isArray(body?.roleIds) ? body.roleIds : [],
      initialCredits: Number(body?.initialCredits || 0),
      whitelistExempt: Boolean(body?.whitelistExempt),
      reason: typeof body?.reason === "string" ? body.reason : undefined,
    });
    return orgJson({ ok: true, ...res });
  } catch (err) {
    return orgFailure(err, "新增员工失败");
  }
}
