import { NextResponse } from "next/server";
import { requireAdminAccess } from "@/lib/org-rbac/policy";
import { getLatestDingTalkSyncStatus, triggerDingTalkSync } from "@/lib/org-rbac/dingtalk-sync";
import { orgFailure, orgJson } from "@/lib/org-rbac/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  // Sync runs contain full company previewDiff rosters; strictly require Boss/SuperAdmin with org-users menu.
  const ctx = await requireAdminAccess(request, { menu: "org-users", requireBossOrSuper: true });
  if (ctx instanceof NextResponse) return ctx;
  try {
    return orgJson(await getLatestDingTalkSyncStatus());
  } catch (err) {
    return orgFailure(err, "读取钉钉同步状态失败");
  }
}

export async function POST(request: Request) {
  const ctx = await requireAdminAccess(request, { menu: "org-users", requireBossOrSuper: true, write: true });
  if (ctx instanceof NextResponse) return ctx;
  try {
    const body = await request.json().catch(() => ({}));
    const mode = body?.mode === "preview" ? "preview" : "apply";
    const isAsync = body?.async !== false;
    const res = await triggerDingTalkSync({
      mode,
      triggerSource: "manual",
      actor: ctx.actor,
      async: isAsync,
    });
    return orgJson(res);
  } catch (err) {
    return orgFailure(err, "触发钉钉同步失败");
  }
}
