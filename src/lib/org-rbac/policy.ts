import "server-only";
import { NextResponse } from "next/server";
import { dbEnabled, getPool } from "@/platform/db/pool";
import { adminPasswordState, requireAdmin, resolveUserEmail } from "@/lib/admin-auth";
import { activeNativeUserEmail } from "@/lib/native-auth";
import { supabaseEnabled } from "@/lib/auth-mode";
import { bearer, emailFromToken } from "@/lib/supabase-admin";
import { enterpriseSiteIdentity } from "@/lib/site-control/identity";
import { isSameOriginRequest } from "@/lib/request-origin";
import { ALL_FEATURE_IDS, DEFAULT_POLICY, type AccessPolicy } from "@/lib/feature-access/catalog";
import {
  ADMIN_MENU_CATALOG,
  ALL_ADMIN_MENU_IDS,
  DATA_SCOPE_META,
  resolveEffectiveAccess,
  type DataScope,
  type DataScopeGrant,
  type VisibilityMode,
  type VisibilityPolicyRecord,
  type VisibilityPreview,
} from "./contracts";
import { ensureOrgRbacSchema, OrgRbacError } from "./schema";

export type AdminAccessContext = {
  actor: string;
  isSuperAdmin: boolean;
  isBossOrSuper: boolean;
  roleKeys: string[];
  roleNames: string[];
  allowedMenus: string[];
  dataScope: DataScope;
  dataMode: VisibilityMode;
  allData: boolean;
  /** `undefined` means unrestricted (all site data); `string[]` means restricted to this exact email set. */
  visibleEmails: string[] | undefined;
  /** `undefined` means can manage all non-admin subordinates; `string[]` means strict managed subordinate set. */
  managedEmails: string[] | undefined;
  canManageSubordinates: boolean;
  allowedFeatures: string[];
};

const accessByRequest = new WeakMap<Request, Promise<AdminAccessContext | null>>();

async function resolveAuthenticatedEmployeeEmail(request: Request): Promise<string | null> {
  if (supabaseEnabled) {
    const email = await emailFromToken(bearer(request));
    if (!email) return null;
    const normalized = email.trim().toLowerCase();
    // Validate banned / expiry status in PostgreSQL so offboarded Supabase users cannot retain admin access.
    const { rows } = await getPool().query<{ banned: boolean; account_expires_at: Date | null }>(
      "SELECT banned, account_expires_at FROM app_users WHERE email=$1",
      [normalized],
    );
    const user = rows[0];
    if (!user || user.banned || (user.account_expires_at && user.account_expires_at.getTime() <= Date.now())) {
      return null;
    }
    return normalized;
  }
  const native = await activeNativeUserEmail(request);
  return native ? native.trim().toLowerCase() : null;
}

type LoadedRoleRow = {
  id: string;
  role_key: string;
  role_name: string;
  data_scope: DataScope;
  admin_menus: string[];
  feature_mode: "default" | "custom";
  feature_allowed: string[];
};

type LoadedPolicyRow = {
  email: string;
  data_mode: VisibilityMode;
  admin_menu_mode: VisibilityMode;
  assigned_admin_menus: string[];
  feature_mode: VisibilityMode;
  assigned_features: string[];
  assigned_by: string | null;
  assigned_by_name: string | null;
  remark: string;
  version: number;
  updated_at: Date | null;
};

async function loadUserRbacSnapshot(email: string) {
  const pool = getPool();
  const normalized = email.trim().toLowerCase();
  const [rolesRes, policyRes, legacyRes, dirRes] = await Promise.all([
    pool.query<LoadedRoleRow>(
      `SELECT r.id, r.role_key, r.role_name, r.data_scope, r.admin_menus, r.feature_mode, r.feature_allowed
       FROM app_rbac_user_roles ur
       JOIN app_rbac_roles r ON r.id = ur.role_id
       WHERE ur.email = $1 AND r.status = 'active'
       ORDER BY r.sort_order ASC, r.role_key ASC`,
      [normalized],
    ),
    pool.query<LoadedPolicyRow>(
      `SELECT p.email, p.data_mode, p.admin_menu_mode, p.assigned_admin_menus,
              p.feature_mode, p.assigned_features, p.assigned_by,
              COALESCE(NULLIF(ad.flower_name, ''), au.name, p.assigned_by) AS assigned_by_name,
              p.remark, p.version, p.updated_at
       FROM app_rbac_visibility_policy p
       LEFT JOIN app_org_directory ad ON ad.email = p.assigned_by
       LEFT JOIN app_users au ON au.email = p.assigned_by
       WHERE p.email = $1`,
      [normalized],
    ),
    pool.query<{ mode: "default" | "custom"; allowed: string[]; version: number }>(
      "SELECT mode, allowed, version FROM app_feature_access WHERE email=$1",
      [normalized],
    ),
    pool.query<{
      email: string;
      dept_id: string | null;
      dept_name: string | null;
      dept_ancestors: string | null;
      manager_email: string | null;
      report_chain: string | null;
      real_name: string | null;
      flower_name: string | null;
      avatar_url: string | null;
      job_title: string | null;
      review_status: "approved" | "pending_review" | null;
    }>(
      `SELECT d.email, d.dept_id, dp.name AS dept_name, dp.ancestors AS dept_ancestors,
              d.manager_email, d.report_chain, d.real_name, d.flower_name, d.avatar_url,
              d.job_title, d.review_status
       FROM app_org_directory d
       LEFT JOIN app_org_departments dp ON dp.id = d.dept_id
       WHERE d.email = $1`,
      [normalized],
    ),
  ]);

  const roles = rolesRes.rows.map((r) => ({
    id: r.id,
    roleKey: r.role_key,
    roleName: r.role_name,
    dataScope: r.data_scope,
    adminMenus: Array.isArray(r.admin_menus) ? r.admin_menus : [],
    featureMode: r.feature_mode,
    featureAllowed: Array.isArray(r.feature_allowed) ? r.feature_allowed : [],
  }));
  const policyRow = policyRes.rows[0];
  const policy: VisibilityPolicyRecord = policyRow
    ? {
        email: normalized,
        dataMode: policyRow.data_mode,
        adminMenuMode: policyRow.admin_menu_mode,
        assignedAdminMenus: Array.isArray(policyRow.assigned_admin_menus) ? policyRow.assigned_admin_menus : [],
        featureMode: policyRow.feature_mode,
        assignedFeatures: Array.isArray(policyRow.assigned_features) ? policyRow.assigned_features : [],
        assignedBy: policyRow.assigned_by,
        assignedByName: policyRow.assigned_by_name || "",
        remark: policyRow.remark || "",
        version: Number(policyRow.version || 0),
        updatedAt: policyRow.updated_at ? policyRow.updated_at.toISOString() : null,
      }
    : {
        email: normalized,
        dataMode: "INHERIT",
        adminMenuMode: "INHERIT",
        assignedAdminMenus: [],
        featureMode: "INHERIT",
        assignedFeatures: [],
        assignedBy: null,
        assignedByName: "",
        remark: "",
        version: 0,
        updatedAt: null,
      };

  const legacy = legacyRes.rows[0]
    ? { mode: legacyRes.rows[0].mode, allowed: Array.isArray(legacyRes.rows[0].allowed) ? legacyRes.rows[0].allowed : [], version: Number(legacyRes.rows[0].version || 0) }
    : null;

  return { roles, policy, hasExplicitPolicy: Boolean(policyRow), legacy, dir: dirRes.rows[0] || null };
}

/** Expand active data scopes (`app_rbac_data_scopes`) into concrete email addresses. */
async function expandActiveDataScopes(email: string): Promise<{ emails: Set<string>; grants: DataScopeGrant[] }> {
  const pool = getPool();
  const res = await pool.query<{
    id: string;
    email: string;
    user_name: string | null;
    dept_name: string | null;
    scope_type: "DEPT" | "USER";
    target_id: string;
    role_in_scope: string;
    effective_from: string | null;
    effective_to: string | null;
    granted_by: string;
    created_at: Date;
    target_dept_name: string | null;
    target_user_name: string | null;
  }>(
    `SELECT s.id, s.email, COALESCE(NULLIF(od.flower_name, ''), u.name, s.email) AS user_name,
            COALESCE(dp.name, '') AS dept_name, s.scope_type, s.target_id, s.role_in_scope,
            to_char(s.effective_from, 'YYYY-MM-DD') AS effective_from,
            to_char(s.effective_to, 'YYYY-MM-DD') AS effective_to,
            s.granted_by, s.created_at,
            td.name AS target_dept_name,
            COALESCE(NULLIF(tod.flower_name, ''), tu.name, s.target_id) AS target_user_name
     FROM app_rbac_data_scopes s
     LEFT JOIN app_users u ON u.email = s.email
     LEFT JOIN app_org_directory od ON od.email = s.email
     LEFT JOIN app_org_departments dp ON dp.id = od.dept_id
     LEFT JOIN app_org_departments td ON s.scope_type = 'DEPT' AND td.id::text = s.target_id
     LEFT JOIN app_users tu ON s.scope_type = 'USER' AND tu.email = s.target_id
     LEFT JOIN app_org_directory tod ON s.scope_type = 'USER' AND tod.email = s.target_id
     WHERE s.email = $1
     ORDER BY s.created_at DESC`,
    [email],
  );

  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const emails = new Set<string>();
  const activeDeptIds: string[] = [];
  const grants: DataScopeGrant[] = [];

  for (const row of res.rows) {
    const expired = Boolean(row.effective_to && row.effective_to < today);
    const notStarted = Boolean(row.effective_from && row.effective_from > today);
    grants.push({
      id: row.id,
      email: row.email,
      userName: row.user_name || row.email,
      deptName: row.dept_name || "",
      scopeType: row.scope_type,
      targetId: row.target_id,
      targetLabel: row.scope_type === "DEPT" ? (row.target_dept_name || `部门#${row.target_id.slice(0, 8)}`) : (row.target_user_name || row.target_id),
      roleInScope: row.role_in_scope || "协作可见",
      effectiveFrom: row.effective_from,
      effectiveTo: row.effective_to,
      expired,
      grantedBy: row.granted_by,
      createdAt: row.created_at.toISOString(),
    });
    if (!expired && !notStarted) {
      if (row.scope_type === "USER") emails.add(row.target_id.toLowerCase());
      else if (row.scope_type === "DEPT") activeDeptIds.push(row.target_id);
    }
  }

  if (activeDeptIds.length > 0) {
    const deptUsers = await pool.query<{ email: string }>(
      `SELECT d.email
       FROM app_org_directory d
       JOIN app_org_departments dp ON dp.id = d.dept_id
       WHERE dp.id::text = ANY($1::text[])
          OR EXISTS (
            SELECT 1 FROM unnest($1::text[]) tid
            WHERE position('/' || tid || '/' in dp.ancestors) > 0
          )`,
      [activeDeptIds],
    );
    for (const r of deptUsers.rows) emails.add(r.email.toLowerCase());
  }

  return { emails, grants };
}

/**
 * Compute READ visibility (`visibleEmails`) and WRITE management authority (`subordinateEmails`).
 * - `subordinateEmails` is STRICTLY reporting-tree descendants (never peers/superiors in `dept_and_sub`),
 *   excluding platform admins / super_admin / boss accounts.
 * - When `dataMode === "ASSIGNED_ONLY"`, `subordinateEmails` is also intersected with `visibleEmails`.
 */
export async function computeScopeEmails(
  email: string,
  dataScope: DataScope,
  dataMode: VisibilityMode,
  deptId: string | null,
): Promise<{ visibleEmails: string[] | undefined; subordinateEmails: string[]; grants: DataScopeGrant[] }> {
  const normalized = email.trim().toLowerCase();
  const pool = getPool();

  // Strictly reporting-tree descendants using exact substring match (no LIKE wildcard injection on '_' / '%').
  const subRes = await pool.query<{ email: string; is_privileged: boolean }>(
    `SELECT d.email,
            (u.role = 'admin' OR EXISTS (
              SELECT 1 FROM app_rbac_user_roles ur
              JOIN app_rbac_roles r ON r.id = ur.role_id
              WHERE ur.email = d.email AND r.status = 'active' AND r.role_key IN ('super_admin', 'boss')
            )) AS is_privileged
     FROM app_org_directory d
     JOIN app_users u ON u.email = d.email
     WHERE d.email <> $1
       AND (d.manager_email = $1 OR position('/' || $1 || '/' in d.report_chain) > 0)`,
    [normalized],
  );
  const allReportDescendants = new Set(subRes.rows.map((r) => r.email.toLowerCase()));
  const manageableReportSubs = new Set(
    subRes.rows.filter((r) => !r.is_privileged).map((r) => r.email.toLowerCase()),
  );

  const { emails: extraScopeEmails, grants } = await expandActiveDataScopes(normalized);

  if (dataMode === "ASSIGNED_ONLY") {
    const assigned = new Set<string>([normalized, ...extraScopeEmails]);
    const restrictedSubs = [...manageableReportSubs].filter((e) => assigned.has(e)).sort();
    return {
      visibleEmails: [...assigned].sort(),
      subordinateEmails: restrictedSubs,
      grants,
    };
  }

  if (dataScope === "all") {
    return { visibleEmails: undefined, subordinateEmails: [...manageableReportSubs].sort(), grants };
  }

  const visible = new Set<string>([normalized, ...extraScopeEmails]);
  if (dataScope === "self_and_sub" || dataScope === "dept_and_sub") {
    for (const e of allReportDescendants) visible.add(e);
  }
  if (dataScope === "dept_and_sub" && deptId) {
    // Department subtree expands READ visibility only; never elevates write management over peers or superiors.
    const deptUsers = await pool.query<{ email: string }>(
      `SELECT d.email
       FROM app_org_directory d
       JOIN app_org_departments dp ON dp.id = d.dept_id
       WHERE dp.id = $1::uuid OR position('/' || $1 || '/' in dp.ancestors) > 0`,
      [deptId],
    );
    for (const r of deptUsers.rows) {
      visible.add(r.email.toLowerCase());
    }
  }

  return {
    visibleEmails: [...visible].sort(),
    // Guarantee managedEmails is always a subset of visibleEmails (including when dataScope === 'self').
    subordinateEmails: [...manageableReportSubs].filter((e) => visible.has(e)).sort(),
    grants,
  };
}

/**
 * Single source of truth for admin session & RBAC authorization.
 * - Preserves `nv_admin` password-gate semantics (verify-admin-access.ts stays 100% intact).
 * - Grants scoped admin access ONLY when a user holds active `app_rbac_user_roles` (or explicit policy) with admin menus.
 */
export function resolveAdminAccess(request: Request): Promise<AdminAccessContext | null> {
  const existing = accessByRequest.get(request);
  if (existing) return existing;

  const pending = (async (): Promise<AdminAccessContext | null> => {
    if (enterpriseSiteIdentity()) return null;

    // 1. Existing super-admin authentication (nv_admin password session, or role=admin when password unset, or ADMIN_EMAIL token)
    if (await requireAdmin(request)) {
      const actor = (await resolveUserEmail(request)) || "local-admin";
      return {
        actor,
        isSuperAdmin: true,
        isBossOrSuper: true,
        roleKeys: ["super_admin"],
        roleNames: ["超级管理员"],
        allowedMenus: [...ALL_ADMIN_MENU_IDS],
        dataScope: "all",
        dataMode: "INHERIT",
        allData: true,
        visibleEmails: undefined,
        managedEmails: undefined,
        canManageSubordinates: true,
        allowedFeatures: [...ALL_FEATURE_IDS],
      };
    }

    if (!dbEnabled) return null;

    // 2. Scoped employee RBAC login (active non-banned user with explicit RBAC role bindings)
    const employeeEmail = await resolveAuthenticatedEmployeeEmail(request);
    if (!employeeEmail) return null;

    await ensureOrgRbacSchema();
    const { roles, policy, hasExplicitPolicy, legacy, dir } = await loadUserRbacSnapshot(employeeEmail);
    if (roles.length === 0 && !hasExplicitPolicy) {
      // No RBAC roles assigned -> strictly denied (never bypasses password gate!)
      return null;
    }

    const roleKeys = roles.map((r) => r.roleKey);
    const roleNames = roles.map((r) => r.roleName);
    // CRITICAL security invariant: ONLY Step 1 (`requireAdmin(request)`) may grant `isSuperAdmin`.
    // When `admin_password_hash` is configured, an employee holding the `super_admin` RBAC role
    // MUST still unlock the `nv_admin` password gate instead of bypassing it via `nv_user`.
    if (roleKeys.includes("super_admin")) {
      const pwState = await adminPasswordState(request);
      if (pwState.configured && !pwState.authenticated) {
        return null;
      }
    }
    const isSuperAdmin = false;
    const isBossOrSuper = roleKeys.includes("boss");

    const effective = resolveEffectiveAccess({
      isSuperAdmin: false,
      roles: roles.filter((r) => r.roleKey !== "super_admin"),
      policy: hasExplicitPolicy ? policy : null,
      legacyFeaturePolicy: legacy,
    });

    if (effective.adminMenus.length === 0) {
      return null;
    }

    const { visibleEmails, subordinateEmails } = await computeScopeEmails(
      employeeEmail,
      effective.dataScope,
      effective.dataMode,
      dir?.dept_id ?? null,
    );

    const canManageSubordinates =
      isBossOrSuper ||
      effective.adminMenus.includes("org-permissions") ||
      subordinateEmails.length > 0;

    return {
      actor: employeeEmail,
      isSuperAdmin,
      isBossOrSuper,
      roleKeys,
      roleNames,
      allowedMenus: effective.adminMenus,
      dataScope: effective.dataScope,
      dataMode: effective.dataMode,
      allData: visibleEmails === undefined,
      visibleEmails,
      managedEmails: isBossOrSuper ? undefined : subordinateEmails,
      canManageSubordinates,
      allowedFeatures: effective.featureAllowed,
    };
  })();

  accessByRequest.set(request, pending);
  void pending.catch(() => {
    if (accessByRequest.get(request) === pending) accessByRequest.delete(request);
  });
  return pending;
}

export async function requireAdminAccess(
  request: Request,
  options: { menu?: string; requireSuperAdmin?: boolean; requireBossOrSuper?: boolean; write?: boolean; unauthorizedStatus?: 401 | 403 | 404 } = {},
): Promise<AdminAccessContext | NextResponse> {
  const ctx = await resolveAdminAccess(request);
  const privateHeaders = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie, Authorization" };
  if (!ctx) {
    const status = options.unauthorizedStatus ?? 403;
    return NextResponse.json({ error: status === 404 ? "页面不存在" : "无后台访问权限，请先登录管理员账号" }, { status, headers: privateHeaders });
  }
  if (options.requireSuperAdmin && !ctx.isSuperAdmin) {
    return NextResponse.json({ error: "需要超级管理员权限" }, { status: 403, headers: privateHeaders });
  }
  if (options.requireBossOrSuper && !ctx.isBossOrSuper) {
    return NextResponse.json({ error: "需要管理员或企业老板权限" }, { status: 403, headers: privateHeaders });
  }
  if (options.menu && !ctx.isSuperAdmin && !ctx.allowedMenus.includes(options.menu)) {
    return NextResponse.json({ error: "当前账号未被授予该后台模块权限，请联系直属主管或管理员" }, { status: 403, headers: privateHeaders });
  }
  if (options.write && !isSameOriginRequest(request)) {
    return NextResponse.json({ error: "请求来源无效" }, { status: 403, headers: privateHeaders });
  }
  if (!dbEnabled) {
    return NextResponse.json({ error: "数据库未配置" }, { status: 503, headers: privateHeaders });
  }
  return ctx;
}

/**
 * Resolve frontend creative feature policy combining RBAC roles + personal visibility override
 * + backward-compatible `app_feature_access` custom overrides.
 */
export async function resolveRbacFeaturePolicy(
  email: string,
  legacyPolicy: AccessPolicy,
): Promise<AccessPolicy> {
  if (!dbEnabled) return legacyPolicy;
  await ensureOrgRbacSchema();
  const normalized = email.trim().toLowerCase();
  const [{ roles, policy, hasExplicitPolicy }, accountRoleRes] = await Promise.all([
    loadUserRbacSnapshot(normalized),
    getPool().query<{ role: string }>("SELECT role FROM app_users WHERE email=$1", [normalized]),
  ]);
  if (!hasExplicitPolicy && roles.length === 0) return legacyPolicy;

  const isPlatformAdmin = accountRoleRes.rows[0]?.role === "admin";
  const effective = resolveEffectiveAccess({
    isSuperAdmin: isPlatformAdmin || roles.some((r) => r.roleKey === "super_admin"),
    roles,
    policy: hasExplicitPolicy ? policy : null,
    legacyFeaturePolicy: legacyPolicy.mode === "custom" ? legacyPolicy : null,
  });
  return {
    mode: effective.featureMode,
    allowed: effective.featureAllowed,
    // Keep app_feature_access CAS version decoupled from app_rbac_visibility_policy.version
    version: legacyPolicy.version,
  };
}

/** Strictly enforce supervisor ceiling before mutating a subordinate's visibility policy or data scopes. */
export function assertWithinCallerCeiling(
  caller: AdminAccessContext,
  targetEmail: string,
  requested: {
    adminMenuMode?: VisibilityMode;
    assignedAdminMenus?: readonly string[];
    featureMode?: VisibilityMode;
    assignedFeatures?: readonly string[];
  },
): void {
  const target = targetEmail.trim().toLowerCase();
  if (!caller.isBossOrSuper) {
    if (target === caller.actor.toLowerCase()) {
      throw new OrgRbacError("不能修改自己的可见范围策略", 403, "SELF_POLICY_FORBIDDEN");
    }
    if (!caller.managedEmails || !caller.managedEmails.includes(target)) {
      throw new OrgRbacError("目标员工不在您管辖的下属范围内，无权配置", 403, "NOT_SUBORDINATE");
    }
  }
  if (!caller.isSuperAdmin) {
    const callerMenus = new Set(caller.allowedMenus);
    if (requested.adminMenuMode === "ASSIGNED_ONLY" && requested.assignedAdminMenus) {
      const exceeded = requested.assignedAdminMenus.filter((m) => !callerMenus.has(m));
      if (exceeded.length > 0) {
        throw new OrgRbacError(`不可越权分配超出您自身权限上限的后台菜单：${exceeded.join(", ")}`, 403, "MENU_CEILING_EXCEEDED");
      }
    }
    const callerFeatures = new Set(caller.allowedFeatures);
    if (requested.featureMode === "ASSIGNED_ONLY" && requested.assignedFeatures) {
      const exceeded = requested.assignedFeatures.filter((f) => !callerFeatures.has(f));
      if (exceeded.length > 0) {
        throw new OrgRbacError(`不可越权分配超出您自身上限的创作功能：${exceeded.join(", ")}`, 403, "FEATURE_CEILING_EXCEEDED");
      }
    }
  }
}

/** Read-only single-source-of-truth visibility preview (never modifies sessions, cookies, or audit state). */
export async function buildVisibilityPreview(caller: AdminAccessContext, targetEmailRaw: string): Promise<VisibilityPreview> {
  await ensureOrgRbacSchema();
  const targetEmail = targetEmailRaw.trim().toLowerCase();
  const pool = getPool();

  if (!caller.isBossOrSuper) {
    const allowedToPreview = targetEmail === caller.actor.toLowerCase() || Boolean(caller.managedEmails?.includes(targetEmail));
    if (!allowedToPreview) {
      throw new OrgRbacError("仅可预览本人及名下下属的可见范围", 403, "PREVIEW_FORBIDDEN");
    }
  }

  const userRes = await pool.query<{ email: string; name: string; role: string; banned: boolean }>(
    "SELECT email, name, role, banned FROM app_users WHERE email=$1",
    [targetEmail],
  );
  const user = userRes.rows[0];
  if (!user) throw new OrgRbacError("员工不存在", 404, "USER_NOT_FOUND");

  const { roles, policy, hasExplicitPolicy, legacy, dir } = await loadUserRbacSnapshot(targetEmail);
  const subjectSuperAdmin = user.role === "admin" || roles.some((r) => r.roleKey === "super_admin");
  const effective = resolveEffectiveAccess({
    isSuperAdmin: subjectSuperAdmin,
    roles,
    policy: hasExplicitPolicy ? policy : null,
    legacyFeaturePolicy: legacy,
  });

  const { visibleEmails, subordinateEmails, grants } = await computeScopeEmails(
    targetEmail,
    effective.dataScope,
    effective.dataMode,
    dir?.dept_id ?? null,
  );

  // Build reporting chain array (root -> ... -> self)
  const chainEmails = (dir?.report_chain || `/${targetEmail}/`)
    .split("/")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const chainRes = chainEmails.length
    ? await pool.query<{ email: string; name: string; flower_name: string | null; job_title: string | null }>(
        `SELECT u.email, u.name, d.flower_name, d.job_title
         FROM app_users u LEFT JOIN app_org_directory d ON d.email = u.email
         WHERE u.email = ANY($1::text[])`,
        [chainEmails],
      )
    : { rows: [] };
  const chainMap = new Map(chainRes.rows.map((r) => [r.email.toLowerCase(), r]));
  const reportingChain = chainEmails
    .map((e) => {
      const r = chainMap.get(e);
      if (!r) return null;
      return { email: e, name: r.name, flowerName: r.flower_name || r.name, jobTitle: r.job_title || "" };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  // Subordinates summary
  const subsRes = subordinateEmails.length
    ? await pool.query<{ email: string; name: string; flower_name: string | null; dept_name: string | null; job_title: string | null; manager_email: string | null }>(
        `SELECT u.email, u.name, d.flower_name, dp.name AS dept_name, d.job_title, d.manager_email
         FROM app_users u
         LEFT JOIN app_org_directory d ON d.email = u.email
         LEFT JOIN app_org_departments dp ON dp.id = d.dept_id
         WHERE u.email = ANY($1::text[]) AND NOT u.banned
         ORDER BY COALESCE(NULLIF(d.flower_name,''), u.name)`,
        [subordinateEmails],
      )
    : { rows: [] };

  const visibleMemberCount = visibleEmails === undefined
    ? Number((await pool.query("SELECT count(*)::int AS n FROM app_users WHERE NOT banned")).rows[0]?.n || 0)
    : visibleEmails.length;

  const canManage =
    caller.isBossOrSuper ||
    (targetEmail !== caller.actor.toLowerCase() && Boolean(caller.managedEmails?.includes(targetEmail)));

  return {
    asOf: new Date().toISOString(),
    canManage,
    subject: {
      email: targetEmail,
      name: user.name,
      flowerName: dir?.flower_name || user.name,
      realName: dir?.real_name || "",
      avatarUrl: dir?.avatar_url || "",
      deptName: dir?.dept_name || "未分组",
      jobTitle: dir?.job_title || "",
      banned: user.banned,
      reviewStatus: dir?.review_status || "approved",
      roleNames: roles.length ? roles.map((r) => r.roleName) : (user.role === "admin" ? ["超级管理员"] : ["未分配角色"]),
      roleKeys: roles.length ? roles.map((r) => r.roleKey) : (user.role === "admin" ? ["super_admin"] : []),
      effectiveDataScope: effective.dataScope,
      dataScopeLabel: DATA_SCOPE_META[effective.dataScope].label,
    },
    policy,
    reportingChain,
    subordinates: subsRes.rows.map((r) => ({
      email: r.email,
      name: r.name,
      flowerName: r.flower_name || r.name,
      deptName: r.dept_name || "未分组",
      jobTitle: r.job_title || "",
      direct: (r.manager_email || "").toLowerCase() === targetEmail,
    })),
    effectiveAdminMenus: ADMIN_MENU_CATALOG.filter((m) => effective.adminMenus.includes(m.id)),
    effectiveFeatures: {
      mode: effective.featureMode,
      allowed: effective.featureAllowed,
      totalCount: ALL_FEATURE_IDS.length,
    },
    extraScopes: grants,
    visibleMemberCount,
    allData: visibleEmails === undefined,
  };
}
