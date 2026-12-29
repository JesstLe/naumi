import { Suspense } from "react";
import { AdminCenterShell } from "@/components/admin/center-shell";
import { OrgPermissionsManager } from "@/components/admin/org-rbac/org-permissions-manager";
import { requireAdminMenuPage } from "@/lib/org-rbac/page-guard";

export const dynamic = "force-dynamic";
export const metadata = { title: "权限与可见范围 — Naumi", robots: { index: false, follow: false } };

export default async function AdminOrgPermissionsPage() {
  await requireAdminMenuPage("/admin/org/permissions", "org-permissions");
  return (
    <AdminCenterShell active="org-permissions">
      <Suspense>
        <OrgPermissionsManager />
      </Suspense>
    </AdminCenterShell>
  );
}
