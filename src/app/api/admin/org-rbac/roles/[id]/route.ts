import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminAccess } from "@/lib/org-rbac/policy";
import { deleteRole, updateRole } from "@/lib/org-rbac/service";
import { orgFailure, orgJson } from "@/lib/org-rbac/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAdminAccess(request, { menu: "org-permissions", requireBossOrSuper: true, write: true });
  if (ctx instanceof NextResponse) return ctx;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return orgJson({ error: "角色编号无效" }, 400);
  try {
    const body = await request.json();
    const role = await updateRole(ctx, id, body);
    return orgJson({ ok: true, role });
  } catch (err) {
    return orgFailure(err, "更新角色失败");
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAdminAccess(request, { menu: "org-permissions", requireBossOrSuper: true, write: true });
  if (ctx instanceof NextResponse) return ctx;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return orgJson({ error: "角色编号无效" }, 400);
  try {
    await deleteRole(ctx, id);
    return orgJson({ ok: true });
  } catch (err) {
    return orgFailure(err, "删除角色失败");
  }
}
