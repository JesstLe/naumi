import { NextResponse } from "next/server";
import { requireAdminAccess } from "@/lib/org-rbac/policy";
import { getSubordinateVisibilityConfig, saveSubordinateVisibilityConfig } from "@/lib/org-rbac/service";
import { orgFailure, orgJson } from "@/lib/org-rbac/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ email: string }> }) {
  const ctx = await requireAdminAccess(request, { menu: "org-permissions" });
  if (ctx instanceof NextResponse) return ctx;
  try {
    const { email } = await params;
    return orgJson(await getSubordinateVisibilityConfig(ctx, decodeURIComponent(email)));
  } catch (err) {
    return orgFailure(err, "读取可见范围策略失败");
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ email: string }> }) {
  const ctx = await requireAdminAccess(request, { menu: "org-permissions", write: true });
  if (ctx instanceof NextResponse) return ctx;
  try {
    const { email } = await params;
    const body = await request.json();
    const policy = await saveSubordinateVisibilityConfig(ctx, decodeURIComponent(email), body);
    return orgJson({ ok: true, policy });
  } catch (err) {
    return orgFailure(err, "保存可见范围策略失败");
  }
}
