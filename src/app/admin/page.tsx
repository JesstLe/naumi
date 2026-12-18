import { enterpriseSiteIdentity } from '@/lib/site-control/identity';
import { EnterpriseConsole } from '@/components/enterprise/enterprise-console';
import { Suspense } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AdminClient } from "@/components/admin/admin-client";
import { requireAdmin } from "@/lib/admin-auth";
import { adminDestination } from "@/lib/admin-navigation";
import { BRAND } from "@/lib/brand";

export const metadata = { title: `管理中心 — ${BRAND}`, robots: { index: false, follow: false } };

const PRESERVED_CENTER_PARAMS = ["section", "from", "to", "email", "q", "accountType", "status", "position", "period", "id", "source"] as const;

function centerRedirectTarget(params: Record<string, string | string[] | undefined>): string {
  const next = typeof params.next === "string" ? params.next : undefined;
  if (next) return adminDestination(next);
  const query = new URLSearchParams();
  for (const key of PRESERVED_CENTER_PARAMS) {
    const value = params[key];
    if (typeof value === "string" && value) query.set(key, value);
  }
  const qs = query.toString();
  return qs ? `/admin/center?${qs}` : "/admin/center";
}

export default async function AdminPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  if (enterpriseSiteIdentity()) {
    const query = Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    return <EnterpriseConsole initialQuery={query} identityAuthorityEnabled={process.env.NAUMI_IDENTITY_AUTHORITY_ENABLED === '1'} />;
  }
  if (params.view !== "settings") {
    const request = new Request("http://internal/admin", { headers: await headers() });
    if (await requireAdmin(request)) redirect(centerRedirectTarget(params));
  }
  return (
    <Suspense
      fallback={
        <div className="container py-20 text-sm text-muted-foreground">
          加载管理中心…
        </div>
      }
    >
      <AdminClient />
    </Suspense>
  );
}
