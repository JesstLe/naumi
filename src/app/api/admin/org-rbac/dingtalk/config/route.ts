import { NextResponse } from "next/server";
import { requireAdminAccess } from "@/lib/org-rbac/policy";
import { dingtalkConfigUpdateSchema } from "@/lib/org-rbac/contracts";
import { readDingTalkPublicConfig, saveDingTalkConfig } from "@/lib/org-rbac/dingtalk-client";
import { writeDingTalkConfigAudit } from "@/lib/org-rbac/service";
import { orgFailure, orgJson } from "@/lib/org-rbac/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const ctx = await requireAdminAccess(request, { menu: "org-users", requireBossOrSuper: true });
  if (ctx instanceof NextResponse) return ctx;
  try {
    return orgJson(await readDingTalkPublicConfig());
  } catch (err) {
    return orgFailure(err, "读取钉钉同步配置失败");
  }
}

export async function PUT(request: Request) {
  const ctx = await requireAdminAccess(request, { menu: "org-users", requireSuperAdmin: true, write: true });
  if (ctx instanceof NextResponse) return ctx;
  try {
    const body = dingtalkConfigUpdateSchema.parse(await request.json());
    const before = await readDingTalkPublicConfig();
    const config = await saveDingTalkConfig(body);
    await writeDingTalkConfigAudit(ctx.actor, before, config, Boolean(body.appSecret && body.appSecret.trim()));
    return orgJson({ ok: true, config });
  } catch (err) {
    return orgFailure(err, "保存钉钉同步配置失败");
  }
}
