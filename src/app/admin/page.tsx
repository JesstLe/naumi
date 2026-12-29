import { enterpriseSiteIdentity } from '@/lib/site-control/identity';
import { EnterpriseConsole } from '@/components/enterprise/enterprise-console';
import { Suspense } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AdminClient } from "@/components/admin/admin-client";
import { requireAdmin } from "@/lib/admin-auth";
import { adminDestination } from "@/lib/admin-navigation";
import { BRAND } from "@/lib/brand";
import { biSectionMenu } from "@/lib/bi/access";
import { BI_SECTIONS, type BiSection } from "@/lib/bi/contracts";
import { resolveAdminAccess } from "@/lib/org-rbac/policy";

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

/** Map a destination path to the RBAC menu ID ONLY if that page uses `requireAdminMenuPage` (prevents redirect loops!). */
function rbacSafeRouteMenu(dest: string): string | null {
  try {
    const u = new URL(dest, "http://internal");
    if (u.pathname === "/admin/center") {
      const s = u.searchParams.get("section");
      const section = BI_SECTIONS.includes(s as BiSection) ? (s as BiSection) : "overview";
      return biSectionMenu(section);
    }
    if (u.pathname === "/admin/usage") return "usage";
    if (u.pathname === "/admin/org/users") return "org-users";
    if (u.pathname === "/admin/org/permissions") return "org-permissions";
    if (u.pathname === "/admin/org/reporting-tree") return "org-reporting-tree";
    return null;
  } catch {
    return null;
  }
}

const SCOPED_HOME_CANDIDATES: readonly { menu: string; href: string }[] = [
  { menu: "overview", href: "/admin/center" },
  { menu: "usage", href: "/admin/usage" },
  { menu: "org-users", href: "/admin/org/users" },
  { menu: "org-permissions", href: "/admin/org/permissions" },
  { menu: "org-reporting-tree", href: "/admin/org/reporting-tree" },
  { menu: "creations", href: "/admin/center?section=operations" },
  { menu: "users", href: "/admin/center?section=users" },
  { menu: "billing", href: "/admin/center?section=orders" },
];

export default async function AdminPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  if (enterpriseSiteIdentity()) {
    const query = Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    return <EnterpriseConsole initialQuery={query} identityAuthorityEnabled={process.env.NAUMI_IDENTITY_AUTHORITY_ENABLED === '1'} />;
  }
  if (params.view !== "settings") {
    const request = new Request("http://internal/admin", { headers: await headers() });
    if (await requireAdmin(request)) {
      redirect(centerRedirectTarget(params));
    }
    // Scoped RBAC manager (no super-admin nv_admin cookie): never bounce back to a requireAdminPage-only `next` URL.
    const access = await resolveAdminAccess(request);
    if (access) {
      if (typeof params.next === "string" && params.next) {
        const dest = adminDestination(params.next);
        const menu = rbacSafeRouteMenu(dest);
        if (menu && access.allowedMenus.includes(menu)) redirect(dest);
        // `next` points to a super-admin-only page (e.g. /admin/billing or /admin/tenants):
        // render AdminClient so the user can enter the super-admin password instead of looping.
      } else {
        const fallback = SCOPED_HOME_CANDIDATES.find((c) => access.allowedMenus.includes(c.menu));
        if (fallback) redirect(fallback.href);
      }
    }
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
