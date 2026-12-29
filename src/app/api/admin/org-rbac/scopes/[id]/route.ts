import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminAccess } from "@/lib/org-rbac/policy";
import { deleteDataScope } from "@/lib/org-rbac/service";
import { orgFailure, orgJson } from "@/lib/org-rbac/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAdminAccess(request, { menu: "org-permissions", write: true });
  if (ctx instanceof NextResponse) return ctx;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return orgJson({ error: "授权编号无效" }, 400);
  try {
    await deleteDataScope(ctx, id);
    return orgJson({ ok: true });
  } catch (err) {
    return orgFailure(err, "撤销协作数据授权失败");
  }
}
