import { Suspense } from "react";
import { requireAdminMenuPage } from "@/lib/org-rbac/page-guard";
import { UserUsage } from "@/components/admin/bi/user-usage";

export const dynamic = "force-dynamic";
export const metadata = { title: "用户用量 — Naumi", robots: { index: false, follow: false } };

export default async function AdminUsagePage() {
  await requireAdminMenuPage("/admin/usage", "usage");
  return <Suspense><UserUsage /></Suspense>;
}
