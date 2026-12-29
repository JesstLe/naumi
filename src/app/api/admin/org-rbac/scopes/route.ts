import { NextResponse } from "next/server";
import { requireAdminAccess } from "@/lib/org-rbac/policy";
import { createDataScope, listDataScopes } from "@/lib/org-rbac/service";
import { orgFailure, orgJson } from "@/lib/org-rbac/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const ctx = await requireAdminAccess(request, { menu: "org-permissions" });
  if (ctx instanceof NextResponse) return ctx;
  try {
    const email = new URL(request.url).searchParams.get("email") || undefined;
    return orgJson({ scopes: await listDataScopes(ctx, email) });
  } catch (err) {
    return orgFailure(err, "加载协作数据范围失败");
  }
}

export async function POST(request: Request) {
  const ctx = await requireAdminAccess(request, { menu: "org-permissions", write: true });
  if (ctx instanceof NextResponse) return ctx;
  try {
    const body = await request.json();
    const created = await createDataScope(ctx, body);
    return orgJson({ ok: true, ...created });
  } catch (err) {
    return orgFailure(err, "添加协作数据授权失败");
  }
}
