import {AdminCenterShell} from "@/components/admin/center-shell";
import {Suspense} from "react";
import {PlatformConsole} from "@/components/saas/platform-console";
import { biSectionMenu } from "@/lib/bi/access";
import { requireAdminMenuPage } from "@/lib/org-rbac/page-guard";
import { BI_SECTIONS, type BiSection } from "@/lib/bi/contracts";
import { BiDashboard } from "@/components/admin/bi/dashboard";

export const dynamic = "force-dynamic";
export const metadata = { title: "管理中心 — Naumi", robots: { index: false, follow: false } };

export default async function AdminCenterPage({ searchParams }: { searchParams: Promise<{ section?: string }> }) {
  const query = await searchParams;
  const section = BI_SECTIONS.includes(query.section as BiSection) ? query.section as BiSection : "overview";
  const access = await requireAdminMenuPage(`/admin/center?section=${section}`, biSectionMenu(section));
  // The SaaS summary cards stay on top for super-admins; the operations overview
  // (consumption / revenue / artwork metrics, date-filtered trend and drill-down)
  // renders below and is automatically scoped to each RBAC manager's visible members.
  return (
    <AdminCenterShell active={section}>
      {section === "overview" && access.isSuperAdmin && <Suspense><PlatformConsole embedded /></Suspense>}
      <Suspense><BiDashboard initialSection={section} embedded /></Suspense>
    </AdminCenterShell>
  );
}
