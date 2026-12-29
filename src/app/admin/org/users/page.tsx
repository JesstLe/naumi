import { Suspense } from "react";
import { AdminCenterShell } from "@/components/admin/center-shell";
import { OrgUsersManager } from "@/components/admin/org-rbac/org-users-manager";
import { requireAdminMenuPage } from "@/lib/org-rbac/page-guard";

export const dynamic = "force-dynamic";
export const metadata = { title: "组织与人员 — Naumi", robots: { index: false, follow: false } };

export default async function AdminOrgUsersPage() {
  await requireAdminMenuPage("/admin/org/users", "org-users");
  return (
    <AdminCenterShell active="org-users">
      <Suspense>
        <OrgUsersManager />
      </Suspense>
    </AdminCenterShell>
  );
}
