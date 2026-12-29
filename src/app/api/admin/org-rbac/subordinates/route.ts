import { NextResponse } from "next/server";
import { requireAdminAccess } from "@/lib/org-rbac/policy";
import { listManagedSubordinates } from "@/lib/org-rbac/service";
import { orgFailure, orgJson } from "@/lib/org-rbac/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const ctx = await requireAdminAccess(request, { menu: "org-permissions" });
  if (ctx instanceof NextResponse) return ctx;
  try {
    return orgJson(await listManagedSubordinates(ctx));
  } catch (err) {
    return orgFailure(err, "加载管辖下属列表失败");
  }
}
