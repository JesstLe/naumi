import { Suspense } from "react";
import { AdminCenterShell } from "@/components/admin/center-shell";
import { OrgReportingTree } from "@/components/admin/org-rbac/org-reporting-tree";
import { requireAdminMenuPage } from "@/lib/org-rbac/page-guard";

export const dynamic = "force-dynamic";
export const metadata = { title: "汇报关系树 — Naumi", robots: { index: false, follow: false } };

export default async function AdminOrgReportingTreePage() {
  await requireAdminMenuPage("/admin/org/reporting-tree", "org-reporting-tree");
  return (
    <AdminCenterShell active="org-reporting-tree">
      <Suspense>
        <OrgReportingTree />
      </Suspense>
    </AdminCenterShell>
  );
}
