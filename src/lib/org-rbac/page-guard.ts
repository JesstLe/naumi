import "server-only";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { adminPasswordState } from "@/lib/admin-auth";
import { adminDestination } from "@/lib/admin-navigation";
import { ADMIN_MENU_CATALOG } from "./contracts";
import { resolveAdminAccess, type AdminAccessContext } from "./policy";

/** Server Component page guard supporting both super-admin password sessions and scoped RBAC roles. */
export async function requireAdminMenuPage(destination: string, menu: string): Promise<AdminAccessContext> {
  const request = new Request("http://internal" + adminDestination(destination), { headers: await headers() });
  const ctx = await resolveAdminAccess(request);
  if (ctx) {
    if (ctx.isSuperAdmin || ctx.allowedMenus.includes(menu)) return ctx;
    const firstAllowed = ADMIN_MENU_CATALOG.find((m) => ctx.allowedMenus.includes(m.id));
    if (firstAllowed) redirect(firstAllowed.href);
    notFound();
  }
  const access = await adminPasswordState(request);
  if (access.configured) redirect(`/admin?next=${encodeURIComponent(adminDestination(destination))}`);
  notFound();
}
