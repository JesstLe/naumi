import { NextResponse } from "next/server";
import { buildVisibilityPreview, requireAdminAccess } from "@/lib/org-rbac/policy";
import { orgFailure, orgJson } from "@/lib/org-rbac/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ email: string }> }) {
  const ctx = await requireAdminAccess(request);
  if (ctx instanceof NextResponse) return ctx;
  try {
    const { email } = await params;
    return orgJson(await buildVisibilityPreview(ctx, decodeURIComponent(email)));
  } catch (err) {
    return orgFailure(err, "加载员工可见范围预览失败");
  }
}
