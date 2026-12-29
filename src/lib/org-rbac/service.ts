import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { getPool } from "@/platform/db/pool";
import { hashPassword } from "@/lib/pw";
import { USERNAME_DOMAIN, loginIdentifierToEmail } from "@/lib/account-identity";
import { getBillingRuntime } from "@/lib/billing/runtime";
import { expiryFrom } from "@/lib/billing/rules/schema";
import { ALL_FEATURE_IDS } from "@/lib/feature-access/catalog";
import {
  ALL_ADMIN_MENU_IDS,
  ADMIN_MENU_CATALOG,
  BUILTIN_ROLE_KEYS,
  DATA_SCOPE_META,
  createDataScopeSchema,
  createRoleSchema,
  highestDataScope,
  saveVisibilityPolicySchema,
  updateRoleSchema,
  upsertDepartmentSchema,
  wouldCreateReportCycle,
  type DataScope,
  type DataScopeGrant,
  type DingTalkConfigPublic,
  type ManagedSubordinateRow,
  type OrgDepartment,
  type OrgDirectoryUser,
  type RbacRole,
  type ReportingTreeNode,
  type VisibilityMode,
  type VisibilityPolicyRecord,
} from "./contracts";
import { rebuildAllReportChainsTx, rebuildDepartmentAncestorsTx, getLatestDingTalkSyncStatus } from "./dingtalk-sync";
import { assertWithinCallerCeiling, type AdminAccessContext } from "./policy";
import { ensureOrgRbacSchema, OrgRbacError } from "./schema";

const UUID_SCHEMA = z.string().uuid();

function normalizeUuidIds(ids: readonly string[], fieldLabel: string): string[] {
  const out: string[] = [];
  for (const raw of ids) {
    const trimmed = String(raw || "").trim();
    if (!UUID_SCHEMA.safeParse(trimmed).success) {
      throw new OrgRbacError(`${fieldLabel}格式无效`, 400, "INVALID_UUID");
    }
    if (!out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

/**
 * Enforce privilege-escalation boundaries for non-super-admin callers (e.g. `boss`):
 * 1. Cannot mutate self, platform `app_users.role='admin'`, or users holding `super_admin` / `boss`.
 * 2. Cannot assign `super_admin` / `boss` roles or any role whose menus / features / dataScope exceed caller's ceiling.
 */
async function assertCanMutateUserTx(
  tx: PoolClient,
  caller: AdminAccessContext,
  targetEmail: string,
  options: { allowSelf?: boolean } = {},
): Promise<void> {
  if (caller.isSuperAdmin) return;
  const target = targetEmail.trim().toLowerCase();
  if (!options.allowSelf && target === caller.actor.toLowerCase()) {
    throw new OrgRbacError("不能直接修改当前登录账号自身的角色或安全状态", 403, "SELF_MUTATION_FORBIDDEN");
  }
  const res = await tx.query<{ role: string; privileged_rbac: boolean }>(
    `SELECT u.role,
            EXISTS (
              SELECT 1 FROM app_rbac_user_roles ur
              JOIN app_rbac_roles r ON r.id = ur.role_id
              WHERE ur.email = u.email AND r.status = 'active' AND r.role_key IN ('super_admin', 'boss')
            ) AS privileged_rbac
     FROM app_users u WHERE u.email = $1`,
    [target],
  );
  const row = res.rows[0];
  if (row && (row.role === "admin" || row.privileged_rbac)) {
    throw new OrgRbacError("非超级管理员无权修改超级管理员或企业老板账号", 403, "PRIVILEGED_TARGET_FORBIDDEN");
  }
}

async function assertAssignableRolesTx(
  tx: PoolClient,
  caller: AdminAccessContext,
  roleIds: readonly string[],
): Promise<string[]> {
  if (roleIds.length === 0) return [];
  const validIds = normalizeUuidIds(roleIds, "角色编号");
  const { rows } = await tx.query<{
    id: string;
    role_key: string;
    data_scope: DataScope;
    admin_menus: string[];
    feature_mode: "default" | "custom";
    feature_allowed: string[];
  }>(
    "SELECT id, role_key, data_scope, admin_menus, feature_mode, feature_allowed FROM app_rbac_roles WHERE id = ANY($1::uuid[]) AND status='active'",
    [validIds],
  );
  if (rows.length !== validIds.length) {
    throw new OrgRbacError("包含无效或已停用的角色编号", 400, "INVALID_ROLE");
  }
  if (!caller.isSuperAdmin) {
    const callerMenus = new Set(caller.allowedMenus);
    const callerFeatures = new Set(caller.allowedFeatures);
    const callerHasAllFeatures = callerFeatures.size >= ALL_FEATURE_IDS.length;
    const callerScopeRank = DATA_SCOPE_META[caller.dataScope].rank;
    for (const r of rows) {
      if (r.role_key === "super_admin" || r.role_key === "boss") {
        throw new OrgRbacError("非超级管理员不可分配超级管理员或企业老板角色", 403, "ROLE_ESCALATION_FORBIDDEN");
      }
      if (DATA_SCOPE_META[r.data_scope].rank > callerScopeRank) {
        throw new OrgRbacError(`角色「${r.role_key}」数据范围超出您自身权限上限`, 403, "ROLE_CEILING_EXCEEDED");
      }
      const menus = Array.isArray(r.admin_menus) ? r.admin_menus : [];
      if (menus.some((m) => !callerMenus.has(m))) {
        throw new OrgRbacError(`角色「${r.role_key}」包含超出您自身上限的后台菜单`, 403, "ROLE_CEILING_EXCEEDED");
      }
      if (r.feature_mode === "default" && !callerHasAllFeatures) {
        throw new OrgRbacError(`角色「${r.role_key}」包含超出您自身上限的前台创作功能`, 403, "ROLE_CEILING_EXCEEDED");
      }
      if (r.feature_mode === "custom" && Array.isArray(r.feature_allowed) && r.feature_allowed.some((f) => !callerFeatures.has(f))) {
        throw new OrgRbacError(`角色「${r.role_key}」包含超出您自身上限的前台创作功能`, 403, "ROLE_CEILING_EXCEEDED");
      }
    }
  }
  return rows.map((r) => r.id);
}

function assertRoleTemplateWithinCeiling(
  caller: AdminAccessContext,
  input: { roleKey?: string; dataScope: DataScope; adminMenus: readonly string[]; featureMode: "default" | "custom"; featureAllowed: readonly string[] },
) {
  if (caller.isSuperAdmin) return;
  if (input.roleKey === "super_admin" || input.roleKey === "boss") {
    throw new OrgRbacError("仅超级管理员可修改或创建内置高权限角色", 403, "ROLE_ESCALATION_FORBIDDEN");
  }
  if (DATA_SCOPE_META[input.dataScope].rank > DATA_SCOPE_META[caller.dataScope].rank) {
    throw new OrgRbacError("角色数据范围不可超出您自身权限上限", 403, "ROLE_CEILING_EXCEEDED");
  }
  const callerMenus = new Set(caller.allowedMenus);
  const exceededMenus = input.adminMenus.filter((m) => !callerMenus.has(m));
  if (exceededMenus.length > 0) {
    throw new OrgRbacError(`角色后台菜单超出您自身上限：${exceededMenus.join(", ")}`, 403, "ROLE_CEILING_EXCEEDED");
  }
  const callerFeatures = new Set(caller.allowedFeatures);
  if (input.featureMode === "default" && callerFeatures.size < ALL_FEATURE_IDS.length) {
    throw new OrgRbacError("角色前台功能范围超出您自身权限上限", 403, "ROLE_CEILING_EXCEEDED");
  }
  if (input.featureMode === "custom" && input.featureAllowed.some((f) => !callerFeatures.has(f))) {
    throw new OrgRbacError("角色前台功能白名单超出您自身权限上限", 403, "ROLE_CEILING_EXCEEDED");
  }
}

export async function writeDingTalkConfigAudit(
  actor: string,
  before: DingTalkConfigPublic,
  after: DingTalkConfigPublic,
  secretRotated: boolean,
): Promise<void> {
  await ensureOrgRbacSchema();
  const tx = await getPool().connect();
  try {
    await tx.query("BEGIN");
    await writeAuditTx(tx, {
      actor,
      targetType: "dingtalk_config",
      targetId: "singleton",
      action: "dingtalk.config.update",
      reason: secretRotated ? "更新钉钉同步配置（已轮换 AppSecret）" : "更新钉钉同步配置",
      before,
      after: { ...after, secretRotated },
    });
    await tx.query("COMMIT");
  } catch (err) {
    await tx.query("ROLLBACK");
    throw err;
  } finally {
    tx.release();
  }
}

async function writeAuditTx(
  tx: PoolClient,
  input: {
    id?: string;
    actor: string;
    targetType: string;
    targetId: string;
    action: string;
    reason?: string;
    before?: unknown;
    after?: unknown;
  },
) {
  const id = input.id || randomUUID();
  const fp = createHash("sha256")
    .update(JSON.stringify({ actor: input.actor, targetType: input.targetType, targetId: input.targetId, action: input.action, after: input.after }))
    .digest("hex");
  await tx.query(
    `INSERT INTO app_rbac_audit_log(id, actor, target_type, target_id, action, reason, fingerprint, before_state, after_state)
     VALUES($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb)
     ON CONFLICT (id) DO NOTHING`,
    [
      id,
      input.actor,
      input.targetType,
      input.targetId,
      input.action,
      (input.reason || "").slice(0, 300),
      fp,
      input.before === undefined ? null : JSON.stringify(input.before),
      input.after === undefined ? null : JSON.stringify(input.after),
    ],
  );
}

// -------------------- Departments --------------------

export async function listDepartmentTree(caller?: AdminAccessContext): Promise<{ flat: OrgDepartment[]; tree: OrgDepartment[]; totalActiveUsers: number }> {
  await ensureOrgRbacSchema();
  const pool = getPool();
  const scoped = Boolean(caller && !caller.isBossOrSuper);
  const [deptsRes, countsRes, totalRes] = await Promise.all([
    pool.query<{
      id: string;
      parent_id: string | null;
      ancestors: string;
      name: string;
      leader_email: string | null;
      leader_name: string;
      ding_dept_id: string | null;
      sort_order: number;
      status: "active" | "disabled";
    }>("SELECT id, parent_id, ancestors, name, leader_email, leader_name, ding_dept_id, sort_order, status FROM app_org_departments ORDER BY sort_order ASC, name ASC"),
    scoped
      ? Promise.resolve({ rows: [] as { dept_id: string; cnt: number }[] })
      : pool.query<{ dept_id: string; cnt: number }>(
          `SELECT d.dept_id, count(*)::int AS cnt
           FROM app_org_directory d
           JOIN app_users u ON u.email = d.email
           WHERE d.dept_id IS NOT NULL AND NOT u.banned
           GROUP BY d.dept_id`,
        ),
    scoped
      ? Promise.resolve({ rows: [{ n: caller?.visibleEmails?.length ?? 0 }] })
      : pool.query<{ n: number }>("SELECT count(*)::int AS n FROM app_users WHERE NOT banned"),
  ]);

  const directCount = new Map(countsRes.rows.map((r) => [r.dept_id, r.cnt]));
  const nodeMap = new Map<string, OrgDepartment>();
  const flat: OrgDepartment[] = deptsRes.rows.map((r) => {
    const item: OrgDepartment = {
      id: r.id,
      parentId: r.parent_id,
      ancestors: r.ancestors,
      name: r.name,
      leaderEmail: scoped ? null : r.leader_email,
      leaderName: scoped ? null : (r.leader_name || null),
      dingDeptId: scoped ? null : r.ding_dept_id,
      sortOrder: r.sort_order,
      status: r.status,
      memberCount: directCount.get(r.id) || 0,
      subtreeMemberCount: directCount.get(r.id) || 0,
      children: [],
    };
    nodeMap.set(item.id, item);
    return item;
  });

  const roots: OrgDepartment[] = [];
  for (const node of flat) {
    if (node.parentId && nodeMap.has(node.parentId)) {
      nodeMap.get(node.parentId)!.children!.push(node);
    } else {
      roots.push(node);
    }
  }
  const sumSubtree = (n: OrgDepartment): number => {
    let total = n.memberCount;
    for (const c of n.children || []) total += sumSubtree(c);
    n.subtreeMemberCount = total;
    return total;
  };
  for (const r of roots) sumSubtree(r);

  return { flat, tree: roots, totalActiveUsers: totalRes.rows[0]?.n || 0 };
}

export async function upsertDepartment(actor: string, rawInput: unknown): Promise<OrgDepartment> {
  const input = upsertDepartmentSchema.parse(rawInput);
  await ensureOrgRbacSchema();
  const pool = getPool();
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    const leaderEmail = input.leaderEmail ? loginIdentifierToEmail(input.leaderEmail) : null;
    let leaderName = "";
    if (leaderEmail) {
      const lr = await tx.query<{ display: string }>(
        "SELECT COALESCE(NULLIF(d.flower_name, ''), u.name) AS display FROM app_users u LEFT JOIN app_org_directory d ON d.email=u.email WHERE u.email=$1",
        [leaderEmail],
      );
      if (!lr.rows[0]) throw new OrgRbacError("部门负责人账号不存在", 404);
      leaderName = lr.rows[0].display;
    }

    if (input.parentId) {
      const pr = await tx.query("SELECT id, ancestors FROM app_org_departments WHERE id=$1", [input.parentId]);
      if (!pr.rowCount) throw new OrgRbacError("上级部门不存在", 404);
      if (input.id && (input.parentId === input.id || String(pr.rows[0].ancestors || "").includes(`/${input.id}/`))) {
        throw new OrgRbacError("上级部门不能选择自己或自己的下级子部门", 409);
      }
    }

    let id = input.id || randomUUID();
    if (input.id) {
      const before = (await tx.query("SELECT * FROM app_org_departments WHERE id=$1 FOR UPDATE", [input.id])).rows[0];
      if (!before) throw new OrgRbacError("部门不存在", 404);
      await tx.query(
        "UPDATE app_org_departments SET parent_id=$2, name=$3, leader_email=$4, leader_name=$5, sort_order=$6, status=$7, updated_at=now() WHERE id=$1",
        [input.id, input.parentId ?? null, input.name, leaderEmail, leaderName, input.sortOrder, input.status],
      );
      await rebuildDepartmentAncestorsTx(tx);
      await writeAuditTx(tx, { actor, targetType: "department", targetId: id, action: "dept.update", reason: `更新部门 ${input.name}`, before, after: input });
    } else {
      await tx.query(
        `INSERT INTO app_org_departments(id, parent_id, ancestors, name, leader_email, leader_name, sort_order, status)
         VALUES($1, $2, '/', $3, $4, $5, $6, $7)`,
        [id, input.parentId ?? null, input.name, leaderEmail, leaderName, input.sortOrder, input.status],
      );
      await rebuildDepartmentAncestorsTx(tx);
      await writeAuditTx(tx, { actor, targetType: "department", targetId: id, action: "dept.create", reason: `新建部门 ${input.name}`, after: input });
    }

    const row = (await tx.query("SELECT * FROM app_org_departments WHERE id=$1", [id])).rows[0];
    await tx.query("COMMIT");
    return {
      id: row.id,
      parentId: row.parent_id,
      ancestors: row.ancestors,
      name: row.name,
      leaderEmail: row.leader_email,
      leaderName: row.leader_name || null,
      dingDeptId: row.ding_dept_id,
      sortOrder: row.sort_order,
      status: row.status,
      memberCount: 0,
      subtreeMemberCount: 0,
    };
  } catch (err) {
    await tx.query("ROLLBACK");
    throw err;
  } finally {
    tx.release();
  }
}

export async function deleteDepartment(actor: string, deptId: string): Promise<void> {
  await ensureOrgRbacSchema();
  const pool = getPool();
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    const existing = (await tx.query("SELECT * FROM app_org_departments WHERE id=$1 FOR UPDATE", [deptId])).rows[0];
    if (!existing) throw new OrgRbacError("部门不存在", 404);
    const children = await tx.query("SELECT 1 FROM app_org_departments WHERE parent_id=$1 LIMIT 1", [deptId]);
    if (children.rowCount) throw new OrgRbacError("该部门下仍有子部门，请先移除或调整子部门", 409);
    const members = await tx.query("SELECT 1 FROM app_org_directory WHERE dept_id=$1 LIMIT 1", [deptId]);
    if (members.rowCount) throw new OrgRbacError("该部门下仍有归属人员，请先调岗后再删除", 409);
    await tx.query("DELETE FROM app_org_departments WHERE id=$1", [deptId]);
    await writeAuditTx(tx, { actor, targetType: "department", targetId: deptId, action: "dept.delete", reason: `删除部门 ${existing.name}`, before: existing });
    await tx.query("COMMIT");
  } catch (err) {
    await tx.query("ROLLBACK");
    throw err;
  } finally {
    tx.release();
  }
}

// -------------------- Organization Users Directory --------------------

export async function listOrgUsers(
  caller: AdminAccessContext,
  params: { deptId?: string; keyword?: string; status?: string; dingBound?: string; page?: number; size?: number },
): Promise<{
  users: OrgDirectoryUser[];
  total: number;
  page: number;
  size: number;
  stats: { activeCount: number; disabledCount: number; pendingReviewCount: number; dingBoundCount: number };
}> {
  await ensureOrgRbacSchema();
  const pool = getPool();
  const rawPage = Number(params.page ?? 1);
  const rawSize = Number(params.size ?? 25);
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.trunc(rawPage)) : 1;
  const size = Number.isFinite(rawSize) ? Math.min(100, Math.max(10, Math.trunc(rawSize))) : 25;
  const offset = (page - 1) * size;

  const conds: string[] = [];
  const binds: unknown[] = [];
  const pushBind = (v: unknown) => { binds.push(v); return `$${binds.length}`; };

  if (caller.visibleEmails !== undefined) {
    conds.push(`u.email = ANY(${pushBind(caller.visibleEmails)}::text[])`);
  }
  if (params.deptId) {
    if (!UUID_SCHEMA.safeParse(params.deptId).success) {
      throw new OrgRbacError("部门筛选编号无效", 400, "INVALID_UUID");
    }
    const p = pushBind(params.deptId);
    conds.push(`(d.dept_id::text = ${p} OR position('/' || ${p} || '/' in dp.ancestors) > 0)`);
  }
  if (params.status === "active") {
    conds.push("NOT u.banned");
  } else if (params.status === "disabled") {
    conds.push("u.banned");
  } else if (params.status === "pending_review") {
    conds.push("d.review_status = 'pending_review'");
  }
  if (params.dingBound === "bound") {
    conds.push("d.ding_user_id IS NOT NULL AND d.ding_user_id <> ''");
  } else if (params.dingBound === "unbound") {
    conds.push("(d.ding_user_id IS NULL OR d.ding_user_id = '')");
  }
  if (params.keyword && params.keyword.trim()) {
    const kw = `%${params.keyword.trim().slice(0, 80)}%`;
    const p = pushBind(kw);
    conds.push(`(u.email ILIKE ${p} OR u.name ILIKE ${p} OR COALESCE(d.flower_name,'') ILIKE ${p} OR COALESCE(d.real_name,'') ILIKE ${p} OR COALESCE(d.job_title,'') ILIKE ${p} OR COALESCE(u.phone,'') ILIKE ${p})`);
  }

  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const scopeWhere = caller.visibleEmails !== undefined ? "WHERE u.email = ANY($1::text[])" : "";
  const scopeBinds = caller.visibleEmails !== undefined ? [caller.visibleEmails] : [];

  const [countRes, statsRes, rowsRes] = await Promise.all([
    pool.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM app_users u
       LEFT JOIN app_org_directory d ON d.email = u.email
       LEFT JOIN app_org_departments dp ON dp.id = d.dept_id
       ${where}`,
      binds,
    ),
    pool.query<{ active: number; disabled: number; pending: number; bound: number }>(
      `SELECT
         count(*) FILTER (WHERE NOT u.banned)::int AS active,
         count(*) FILTER (WHERE u.banned)::int AS disabled,
         count(*) FILTER (WHERE d.review_status = 'pending_review')::int AS pending,
         count(*) FILTER (WHERE d.ding_user_id IS NOT NULL AND d.ding_user_id <> '' AND NOT u.banned)::int AS bound
       FROM app_users u
       LEFT JOIN app_org_directory d ON d.email = u.email
       ${scopeWhere}`,
      scopeBinds,
    ),
    pool.query(
      `SELECT
         u.email, u.name, u.role AS account_role, u.banned, COALESCE(u.phone, '') AS phone,
         COALESCE(u.note, '') AS note, u.management_version, u.account_expires_at,
         GREATEST(0, COALESCE((SELECT sum(b.remaining) FROM app_credit_batches b WHERE b.email = u.email AND b.expires_at > now() AND b.remaining > 0), 0) - u.credits_used)::int AS available_credits,
         d.dept_id, COALESCE(dp.name, '') AS dept_name,
         d.manager_email, COALESCE(NULLIF(md.flower_name, ''), mu.name, '') AS manager_name,
         d.ding_manager_user_id, COALESCE(d.report_chain, '') AS report_chain,
         COALESCE(d.real_name, '') AS real_name, COALESCE(d.flower_name, '') AS flower_name,
         COALESCE(d.avatar_url, '') AS avatar_url, COALESCE(d.job_title, '') AS job_title,
         d.ding_user_id, d.dingtalk_id, COALESCE(d.sync_source, 'manual') AS sync_source,
         COALESCE(d.review_status, 'approved') AS review_status,
         COALESCE(d.whitelist_exempt, false) AS whitelist_exempt,
         d.last_synced_at
       FROM app_users u
       LEFT JOIN app_org_directory d ON d.email = u.email
       LEFT JOIN app_org_departments dp ON dp.id = d.dept_id
       LEFT JOIN app_users mu ON mu.email = d.manager_email
       LEFT JOIN app_org_directory md ON md.email = d.manager_email
       ${where}
       ORDER BY (d.review_status = 'pending_review') DESC, u.banned ASC, COALESCE(NULLIF(d.flower_name, ''), u.name) ASC
       LIMIT $${binds.length + 1} OFFSET $${binds.length + 2}`,
      [...binds, size, offset],
    ),
  ]);

  const emails = rowsRes.rows.map((r) => r.email);
  const roleMap = new Map<string, { ids: string[]; keys: string[]; names: string[]; scopes: DataScope[] }>();
  if (emails.length > 0) {
    const rRes = await pool.query<{ email: string; id: string; role_key: string; role_name: string; data_scope: DataScope }>(
      `SELECT ur.email, r.id, r.role_key, r.role_name, r.data_scope
       FROM app_rbac_user_roles ur
       JOIN app_rbac_roles r ON r.id = ur.role_id
       WHERE ur.email = ANY($1::text[]) AND r.status = 'active'
       ORDER BY r.sort_order ASC`,
      [emails],
    );
    for (const r of rRes.rows) {
      const entry = roleMap.get(r.email) || { ids: [], keys: [], names: [], scopes: [] };
      entry.ids.push(r.id);
      entry.keys.push(r.role_key);
      entry.names.push(r.role_name);
      entry.scopes.push(r.data_scope);
      roleMap.set(r.email, entry);
    }
  }

  const users: OrgDirectoryUser[] = rowsRes.rows.map((r) => {
    const rm = roleMap.get(r.email);
    const handle = r.email.endsWith(`@${USERNAME_DOMAIN}`) ? r.email.slice(0, -(`@${USERNAME_DOMAIN}`).length) : r.email;
    return {
      email: r.email,
      handle,
      name: r.name,
      realName: r.real_name || "",
      flowerName: r.flower_name || r.name,
      avatarUrl: r.avatar_url || "",
      jobTitle: r.job_title || "",
      phone: r.phone || "",
      note: r.note || "",
      accountRole: r.account_role === "admin" ? "admin" : "user",
      banned: Boolean(r.banned),
      reviewStatus: r.review_status === "pending_review" ? "pending_review" : "approved",
      whitelistExempt: Boolean(r.whitelist_exempt),
      syncSource: r.sync_source === "dingtalk" ? "dingtalk" : "manual",
      dingUserId: r.ding_user_id || null,
      dingtalkId: r.dingtalk_id || null,
      deptId: r.dept_id || null,
      deptName: r.dept_name || "未分组",
      managerEmail: r.manager_email || null,
      managerName: r.manager_name || "",
      dingManagerUserId: r.ding_manager_user_id || null,
      reportChain: r.report_chain || "",
      roleIds: rm?.ids || [],
      roleKeys: rm?.keys || [],
      roleNames: rm?.names || [],
      dataScope: r.account_role === "admin" ? "all" : highestDataScope(rm?.scopes || []),
      availableCredits: Number(r.available_credits || 0),
      managementVersion: Number(r.management_version || 0),
      accountExpiresAt: r.account_expires_at ? new Date(r.account_expires_at).toISOString() : null,
      lastSyncedAt: r.last_synced_at ? new Date(r.last_synced_at).toISOString() : null,
    };
  });

  const st = statsRes.rows[0] || { active: 0, disabled: 0, pending: 0, bound: 0 };
  return {
    users,
    total: countRes.rows[0]?.total || 0,
    page,
    size,
    stats: { activeCount: st.active, disabledCount: st.disabled, pendingReviewCount: st.pending, dingBoundCount: st.bound },
  };
}

function validateStrongPassword(password: string) {
  const bytes = Buffer.byteLength(password, "utf8");
  if (password.length < 12 || bytes > 72) {
    throw new OrgRbacError("密码长度须在 12 位以上且不超过 72 字节", 400, "WEAK_PASSWORD");
  }
}

export async function createOrgUser(
  caller: AdminAccessContext,
  input: {
    identifier: string;
    name: string;
    realName?: string;
    flowerName?: string;
    password: string;
    deptId?: string | null;
    managerEmail?: string | null;
    jobTitle?: string;
    phone?: string;
    roleIds: string[];
    initialCredits?: number;
    whitelistExempt?: boolean;
    reason?: string;
  },
): Promise<{ email: string }> {
  await ensureOrgRbacSchema();
  const actor = caller.actor;
  const email = loginIdentifierToEmail(input.identifier);
  if (!email) throw new OrgRbacError("账号标识无效", 400);
  if (!input.name?.trim()) throw new OrgRbacError("员工显示名称不能为空", 400);
  if (input.deptId && !UUID_SCHEMA.safeParse(input.deptId).success) {
    throw new OrgRbacError("所属部门编号无效", 400, "INVALID_UUID");
  }
  validateStrongPassword(input.password);
  const initialCredits = caller.isSuperAdmin
    ? Math.max(0, Math.min(1_000_000, Math.trunc(Number(input.initialCredits || 0))))
    : 0;
  if (!caller.isSuperAdmin && Number(input.initialCredits || 0) > 0) {
    throw new OrgRbacError("非超级管理员不可在建号时直接发放初始积分，请前往账务模块审批", 403, "CREDITS_GRANT_FORBIDDEN");
  }

  const pool = getPool();
  const runtime = initialCredits > 0 ? await getBillingRuntime() : null;
  const snapshot = runtime ? await runtime.config.current() : null;
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    const dup = await tx.query("SELECT 1 FROM app_users WHERE email=$1", [email]);
    if (dup.rowCount) throw new OrgRbacError("该账号已存在", 409);

    const validRoleIds = await assertAssignableRolesTx(tx, caller, input.roleIds);

    const mgrEmail = input.managerEmail ? loginIdentifierToEmail(input.managerEmail) : null;
    if (mgrEmail) {
      if (mgrEmail === email) throw new OrgRbacError("直属上级不能是本人", 400);
      const mgrExists = await tx.query("SELECT 1 FROM app_users WHERE email=$1", [mgrEmail]);
      if (!mgrExists.rowCount) throw new OrgRbacError("直属上级账号不存在", 404);
    }

    const pwHash = hashPassword(input.password);
    await tx.query(
      `INSERT INTO app_users(email, name, plan, credits_total, credits_used, renews_at, password_hash, role, banned, phone)
       VALUES($1, $2, 'starter', 0, 0, now() + interval '1 month', $3, 'user', false, NULLIF($4, ''))`,
      [email, input.name.trim(), pwHash, (input.phone || "").trim()],
    );
    await tx.query(
      `INSERT INTO app_org_directory(email, dept_id, manager_email, real_name, flower_name, job_title, sync_source, review_status, whitelist_exempt)
       VALUES($1, $2, $3, $4, $5, $6, 'manual', 'approved', $7)`,
      [
        email,
        input.deptId || null,
        mgrEmail,
        (input.realName || input.name).trim(),
        (input.flowerName || input.name).trim(),
        (input.jobTitle || "").trim(),
        Boolean(input.whitelistExempt),
      ],
    );

    for (const roleId of validRoleIds) {
      await tx.query("INSERT INTO app_rbac_user_roles(email, role_id, assigned_by) VALUES($1, $2, $3) ON CONFLICT DO NOTHING", [email, roleId, actor]);
    }

    if (initialCredits > 0 && runtime && snapshot) {
      const opId = randomUUID();
      const policy = snapshot.config.credits.admin;
      const expiresAt = expiryFrom(new Date(), policy).toISOString();
      await runtime.service.adjustTx(tx, {
        id: `org-create-${opId}`,
        email,
        amount: initialCredits,
        source: "admin",
        reason: input.reason || "新增员工初始配额",
        expiry: policy,
        expiresAt,
        ledgerId: `led-org-create-${opId}`,
        actor,
        fingerprint: createHash("sha256").update(`${email}:${initialCredits}:${opId}`).digest("hex"),
        debitOrder: snapshot.config.credits.debitOrder,
      });
    }

    await rebuildAllReportChainsTx(tx);
    await writeAuditTx(tx, {
      actor,
      targetType: "user",
      targetId: email,
      action: "user.create",
      reason: input.reason || "后台新增企业员工",
      after: { name: input.name, deptId: input.deptId, managerEmail: mgrEmail, roleIds: input.roleIds, initialCredits },
    });
    await tx.query("COMMIT");
    return { email };
  } catch (err) {
    await tx.query("ROLLBACK");
    throw err;
  } finally {
    tx.release();
  }
}

export async function updateOrgUser(
  caller: AdminAccessContext,
  targetEmailRaw: string,
  input: {
    name?: string;
    realName?: string;
    flowerName?: string;
    jobTitle?: string;
    phone?: string;
    deptId?: string | null;
    managerEmail?: string | null;
    clearManager?: boolean;
    roleIds?: string[];
    whitelistExempt?: boolean;
    reason?: string;
  },
): Promise<void> {
  await ensureOrgRbacSchema();
  const actor = caller.actor;
  const email = targetEmailRaw.trim().toLowerCase();
  if (input.deptId && !UUID_SCHEMA.safeParse(input.deptId).success) {
    throw new OrgRbacError("所属部门编号无效", 400, "INVALID_UUID");
  }
  const pool = getPool();
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    const uRes = await tx.query("SELECT email, name, phone, role, banned FROM app_users WHERE email=$1 FOR UPDATE", [email]);
    if (!uRes.rowCount) throw new OrgRbacError("员工不存在", 404);
    await assertCanMutateUserTx(tx, caller, email);
    const beforeUser = uRes.rows[0];
    const beforeDir = (await tx.query("SELECT * FROM app_org_directory WHERE email=$1 FOR UPDATE", [email])).rows[0] || null;

    let nextMgr: string | null = beforeDir?.manager_email || null;
    if (input.clearManager) {
      nextMgr = null;
    } else if (input.managerEmail !== undefined) {
      nextMgr = input.managerEmail ? loginIdentifierToEmail(input.managerEmail) : null;
    }
    if (nextMgr) {
      const mgrExists = await tx.query("SELECT 1 FROM app_users WHERE email=$1", [nextMgr]);
      if (!mgrExists.rowCount) throw new OrgRbacError("直属上级账号不存在", 404);
      const allDirs = await tx.query<{ email: string; manager_email: string | null }>("SELECT email, manager_email FROM app_org_directory");
      const mgrMap = new Map(allDirs.rows.map((r) => [r.email.toLowerCase(), r.manager_email ? r.manager_email.toLowerCase() : null]));
      if (wouldCreateReportCycle(email, nextMgr, mgrMap)) {
        throw new OrgRbacError("汇报关系存在环路或层级过深，请选择其他直属上级", 409, "REPORT_CYCLE");
      }
    }

    if (input.name !== undefined || input.phone !== undefined) {
      await tx.query(
        "UPDATE app_users SET name=COALESCE($2, name), phone=CASE WHEN $3::text IS NULL THEN phone ELSE NULLIF($3, '') END, management_version=management_version+1 WHERE email=$1",
        [email, input.name?.trim() || null, input.phone === undefined ? null : input.phone.trim()],
      );
    }

    await tx.query(
      `INSERT INTO app_org_directory(email, dept_id, manager_email, real_name, flower_name, job_title, whitelist_exempt, version)
       VALUES($1, $2, $3, $4, $5, $6, $7, 1)
       ON CONFLICT (email) DO UPDATE SET
         dept_id = CASE WHEN $8 THEN excluded.dept_id ELSE app_org_directory.dept_id END,
         manager_email = $3,
         real_name = COALESCE(NULLIF($4, ''), app_org_directory.real_name),
         flower_name = COALESCE(NULLIF($5, ''), app_org_directory.flower_name),
         job_title = CASE WHEN $9 THEN $6 ELSE app_org_directory.job_title END,
         whitelist_exempt = CASE WHEN $10 THEN $7 ELSE app_org_directory.whitelist_exempt END,
         version = app_org_directory.version + 1,
         updated_at = now()`,
      [
        email,
        input.deptId ?? beforeDir?.dept_id ?? null,
        nextMgr,
        (input.realName ?? beforeDir?.real_name ?? beforeUser.name ?? "").trim(),
        (input.flowerName ?? beforeDir?.flower_name ?? beforeUser.name ?? "").trim(),
        (input.jobTitle ?? beforeDir?.job_title ?? "").trim(),
        input.whitelistExempt ?? beforeDir?.whitelist_exempt ?? false,
        input.deptId !== undefined,
        input.jobTitle !== undefined,
        input.whitelistExempt !== undefined,
      ],
    );

    if (input.roleIds !== undefined) {
      const prevRoles = (await tx.query<{ role_id: string }>("SELECT role_id FROM app_rbac_user_roles WHERE email=$1", [email])).rows.map((r) => r.role_id).sort();
      const validRoles = (await assertAssignableRolesTx(tx, caller, input.roleIds)).sort();
      const changed = prevRoles.length !== validRoles.length || prevRoles.some((v, i) => v !== validRoles[i]);
      if (changed) {
        await tx.query("DELETE FROM app_rbac_user_roles WHERE email=$1", [email]);
        for (const roleId of validRoles) {
          await tx.query("INSERT INTO app_rbac_user_roles(email, role_id, assigned_by) VALUES($1, $2, $3)", [email, roleId, actor]);
        }
        // Stamp auth_revoked_before when roles change so revoked privileges take effect immediately.
        await tx.query("UPDATE app_users SET auth_revoked_before=now(), management_version=management_version+1 WHERE email=$1", [email]);
      }
    }

    if (input.clearManager || input.managerEmail !== undefined) {
      await rebuildAllReportChainsTx(tx);
    }

    await writeAuditTx(tx, {
      actor,
      targetType: "user",
      targetId: email,
      action: "user.update",
      reason: input.reason || "更新员工组织与角色配置",
      before: { user: beforeUser, dir: beforeDir },
      after: input,
    });
    await tx.query("COMMIT");
  } catch (err) {
    await tx.query("ROLLBACK");
    throw err;
  } finally {
    tx.release();
  }
}

/**
 * Approve & enable a DingTalk pending-review employee (follows EMPLOYEE_ACCESS_GUARD):
 * requires at least 1 valid role and explicit >=12-char password when current password is unusable ('!').
 */
export async function approveAndEnableUser(
  caller: AdminAccessContext,
  targetEmailRaw: string,
  input: { roleIds: string[]; password?: string; initialCredits?: number; deptId?: string | null; reason?: string },
): Promise<void> {
  await ensureOrgRbacSchema();
  const actor = caller.actor;
  const email = targetEmailRaw.trim().toLowerCase();
  if (!input.roleIds || input.roleIds.length === 0) {
    throw new OrgRbacError("审核启用前必须至少分配一个有效角色", 400, "ROLE_REQUIRED");
  }
  if (input.deptId && !UUID_SCHEMA.safeParse(input.deptId).success) {
    throw new OrgRbacError("所属部门编号无效", 400, "INVALID_UUID");
  }

  const initialCredits = caller.isSuperAdmin
    ? Math.max(0, Math.min(1_000_000, Math.trunc(Number(input.initialCredits || 0))))
    : 0;
  if (!caller.isSuperAdmin && Number(input.initialCredits || 0) > 0) {
    throw new OrgRbacError("非超级管理员不可在审核启用时直接发放积分", 403, "CREDITS_GRANT_FORBIDDEN");
  }
  const runtime = initialCredits > 0 ? await getBillingRuntime() : null;
  const snapshot = runtime ? await runtime.config.current() : null;

  const pool = getPool();
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    const uRes = await tx.query<{ email: string; password_hash: string | null; banned: boolean }>(
      "SELECT email, password_hash, banned FROM app_users WHERE email=$1 FOR UPDATE",
      [email],
    );
    const u = uRes.rows[0];
    if (!u) throw new OrgRbacError("员工不存在", 404);
    await assertCanMutateUserTx(tx, caller, email);

    const needsPassword = !u.password_hash || u.password_hash === "!";
    if (needsPassword && !input.password) {
      throw new OrgRbacError("待审新人尚未设置登录密码，请先设置至少 12 位独立密码再启用", 400, "PASSWORD_REQUIRED");
    }
    if (input.password) {
      validateStrongPassword(input.password);
    }

    const validRoleIds = await assertAssignableRolesTx(tx, caller, input.roleIds);
    if (validRoleIds.length === 0) throw new OrgRbacError("所选角色无效或已停用", 400);

    await tx.query("DELETE FROM app_rbac_user_roles WHERE email=$1", [email]);
    for (const roleId of validRoleIds) {
      await tx.query("INSERT INTO app_rbac_user_roles(email, role_id, assigned_by) VALUES($1, $2, $3)", [email, roleId, actor]);
    }

    if (input.password) {
      await tx.query(
        "UPDATE app_users SET password_hash=$2, banned=false, auth_revoked_before=now(), management_version=management_version+1 WHERE email=$1",
        [email, hashPassword(input.password)],
      );
    } else {
      await tx.query("UPDATE app_users SET banned=false, management_version=management_version+1 WHERE email=$1", [email]);
    }

    await tx.query(
      `INSERT INTO app_org_directory(email, dept_id, review_status)
       VALUES($1, $2, 'approved')
       ON CONFLICT (email) DO UPDATE SET
         review_status='approved',
         dept_id = COALESCE($2, app_org_directory.dept_id),
         updated_at=now()`,
      [email, input.deptId || null],
    );

    if (initialCredits > 0 && runtime && snapshot) {
      const opId = randomUUID();
      const policy = snapshot.config.credits.admin;
      const expiresAt = expiryFrom(new Date(), policy).toISOString();
      await runtime.service.adjustTx(tx, {
        id: `org-approve-${opId}`,
        email,
        amount: initialCredits,
        source: "admin",
        reason: input.reason || "审核开通初始积分",
        expiry: policy,
        expiresAt,
        ledgerId: `led-org-approve-${opId}`,
        actor,
        fingerprint: createHash("sha256").update(`${email}:${initialCredits}:${opId}`).digest("hex"),
        debitOrder: snapshot.config.credits.debitOrder,
      });
    }

    await writeAuditTx(tx, {
      actor,
      targetType: "user",
      targetId: email,
      action: "user.approve",
      reason: input.reason || "审核通过并启用员工账号",
      after: { roleIds: validRoleIds, initialCredits, passwordSet: Boolean(input.password) },
    });
    await tx.query("COMMIT");
  } catch (err) {
    await tx.query("ROLLBACK");
    throw err;
  } finally {
    tx.release();
  }
}

export async function toggleOrgUserStatus(caller: AdminAccessContext, targetEmailRaw: string, banned: boolean, reason?: string): Promise<void> {
  await ensureOrgRbacSchema();
  const actor = caller.actor;
  const email = targetEmailRaw.trim().toLowerCase();
  if (email === actor.toLowerCase()) throw new OrgRbacError("不能停用当前登录账号自身", 403);
  const pool = getPool();
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    const u = (await tx.query<{ email: string; role: string; banned: boolean; password_hash: string | null }>(
      "SELECT email, role, banned, password_hash FROM app_users WHERE email=$1 FOR UPDATE",
      [email],
    )).rows[0];
    if (!u) throw new OrgRbacError("员工不存在", 404);
    await assertCanMutateUserTx(tx, caller, email);
    if (banned && u.role === "admin") {
      const n = (await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM app_users WHERE role='admin' AND NOT banned")).rows[0]?.n || 0;
      if (n <= 1) throw new OrgRbacError("不能停用最后一个有效管理员账号", 403);
    }
    if (!banned) {
      if (!u.password_hash || u.password_hash === "!") {
        throw new OrgRbacError("该待审账号尚未设置独立密码，请使用「审核启用」并设置密码", 400, "PASSWORD_REQUIRED");
      }
      const roleCnt = (await tx.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM app_rbac_user_roles ur JOIN app_rbac_roles r ON r.id=ur.role_id WHERE ur.email=$1 AND r.status='active'",
        [email],
      )).rows[0]?.n || 0;
      const dirRow = (await tx.query<{ review_status: string }>("SELECT review_status FROM app_org_directory WHERE email=$1", [email])).rows[0];
      if (dirRow?.review_status === "pending_review" && roleCnt === 0) {
        throw new OrgRbacError("待审账号尚未分配角色，请通过「审核启用」分配角色后再启用", 400, "ROLE_REQUIRED");
      }
    }

    await tx.query(
      `UPDATE app_users
       SET banned=$2,
           auth_revoked_before = CASE WHEN $2 THEN now() ELSE auth_revoked_before END,
           management_version = management_version + 1
       WHERE email=$1`,
      [email, banned],
    );
    if (!banned) {
      await tx.query("UPDATE app_org_directory SET review_status='approved', updated_at=now() WHERE email=$1 AND review_status='pending_review'", [email]);
    }
    await writeAuditTx(tx, {
      actor,
      targetType: "user",
      targetId: email,
      action: banned ? "user.disable" : "user.enable",
      reason: reason || (banned ? "停用账号并撤销旧登录态" : "启用账号"),
      before: { banned: u.banned },
      after: { banned },
    });
    await tx.query("COMMIT");
  } catch (err) {
    await tx.query("ROLLBACK");
    throw err;
  } finally {
    tx.release();
  }
}

export async function resetOrgUserPassword(caller: AdminAccessContext, targetEmailRaw: string, password: string, reason?: string): Promise<void> {
  await ensureOrgRbacSchema();
  const actor = caller.actor;
  validateStrongPassword(password);
  const email = targetEmailRaw.trim().toLowerCase();
  const pool = getPool();
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    const u = await tx.query("SELECT email FROM app_users WHERE email=$1 FOR UPDATE", [email]);
    if (!u.rowCount) throw new OrgRbacError("员工不存在", 404);
    await assertCanMutateUserTx(tx, caller, email);
    await tx.query(
      "UPDATE app_users SET password_hash=$2, auth_revoked_before=now(), management_version=management_version+1 WHERE email=$1",
      [email, hashPassword(password)],
    );
    await writeAuditTx(tx, {
      actor,
      targetType: "user",
      targetId: email,
      action: "user.reset-password",
      reason: reason || "管理员重置登录密码并撤销旧会话",
    });
    await tx.query("COMMIT");
  } catch (err) {
    await tx.query("ROLLBACK");
    throw err;
  } finally {
    tx.release();
  }
}

// -------------------- Roles --------------------

export async function listRoles(caller?: AdminAccessContext): Promise<RbacRole[]> {
  await ensureOrgRbacSchema();
  const pool = getPool();
  const scoped = Boolean(caller && !caller.isBossOrSuper);
  const { rows } = await pool.query(`
    SELECT r.*, COALESCE(c.cnt, 0)::int AS user_count
    FROM app_rbac_roles r
    LEFT JOIN (
      SELECT ur.role_id, count(DISTINCT ur.email)::int AS cnt
      FROM app_rbac_user_roles ur
      JOIN app_users u ON u.email = ur.email
      WHERE NOT u.banned
      GROUP BY ur.role_id
    ) c ON c.role_id = r.id
    ORDER BY r.sort_order ASC, r.role_key ASC
  `);
  return rows.map((r) => ({
    id: r.id,
    roleKey: r.role_key,
    roleName: r.role_name,
    dataScope: r.data_scope,
    adminMenus: Array.isArray(r.admin_menus) ? r.admin_menus : [],
    featureMode: r.feature_mode,
    featureAllowed: Array.isArray(r.feature_allowed) ? r.feature_allowed : [],
    isBuiltin: Boolean(r.is_builtin),
    sortOrder: Number(r.sort_order || 0),
    status: r.status,
    remark: r.remark || "",
    version: Number(r.version || 0),
    userCount: scoped ? 0 : Number(r.user_count || 0),
  }));
}

export async function createRole(caller: AdminAccessContext, rawInput: unknown): Promise<RbacRole> {
  const input = createRoleSchema.parse(rawInput);
  assertRoleTemplateWithinCeiling(caller, input);
  await ensureOrgRbacSchema();
  const actor = caller.actor;
  const pool = getPool();
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    const dup = await tx.query("SELECT 1 FROM app_rbac_roles WHERE role_key=$1", [input.roleKey]);
    if (dup.rowCount) throw new OrgRbacError("该角色标识已存在", 409);
    const id = input.id || randomUUID();
    const menus = [...new Set(input.adminMenus)];
    const features = input.featureMode === "default" ? [] : [...new Set(input.featureAllowed)].sort();
    const inserted = (await tx.query(
      `INSERT INTO app_rbac_roles(id, role_key, role_name, data_scope, admin_menus, feature_mode, feature_allowed, is_builtin, sort_order, remark)
       VALUES($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb, false, $8, $9) RETURNING *`,
      [id, input.roleKey, input.roleName, input.dataScope, JSON.stringify(menus), input.featureMode, JSON.stringify(features), input.sortOrder, input.remark],
    )).rows[0];
    await writeAuditTx(tx, { actor, targetType: "role", targetId: id, action: "role.create", reason: input.reason, after: inserted });
    await tx.query("COMMIT");
    return {
      id: inserted.id, roleKey: inserted.role_key, roleName: inserted.role_name, dataScope: inserted.data_scope,
      adminMenus: inserted.admin_menus, featureMode: inserted.feature_mode, featureAllowed: inserted.feature_allowed,
      isBuiltin: false, sortOrder: inserted.sort_order, status: inserted.status, remark: inserted.remark, version: inserted.version, userCount: 0,
    };
  } catch (err) {
    await tx.query("ROLLBACK");
    throw err;
  } finally {
    tx.release();
  }
}

export async function updateRole(caller: AdminAccessContext, roleId: string, rawInput: unknown): Promise<RbacRole> {
  const input = updateRoleSchema.parse(rawInput);
  await ensureOrgRbacSchema();
  const actor = caller.actor;
  const pool = getPool();
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    const before = (await tx.query("SELECT * FROM app_rbac_roles WHERE id=$1 FOR UPDATE", [roleId])).rows[0];
    if (!before) throw new OrgRbacError("角色不存在", 404);
    assertRoleTemplateWithinCeiling(caller, { ...input, roleKey: before.role_key });
    if (Number(before.version) !== input.expectedVersion) {
      throw new OrgRbacError("角色已被其他管理员修改，请刷新后重试", 409, "VERSION_CONFLICT");
    }
    if (before.role_key === "super_admin" && (input.status === "disabled" || input.dataScope !== "all" || input.featureMode !== "default")) {
      throw new OrgRbacError("超级管理员内置角色不可停用或缩减数据/功能范围", 403);
    }
    const menus = before.role_key === "super_admin" ? [...ALL_ADMIN_MENU_IDS] : [...new Set(input.adminMenus)];
    const featureMode = before.role_key === "super_admin" ? "default" : input.featureMode;
    const features = featureMode === "default" ? [] : [...new Set(input.featureAllowed)].sort();
    const updated = (await tx.query(
      `UPDATE app_rbac_roles
       SET role_name=$2, data_scope=$3, admin_menus=$4::jsonb, feature_mode=$5, feature_allowed=$6::jsonb,
           sort_order=COALESCE($7, sort_order), status=COALESCE($8, status), remark=$9,
           version=version+1, updated_at=now()
       WHERE id=$1 RETURNING *`,
      [roleId, input.roleName, input.dataScope, JSON.stringify(menus), featureMode, JSON.stringify(features), input.sortOrder ?? null, input.status ?? null, input.remark],
    )).rows[0];
    await writeAuditTx(tx, { actor, targetType: "role", targetId: roleId, action: "role.update", reason: input.reason, before, after: updated });
    await tx.query("COMMIT");
    return {
      id: updated.id, roleKey: updated.role_key, roleName: updated.role_name, dataScope: updated.data_scope,
      adminMenus: updated.admin_menus, featureMode: updated.feature_mode, featureAllowed: updated.feature_allowed,
      isBuiltin: Boolean(updated.is_builtin), sortOrder: updated.sort_order, status: updated.status, remark: updated.remark, version: updated.version, userCount: 0,
    };
  } catch (err) {
    await tx.query("ROLLBACK");
    throw err;
  } finally {
    tx.release();
  }
}

export async function deleteRole(caller: AdminAccessContext, roleId: string): Promise<void> {
  await ensureOrgRbacSchema();
  const actor = caller.actor;
  const pool = getPool();
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    const before = (await tx.query("SELECT * FROM app_rbac_roles WHERE id=$1 FOR UPDATE", [roleId])).rows[0];
    if (!before) throw new OrgRbacError("角色不存在", 404);
    if (before.is_builtin || BUILTIN_ROLE_KEYS.has(before.role_key)) {
      throw new OrgRbacError("系统内置角色不可删除", 403);
    }
    assertRoleTemplateWithinCeiling(caller, {
      roleKey: before.role_key,
      dataScope: before.data_scope,
      adminMenus: Array.isArray(before.admin_menus) ? before.admin_menus : [],
      featureMode: before.feature_mode,
      featureAllowed: Array.isArray(before.feature_allowed) ? before.feature_allowed : [],
    });
    const used = await tx.query("SELECT count(*)::int AS n FROM app_rbac_user_roles WHERE role_id=$1", [roleId]);
    if (used.rows[0].n > 0) {
      throw new OrgRbacError(`该角色仍绑定了 ${used.rows[0].n} 名成员，请先解绑后再删除`, 409);
    }
    await tx.query("DELETE FROM app_rbac_roles WHERE id=$1", [roleId]);
    await writeAuditTx(tx, { actor, targetType: "role", targetId: roleId, action: "role.delete", reason: `删除自定义角色 ${before.role_name}`, before });
    await tx.query("COMMIT");
  } catch (err) {
    await tx.query("ROLLBACK");
    throw err;
  } finally {
    tx.release();
  }
}

// -------------------- Subordinates & Visibility Policy (V47 parity) --------------------

export async function listManagedSubordinates(caller: AdminAccessContext): Promise<{
  subordinates: ManagedSubordinateRow[];
  ceiling: {
    allData: boolean;
    isSuperAdmin: boolean;
    isBossOrSuper: boolean;
    allowedMenus: typeof ADMIN_MENU_CATALOG;
    allowedFeatures: string[];
    visibleMemberCount: number;
  };
}> {
  await ensureOrgRbacSchema();
  const pool = getPool();

  const where = caller.isSuperAdmin
    ? "WHERE NOT u.banned"
    : caller.isBossOrSuper
      ? `WHERE NOT u.banned
           AND u.email <> $1
           AND u.role <> 'admin'
           AND NOT EXISTS (
             SELECT 1 FROM app_rbac_user_roles ur
             JOIN app_rbac_roles r ON r.id = ur.role_id
             WHERE ur.email = u.email AND r.status = 'active' AND r.role_key IN ('super_admin', 'boss')
           )`
      : "WHERE NOT u.banned AND u.email = ANY($1::text[])";
  const binds = caller.isSuperAdmin
    ? []
    : caller.isBossOrSuper
      ? [caller.actor.toLowerCase()]
      : [caller.managedEmails || []];

  const rowsRes = await pool.query<{
    email: string;
    name: string;
    flower_name: string | null;
    real_name: string | null;
    avatar_url: string | null;
    dept_name: string | null;
    job_title: string | null;
    manager_email: string | null;
    data_mode: VisibilityMode | null;
    admin_menu_mode: VisibilityMode | null;
    feature_mode: VisibilityMode | null;
    assigned_admin_menus: string[] | null;
    assigned_features: string[] | null;
    assigned_by: string | null;
    assigned_by_name: string | null;
    remark: string | null;
    extra_scope_count: number;
  }>(
    `SELECT u.email, u.name, d.flower_name, d.real_name, d.avatar_url,
            COALESCE(dp.name, '未分组') AS dept_name, COALESCE(d.job_title, '') AS job_title,
            d.manager_email,
            p.data_mode, p.admin_menu_mode, p.feature_mode, p.assigned_admin_menus, p.assigned_features,
            p.assigned_by, COALESCE(NULLIF(ad.flower_name,''), au.name, p.assigned_by) AS assigned_by_name,
            COALESCE(p.remark, '') AS remark,
            COALESCE((SELECT count(*)::int FROM app_rbac_data_scopes s WHERE s.email = u.email), 0) AS extra_scope_count
     FROM app_users u
     LEFT JOIN app_org_directory d ON d.email = u.email
     LEFT JOIN app_org_departments dp ON dp.id = d.dept_id
     LEFT JOIN app_rbac_visibility_policy p ON p.email = u.email
     LEFT JOIN app_users au ON au.email = p.assigned_by
     LEFT JOIN app_org_directory ad ON ad.email = p.assigned_by
     ${where}
     ORDER BY (p.data_mode = 'ASSIGNED_ONLY' OR p.admin_menu_mode = 'ASSIGNED_ONLY' OR p.feature_mode = 'ASSIGNED_ONLY') DESC,
              COALESCE(NULLIF(d.flower_name,''), u.name) ASC`,
    binds,
  );

  const emails = rowsRes.rows.map((r) => r.email);
  const roleNamesByEmail = new Map<string, string[]>();
  if (emails.length > 0) {
    const rRes = await pool.query<{ email: string; role_name: string }>(
      `SELECT ur.email, r.role_name
       FROM app_rbac_user_roles ur JOIN app_rbac_roles r ON r.id=ur.role_id
       WHERE ur.email = ANY($1::text[]) AND r.status='active' ORDER BY r.sort_order`,
      [emails],
    );
    for (const r of rRes.rows) {
      roleNamesByEmail.set(r.email, [...(roleNamesByEmail.get(r.email) || []), r.role_name]);
    }
  }

  const subordinates: ManagedSubordinateRow[] = rowsRes.rows
    .filter((r) => caller.isBossOrSuper || r.email.toLowerCase() !== caller.actor.toLowerCase())
    .map((r) => ({
      email: r.email,
      name: r.name,
      flowerName: r.flower_name || r.name,
      realName: r.real_name || "",
      avatarUrl: r.avatar_url || "",
      deptName: r.dept_name || "未分组",
      jobTitle: r.job_title || "",
      roleNames: roleNamesByEmail.get(r.email) || [],
      directReport: (r.manager_email || "").toLowerCase() === caller.actor.toLowerCase(),
      dataMode: r.data_mode || "INHERIT",
      adminMenuMode: r.admin_menu_mode || "INHERIT",
      featureMode: r.feature_mode || "INHERIT",
      assignedAdminMenuCount: Array.isArray(r.assigned_admin_menus) ? r.assigned_admin_menus.length : 0,
      assignedFeatureCount: Array.isArray(r.assigned_features) ? r.assigned_features.length : 0,
      extraScopeCount: Number(r.extra_scope_count || 0),
      assignedBy: r.assigned_by,
      assignedByName: r.assigned_by_name || "",
      remark: r.remark || "",
    }));

  return {
    subordinates,
    ceiling: {
      allData: caller.allData,
      isSuperAdmin: caller.isSuperAdmin,
      isBossOrSuper: caller.isBossOrSuper,
      allowedMenus: ADMIN_MENU_CATALOG.filter((m) => caller.isSuperAdmin || caller.allowedMenus.includes(m.id)),
      allowedFeatures: caller.allowedFeatures,
      visibleMemberCount: caller.visibleEmails ? caller.visibleEmails.length : subordinates.length,
    },
  };
}

export async function getSubordinateVisibilityConfig(caller: AdminAccessContext, targetEmailRaw: string): Promise<{
  policy: VisibilityPolicyRecord;
  scopes: DataScopeGrant[];
  assignableMenus: typeof ADMIN_MENU_CATALOG;
  assignableFeatures: string[];
}> {
  await ensureOrgRbacSchema();
  const target = targetEmailRaw.trim().toLowerCase();
  assertWithinCallerCeiling(caller, target, {});

  const pool = getPool();
  const [pRes, sRes] = await Promise.all([
    pool.query(
      `SELECT p.*, COALESCE(NULLIF(ad.flower_name,''), au.name, p.assigned_by) AS assigned_by_name
       FROM app_rbac_visibility_policy p
       LEFT JOIN app_users au ON au.email = p.assigned_by
       LEFT JOIN app_org_directory ad ON ad.email = p.assigned_by
       WHERE p.email = $1`,
      [target],
    ),
    listDataScopes(caller, target),
  ]);

  const row = pRes.rows[0];
  const policy: VisibilityPolicyRecord = row
    ? {
        email: target,
        dataMode: row.data_mode,
        adminMenuMode: row.admin_menu_mode,
        assignedAdminMenus: Array.isArray(row.assigned_admin_menus) ? row.assigned_admin_menus : [],
        featureMode: row.feature_mode,
        assignedFeatures: Array.isArray(row.assigned_features) ? row.assigned_features : [],
        assignedBy: row.assigned_by,
        assignedByName: row.assigned_by_name || "",
        remark: row.remark || "",
        version: Number(row.version || 0),
        updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
      }
    : {
        email: target,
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

  return {
    policy,
    scopes: sRes,
    assignableMenus: ADMIN_MENU_CATALOG.filter((m) => caller.isSuperAdmin || caller.allowedMenus.includes(m.id)),
    assignableFeatures: caller.allowedFeatures,
  };
}

export async function saveSubordinateVisibilityConfig(
  caller: AdminAccessContext,
  targetEmailRaw: string,
  rawInput: unknown,
): Promise<VisibilityPolicyRecord> {
  const input = saveVisibilityPolicySchema.parse(rawInput);
  await ensureOrgRbacSchema();
  const target = targetEmailRaw.trim().toLowerCase();

  assertWithinCallerCeiling(caller, target, {
    adminMenuMode: input.adminMenuMode,
    assignedAdminMenus: input.assignedAdminMenus,
    featureMode: input.featureMode,
    assignedFeatures: input.assignedFeatures,
  });

  // Also enforce caller ceiling on any scopes being replaced
  if (input.replaceScopes && input.scopes && !caller.allData) {
    const visibleSet = new Set(caller.visibleEmails || []);
    for (const s of input.scopes) {
      if (s.scopeType === "USER" && !visibleSet.has(s.targetId.toLowerCase())) {
        throw new OrgRbacError("不可越权授予超出您可见范围的成员数据权限", 403, "SCOPE_CEILING_EXCEEDED");
      }
      if (s.scopeType === "DEPT" && !caller.isBossOrSuper) {
        throw new OrgRbacError("非老板/超管不可直接授予整部门数据范围", 403, "DEPT_SCOPE_CEILING_EXCEEDED");
      }
    }
  }

  const pool = getPool();
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    const u = await tx.query("SELECT email FROM app_users WHERE email=$1 FOR UPDATE", [target]);
    if (!u.rowCount) throw new OrgRbacError("员工不存在", 404);
    await assertCanMutateUserTx(tx, caller, target);
    const before = (await tx.query("SELECT * FROM app_rbac_visibility_policy WHERE email=$1 FOR UPDATE", [target])).rows[0] || null;
    if (input.expectedVersion !== undefined && Number(before?.version || 0) !== input.expectedVersion) {
      throw new OrgRbacError("员工策略已被他人更新，请刷新后重试", 409, "VERSION_CONFLICT");
    }

    const menus = input.adminMenuMode === "ASSIGNED_ONLY" ? [...new Set(input.assignedAdminMenus)] : [];
    const features = input.featureMode === "ASSIGNED_ONLY" ? [...new Set(input.assignedFeatures)].sort() : [];

    const saved = (await tx.query(
      `INSERT INTO app_rbac_visibility_policy(email, data_mode, admin_menu_mode, assigned_admin_menus, feature_mode, assigned_features, assigned_by, remark, version)
       VALUES($1, $2, $3, $4::jsonb, $5, $6::jsonb, $7, $8, 1)
       ON CONFLICT (email) DO UPDATE SET
         data_mode = excluded.data_mode,
         admin_menu_mode = excluded.admin_menu_mode,
         assigned_admin_menus = excluded.assigned_admin_menus,
         feature_mode = excluded.feature_mode,
         assigned_features = excluded.assigned_features,
         assigned_by = excluded.assigned_by,
         remark = excluded.remark,
         version = app_rbac_visibility_policy.version + 1,
         updated_at = now()
       RETURNING *`,
      [target, input.dataMode, input.adminMenuMode, JSON.stringify(menus), input.featureMode, JSON.stringify(features), caller.actor, input.remark],
    )).rows[0];

    if (input.replaceScopes && input.scopes) {
      await tx.query("DELETE FROM app_rbac_data_scopes WHERE email=$1", [target]);
      for (const s of input.scopes) {
        const targetId = s.scopeType === "USER" ? s.targetId.toLowerCase() : s.targetId;
        await tx.query(
          `INSERT INTO app_rbac_data_scopes(id, email, scope_type, target_id, role_in_scope, effective_from, effective_to, granted_by)
           VALUES($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (email, scope_type, target_id) DO UPDATE SET
             role_in_scope = excluded.role_in_scope,
             effective_from = excluded.effective_from,
             effective_to = excluded.effective_to,
             granted_by = excluded.granted_by`,
          [randomUUID(), target, s.scopeType, targetId, s.roleInScope || "协作可见", s.effectiveFrom || null, s.effectiveTo || null, caller.actor],
        );
      }
    }

    await writeAuditTx(tx, {
      id: input.id,
      actor: caller.actor,
      targetType: "visibility_policy",
      targetId: target,
      action: "policy.save",
      reason: input.reason,
      before,
      after: saved,
    });
    await tx.query("COMMIT");

    return {
      email: target,
      dataMode: saved.data_mode,
      adminMenuMode: saved.admin_menu_mode,
      assignedAdminMenus: saved.assigned_admin_menus || [],
      featureMode: saved.feature_mode,
      assignedFeatures: saved.assigned_features || [],
      assignedBy: saved.assigned_by,
      assignedByName: caller.actor,
      remark: saved.remark || "",
      version: Number(saved.version),
      updatedAt: saved.updated_at ? new Date(saved.updated_at).toISOString() : null,
    };
  } catch (err) {
    await tx.query("ROLLBACK");
    throw err;
  } finally {
    tx.release();
  }
}

// -------------------- Extra Data Scopes --------------------

export async function listDataScopes(caller: AdminAccessContext, filterEmail?: string): Promise<DataScopeGrant[]> {
  await ensureOrgRbacSchema();
  const pool = getPool();
  const conds: string[] = [];
  const binds: unknown[] = [];
  if (!caller.isBossOrSuper) {
    binds.push(caller.managedEmails || []);
    conds.push(`s.email = ANY($${binds.length}::text[])`);
  }
  if (filterEmail) {
    binds.push(filterEmail.trim().toLowerCase());
    conds.push(`s.email = $${binds.length}`);
  }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const res = await pool.query(
    `SELECT s.id, s.email, COALESCE(NULLIF(od.flower_name, ''), u.name, s.email) AS user_name,
            COALESCE(dp.name, '未分组') AS dept_name, s.scope_type, s.target_id, s.role_in_scope,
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
     ${where}
     ORDER BY s.created_at DESC`,
    binds,
  );
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  return res.rows.map((row) => ({
    id: row.id,
    email: row.email,
    userName: row.user_name || row.email,
    deptName: row.dept_name || "未分组",
    scopeType: row.scope_type,
    targetId: row.target_id,
    targetLabel: row.scope_type === "DEPT" ? (row.target_dept_name || row.target_id) : (row.target_user_name || row.target_id),
    roleInScope: row.role_in_scope || "协作可见",
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to,
    expired: Boolean(row.effective_to && row.effective_to < today),
    grantedBy: row.granted_by,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

export async function createDataScope(caller: AdminAccessContext, rawInput: unknown): Promise<{ id: string }> {
  const input = createDataScopeSchema.parse(rawInput);
  await ensureOrgRbacSchema();
  const targetEmail = loginIdentifierToEmail(input.email);
  assertWithinCallerCeiling(caller, targetEmail, {});

  const targetId = input.scopeType === "USER" ? loginIdentifierToEmail(input.targetId) : input.targetId;
  if (!caller.allData) {
    if (input.scopeType === "DEPT" && !caller.isBossOrSuper) {
      throw new OrgRbacError("非老板/超管不可直接授予整部门数据范围", 403, "DEPT_SCOPE_CEILING_EXCEEDED");
    }
    if (input.scopeType === "USER" && !(caller.visibleEmails || []).includes(targetId)) {
      throw new OrgRbacError("目标成员不在您可见范围内，不可越权授权", 403, "SCOPE_CEILING_EXCEEDED");
    }
  }

  const pool = getPool();
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    await assertCanMutateUserTx(tx, caller, targetEmail);
    const id = randomUUID();
    const res = await tx.query<{ id: string }>(
      `INSERT INTO app_rbac_data_scopes(id, email, scope_type, target_id, role_in_scope, effective_from, effective_to, granted_by)
       VALUES($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (email, scope_type, target_id) DO UPDATE SET
         role_in_scope = excluded.role_in_scope,
         effective_from = excluded.effective_from,
         effective_to = excluded.effective_to,
         granted_by = excluded.granted_by
       RETURNING id`,
      [id, targetEmail, input.scopeType, targetId, input.roleInScope || "协作可见", input.effectiveFrom || null, input.effectiveTo || null, caller.actor],
    );
    await writeAuditTx(tx, {
      actor: caller.actor,
      targetType: "data_scope",
      targetId: res.rows[0].id,
      action: "scope.grant",
      reason: `授予 ${targetEmail} 协作数据范围 (${input.scopeType}:${targetId})`,
      after: { ...input, email: targetEmail, targetId },
    });
    await tx.query("COMMIT");
    return { id: res.rows[0].id };
  } catch (err) {
    await tx.query("ROLLBACK");
    throw err;
  } finally {
    tx.release();
  }
}

export async function deleteDataScope(caller: AdminAccessContext, scopeId: string): Promise<void> {
  await ensureOrgRbacSchema();
  const pool = getPool();
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    const existing = (await tx.query("SELECT * FROM app_rbac_data_scopes WHERE id=$1 FOR UPDATE", [scopeId])).rows[0];
    if (!existing) throw new OrgRbacError("授权记录不存在", 404);
    assertWithinCallerCeiling(caller, existing.email, {});
    await assertCanMutateUserTx(tx, caller, existing.email);
    await tx.query("DELETE FROM app_rbac_data_scopes WHERE id=$1", [scopeId]);
    await writeAuditTx(tx, {
      actor: caller.actor,
      targetType: "data_scope",
      targetId: scopeId,
      action: "scope.revoke",
      reason: `撤销 ${existing.email} 的协作数据范围`,
      before: existing,
    });
    await tx.query("COMMIT");
  } catch (err) {
    await tx.query("ROLLBACK");
    throw err;
  } finally {
    tx.release();
  }
}

// -------------------- Reporting Tree --------------------

export async function getReportingTree(caller: AdminAccessContext): Promise<{
  roots: ReportingTreeNode[];
  unassigned: ReportingTreeNode[];
  stats: { totalActive: number; linkedCount: number; dingSyncedCount: number; unassignedCount: number };
  lastSync: Awaited<ReturnType<typeof getLatestDingTalkSyncStatus>> | null;
}> {
  await ensureOrgRbacSchema();
  const pool = getPool();
  const where = caller.visibleEmails !== undefined ? "WHERE NOT u.banned AND u.email = ANY($1::text[])" : "WHERE NOT u.banned";
  const binds = caller.visibleEmails !== undefined ? [caller.visibleEmails] : [];

  const [usersRes, rolesRes, lastSync] = await Promise.all([
    pool.query<{
      email: string;
      name: string;
      flower_name: string | null;
      real_name: string | null;
      avatar_url: string | null;
      dept_id: string | null;
      dept_name: string | null;
      job_title: string | null;
      manager_email: string | null;
      sync_source: "manual" | "dingtalk" | null;
      ding_manager_user_id: string | null;
    }>(
      `SELECT u.email, u.name, d.flower_name, d.real_name, d.avatar_url, d.dept_id,
              COALESCE(dp.name, '未分组') AS dept_name, COALESCE(d.job_title, '') AS job_title,
              d.manager_email, d.sync_source, d.ding_manager_user_id
       FROM app_users u
       LEFT JOIN app_org_directory d ON d.email = u.email
       LEFT JOIN app_org_departments dp ON dp.id = d.dept_id
       ${where}
       ORDER BY COALESCE(NULLIF(d.flower_name,''), u.name) ASC`,
      binds,
    ),
    pool.query<{ email: string; role_name: string }>(
      `SELECT ur.email, r.role_name
       FROM app_rbac_user_roles ur JOIN app_rbac_roles r ON r.id=ur.role_id
       WHERE r.status='active' ORDER BY r.sort_order`,
    ),
    caller.isBossOrSuper ? getLatestDingTalkSyncStatus() : Promise.resolve(null),
  ]);

  const roleMap = new Map<string, string[]>();
  for (const r of rolesRes.rows) {
    roleMap.set(r.email, [...(roleMap.get(r.email) || []), r.role_name]);
  }

  const nodeMap = new Map<string, ReportingTreeNode>();
  for (const u of usersRes.rows) {
    const email = u.email.toLowerCase();
    nodeMap.set(email, {
      email,
      name: u.name,
      flowerName: u.flower_name || u.name,
      realName: u.real_name || "",
      avatarUrl: u.avatar_url || "",
      deptId: u.dept_id,
      deptName: u.dept_name || "未分组",
      jobTitle: u.job_title || "",
      roleNames: roleMap.get(u.email) || [],
      managerEmail: u.manager_email ? u.manager_email.toLowerCase() : null,
      syncSource: u.sync_source === "dingtalk" ? "dingtalk" : "manual",
      dingManagerLinked: Boolean(u.ding_manager_user_id),
      directCount: 0,
      teamSize: 1,
      children: [],
    });
  }

  const roots: ReportingTreeNode[] = [];
  const orphanCandidates: ReportingTreeNode[] = [];

  for (const node of nodeMap.values()) {
    if (node.managerEmail && nodeMap.has(node.managerEmail) && node.managerEmail !== node.email) {
      nodeMap.get(node.managerEmail)!.children.push(node);
    } else {
      orphanCandidates.push(node);
    }
  }

  const computeSizes = (node: ReportingTreeNode, visited = new Set<string>()): number => {
    if (visited.has(node.email)) return 0;
    visited.add(node.email);
    node.directCount = node.children.length;
    let total = 1;
    for (const c of node.children) total += computeSizes(c, visited);
    node.teamSize = total;
    return total;
  };
  for (const n of orphanCandidates) computeSizes(n);

  const unassigned: ReportingTreeNode[] = [];
  for (const n of orphanCandidates) {
    if (n.children.length > 0) roots.push(n);
    else unassigned.push(n);
  }
  roots.sort((a, b) => b.teamSize - a.teamSize);

  const linkedCount = usersRes.rows.length - unassigned.length;
  const dingSyncedCount = [...nodeMap.values()].filter((n) => n.dingManagerLinked).length;

  return {
    roots,
    unassigned,
    stats: {
      totalActive: usersRes.rows.length,
      linkedCount,
      dingSyncedCount,
      unassignedCount: unassigned.length,
    },
    lastSync,
  };
}

// -------------------- Audit Log --------------------

export async function listRbacAuditLogs(page = 1, size = 30) {
  await ensureOrgRbacSchema();
  const pool = getPool();
  const safePage = Number.isFinite(page) ? Math.max(1, Math.trunc(page)) : 1;
  const safeSize = Number.isFinite(size) ? Math.min(100, Math.max(10, Math.trunc(size))) : 30;
  const offset = (safePage - 1) * safeSize;
  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ total: number }>("SELECT count(*)::int AS total FROM app_rbac_audit_log"),
    pool.query(
      `SELECT id, actor, target_type, target_id, action, reason, before_state, after_state, created_at
       FROM app_rbac_audit_log
       ORDER BY created_at DESC, id DESC
       LIMIT $1 OFFSET $2`,
      [safeSize, offset],
    ),
  ]);
  return {
    rows: rowsRes.rows.map((r) => ({
      id: r.id,
      actor: r.actor,
      targetType: r.target_type,
      targetId: r.target_id,
      action: r.action,
      reason: r.reason || "",
      beforeState: r.before_state,
      afterState: r.after_state,
      createdAt: new Date(r.created_at).toISOString(),
    })),
    total: countRes.rows[0]?.total || 0,
    page: safePage,
    size: safeSize,
  };
}
