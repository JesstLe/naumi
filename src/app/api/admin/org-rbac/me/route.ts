import { resolveAdminAccess } from "@/lib/org-rbac/policy";
import { orgJson } from "@/lib/org-rbac/http";
import { ADMIN_MENU_CATALOG, DATA_SCOPE_META } from "@/lib/org-rbac/contracts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const ctx = await resolveAdminAccess(request);
  if (!ctx) {
    return orgJson({ authenticated: false, allowedMenus: [] }, 401);
  }
  return orgJson({
    authenticated: true,
    actor: ctx.actor,
    isSuperAdmin: ctx.isSuperAdmin,
    isBossOrSuper: ctx.isBossOrSuper,
    roleKeys: ctx.roleKeys,
    roleNames: ctx.roleNames,
    allowedMenus: ctx.allowedMenus,
    dataScope: ctx.dataScope,
    dataScopeLabel: DATA_SCOPE_META[ctx.dataScope].label,
    allData: ctx.allData,
    canManageSubordinates: ctx.canManageSubordinates,
    menuCatalog: ADMIN_MENU_CATALOG,
  });
}
