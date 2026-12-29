import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminAccess } from "@/lib/org-rbac/policy";
import { deleteDepartment } from "@/lib/org-rbac/service";
import { orgFailure, orgJson } from "@/lib/org-rbac/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAdminAccess(request, { menu: "org-users", requireBossOrSuper: true, write: true });
  if (ctx instanceof NextResponse) return ctx;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return orgJson({ error: "部门编号无效" }, 400);
  try {
    await deleteDepartment(ctx.actor, id);
    return orgJson({ ok: true });
  } catch (err) {
    return orgFailure(err, "删除部门失败");
  }
}
