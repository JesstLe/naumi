import { z } from "zod";
import { ALL_FEATURE_IDS } from "@/lib/feature-access/catalog";

export type AdminMenuDef = {
  id: string;
  group: string;
  label: string;
  href: string;
  description: string;
};

/** Canonical admin menu registry shared by sidebar navigation, page guards, and API interceptors. */
export const ADMIN_MENU_CATALOG: readonly AdminMenuDef[] = [
  { id: "overview", group: "数据与运营", label: "运营概览", href: "/admin/center", description: "核心运营指标与趋势概览（按数据范围隔离）" },
  { id: "usage", group: "数据与运营", label: "用户用量", href: "/admin/usage", description: "成员创作频次、消耗与活跃统计（按数据范围隔离）" },
  { id: "creations", group: "数据与运营", label: "创作记录", href: "/admin/creations", description: "作品、历史任务、对话与调用审计（按数据范围隔离）" },
  { id: "org-users", group: "组织与权限", label: "组织与人员", href: "/admin/org/users", description: "部门树、员工档案、钉钉同步与新人审核启用" },
  { id: "org-permissions", group: "组织与权限", label: "权限与可见范围", href: "/admin/org/permissions", description: "下属可见范围分配、协作授权、角色权限模板与日志" },
  { id: "org-reporting-tree", group: "组织与权限", label: "汇报关系树", href: "/admin/org/reporting-tree", description: "全员在职汇报关系树与直属上级维护" },
  { id: "users", group: "组织与权限", label: "账号与积分（旧版）", href: "/admin/center?section=users", description: "传统扁平用户列表与积分调整" },
  { id: "feature-access", group: "组织与权限", label: "单人功能开关（兼容）", href: "/admin/feature-access", description: "逐人功能权限兼容入口" },
  { id: "tenants", group: "租户与团队", label: "租户与团队", href: "/admin/tenants", description: "租户列表、既有团队与入口授权" },
  { id: "billing", group: "账务与成本", label: "套餐与账务", href: "/admin/billing", description: "账务规则、待核查、充值订单、价格表与采购对账" },
  { id: "model-management", group: "平台与系统", label: "模型与供应商", href: "/admin/model-management", description: "模型映射、供应商密钥、余额与健康巡检" },
  { id: "health", group: "平台与系统", label: "运行健康", href: "/admin/health", description: "站点运行健康与服务状态" },
  { id: "settings", group: "平台与系统", label: "系统与审计", href: "/admin?view=settings", description: "站点参数、接口配置、管理日志与访问记录" },
  { id: "deployments", group: "平台与系统", label: "部署管理", href: "/admin/deployments", description: "多站点发布与版本调度" },
] as const;

export const ALL_ADMIN_MENU_IDS: readonly string[] = ADMIN_MENU_CATALOG.map((m) => m.id);
export const ADMIN_MENU_SET = new Set<string>(ALL_ADMIN_MENU_IDS);

export const DATA_SCOPES = ["all", "dept_and_sub", "self_and_sub", "self"] as const;
export type DataScope = (typeof DATA_SCOPES)[number];

export const DATA_SCOPE_META: Record<DataScope, { label: string; shortLabel: string; description: string; rank: number }> = {
  all: { label: "全公司数据", shortLabel: "全公司", description: "可查看全站全部门与全部成员的数据", rank: 4 },
  dept_and_sub: { label: "本部门及子部门", shortLabel: "本部门及以下", description: "可查看本人所在部门及全部下级子部门与汇报下属的数据", rank: 3 },
  self_and_sub: { label: "仅本人及下属", shortLabel: "本人及下属", description: "可查看本人及汇报树下全部直属/间接下属的数据", rank: 2 },
  self: { label: "仅本人数据", shortLabel: "仅本人", description: "仅限本人自身记录，无后台跨人查看权限", rank: 1 },
};

export const VISIBILITY_MODES = ["INHERIT", "ASSIGNED_ONLY"] as const;
export type VisibilityMode = (typeof VISIBILITY_MODES)[number];

export type BuiltinRoleSeed = {
  roleKey: string;
  roleName: string;
  dataScope: DataScope;
  adminMenus: string[];
  featureMode: "default" | "custom";
  featureAllowed: string[];
  sortOrder: number;
  remark: string;
};

export const BUILTIN_ROLE_SEEDS: readonly BuiltinRoleSeed[] = [
  {
    roleKey: "super_admin",
    roleName: "超级管理员",
    dataScope: "all",
    adminMenus: [...ALL_ADMIN_MENU_IDS],
    featureMode: "default",
    featureAllowed: [],
    sortOrder: 1,
    remark: "拥有全部后台模块、系统配置、组织权限与全站数据范围",
  },
  {
    roleKey: "boss",
    roleName: "企业老板",
    dataScope: "all",
    adminMenus: ["overview", "usage", "creations", "org-users", "org-permissions", "org-reporting-tree", "users", "billing"],
    featureMode: "default",
    featureAllowed: [],
    sortOrder: 2,
    remark: "全局经营视角：可管理全员组织权限并查看全站用量与创作数据",
  },
  {
    roleKey: "ops_lead",
    roleName: "运营主管 / 总监",
    dataScope: "self_and_sub",
    adminMenus: ["overview", "usage", "creations", "org-permissions"],
    featureMode: "default",
    featureAllowed: [],
    sortOrder: 3,
    remark: "管理名下汇报树运营团队，查看下属创作与用量并分配下属可见范围",
  },
  {
    roleKey: "design_lead",
    roleName: "设计主管 / 总监",
    dataScope: "dept_and_sub",
    adminMenus: ["overview", "usage", "creations", "org-permissions"],
    featureMode: "default",
    featureAllowed: [],
    sortOrder: 4,
    remark: "管理设计部门及下属团队，查看下属创作记录与用量并分配下属可见范围",
  },
  {
    roleKey: "operator",
    roleName: "电商运营",
    dataScope: "self",
    adminMenus: [],
    featureMode: "default",
    featureAllowed: [],
    sortOrder: 5,
    remark: "一线电商运营人员，使用前台创作工作台",
  },
  {
    roleKey: "designer",
    roleName: "视觉美工",
    dataScope: "self",
    adminMenus: [],
    featureMode: "default",
    featureAllowed: [],
    sortOrder: 6,
    remark: "设计中心设计师/美工，使用前台创作工作台",
  },
];

export const BUILTIN_ROLE_KEYS = new Set(BUILTIN_ROLE_SEEDS.map((r) => r.roleKey));

export type OrgDepartment = {
  id: string;
  parentId: string | null;
  ancestors: string;
  name: string;
  leaderEmail: string | null;
  leaderName: string | null;
  dingDeptId: string | null;
  sortOrder: number;
  status: "active" | "disabled";
  memberCount: number;
  subtreeMemberCount: number;
  children?: OrgDepartment[];
};

export type OrgDirectoryUser = {
  email: string;
  handle: string;
  name: string;
  realName: string;
  flowerName: string;
  avatarUrl: string;
  jobTitle: string;
  phone: string;
  note: string;
  accountRole: "user" | "admin";
  banned: boolean;
  reviewStatus: "approved" | "pending_review";
  whitelistExempt: boolean;
  syncSource: "manual" | "dingtalk";
  dingUserId: string | null;
  dingtalkId: string | null;
  deptId: string | null;
  deptName: string;
  managerEmail: string | null;
  managerName: string;
  dingManagerUserId: string | null;
  reportChain: string;
  roleIds: string[];
  roleKeys: string[];
  roleNames: string[];
  dataScope: DataScope;
  availableCredits: number;
  managementVersion: number;
  accountExpiresAt: string | null;
  lastSyncedAt: string | null;
};

export type RbacRole = {
  id: string;
  roleKey: string;
  roleName: string;
  dataScope: DataScope;
  adminMenus: string[];
  featureMode: "default" | "custom";
  featureAllowed: string[];
  isBuiltin: boolean;
  sortOrder: number;
  status: "active" | "disabled";
  remark: string;
  version: number;
  userCount: number;
};

export type VisibilityPolicyRecord = {
  email: string;
  dataMode: VisibilityMode;
  adminMenuMode: VisibilityMode;
  assignedAdminMenus: string[];
  featureMode: VisibilityMode;
  assignedFeatures: string[];
  assignedBy: string | null;
  assignedByName: string;
  remark: string;
  version: number;
  updatedAt: string | null;
};

export type DataScopeGrant = {
  id: string;
  email: string;
  userName: string;
  deptName: string;
  scopeType: "DEPT" | "USER";
  targetId: string;
  targetLabel: string;
  roleInScope: string;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  expired: boolean;
  grantedBy: string;
  createdAt: string;
};

export type ManagedSubordinateRow = {
  email: string;
  name: string;
  flowerName: string;
  realName: string;
  avatarUrl: string;
  deptName: string;
  jobTitle: string;
  roleNames: string[];
  directReport: boolean;
  dataMode: VisibilityMode;
  adminMenuMode: VisibilityMode;
  featureMode: VisibilityMode;
  assignedAdminMenuCount: number;
  assignedFeatureCount: number;
  extraScopeCount: number;
  assignedBy: string | null;
  assignedByName: string;
  remark: string;
};

export type VisibilityPreview = {
  asOf: string;
  canManage: boolean;
  subject: {
    email: string;
    name: string;
    flowerName: string;
    realName: string;
    avatarUrl: string;
    deptName: string;
    jobTitle: string;
    banned: boolean;
    reviewStatus: "approved" | "pending_review";
    roleNames: string[];
    roleKeys: string[];
    effectiveDataScope: DataScope;
    dataScopeLabel: string;
  };
  policy: VisibilityPolicyRecord;
  reportingChain: { email: string; name: string; flowerName: string; jobTitle: string }[];
  subordinates: { email: string; name: string; flowerName: string; deptName: string; jobTitle: string; direct: boolean }[];
  effectiveAdminMenus: AdminMenuDef[];
  effectiveFeatures: { mode: "default" | "custom"; allowed: string[]; totalCount: number };
  extraScopes: DataScopeGrant[];
  visibleMemberCount: number;
  allData: boolean;
};

export type DingTalkConfigPublic = {
  configured: boolean;
  enabled: boolean;
  autoSyncEnabled: boolean;
  offboardingEnabled: boolean;
  appKey: string;
  hasAppSecret: boolean;
  apiBase: string;
  oapiBase: string;
  rootDeptId: string;
  rootDeptName: string;
  hrmFlowerFieldCode: string;
};

export type DingTalkSyncSummary = {
  rootDeptId: string;
  rootDeptName: string;
  syncedDepts: number;
  fetchedUsers: number;
  matchedExisting: number;
  newlyCreatedPending: number;
  conflictsCount: number;
  syncedFlowerNames: number;
  syncedManagers: number;
  rebuiltReportChains: number;
  disabledOffboarded: number;
  offboardingAbortedReason: string | null;
  costMs: number;
};

export type DingTalkPreviewDiff = {
  willBindExisting: { dingUserId: string; nickName: string; flowerName: string; deptName: string; matchedEmail: string; matchReason: string }[];
  willCreatePending: { dingUserId: string; nickName: string; flowerName: string; deptName: string; jobTitle: string; proposedEmail: string }[];
  conflicts: { dingUserId: string; nickName: string; flowerName: string; deptName: string; reason: string; candidates: string[] }[];
  willDisableOffboarded: { email: string; name: string; dingUserId: string; deptName: string }[];
  offboardingAbortedReason: string | null;
  whitelistProtectedCount: number;
  departmentsCount: number;
};

export type DingTalkSyncRun = {
  id: string;
  mode: "preview" | "apply";
  triggerSource: "manual" | "scheduled";
  actor: string;
  status: "running" | "success" | "failed";
  stage: string;
  stageLabel: string;
  percent: number;
  summary: DingTalkSyncSummary | null;
  previewDiff: DingTalkPreviewDiff | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
};

export type ReportingTreeNode = {
  email: string;
  name: string;
  flowerName: string;
  realName: string;
  avatarUrl: string;
  deptId: string | null;
  deptName: string;
  jobTitle: string;
  roleNames: string[];
  managerEmail: string | null;
  syncSource: "manual" | "dingtalk";
  dingManagerLinked: boolean;
  directCount: number;
  teamSize: number;
  children: ReportingTreeNode[];
};

// -------------------- Pure Domain Helpers (zero I/O) --------------------

/** Detect whether setting `email -> newManagerEmail` would create a cycle in the reporting tree. */
export function wouldCreateReportCycle(
  email: string,
  newManagerEmail: string | null,
  managerByEmail: ReadonlyMap<string, string | null>,
  maxDepth = 16,
): boolean {
  const target = email.trim().toLowerCase();
  const nextMgr = newManagerEmail?.trim().toLowerCase() || null;
  if (!nextMgr) return false;
  if (nextMgr === target) return true;
  const visited = new Set<string>([target]);
  let cursor: string | null = nextMgr;
  let steps = 0;
  while (cursor && steps < maxDepth) {
    if (visited.has(cursor)) return true;
    visited.add(cursor);
    cursor = managerByEmail.get(cursor) ?? null;
    steps++;
  }
  return steps >= maxDepth;
}

/** Compute materialized report paths `/root/.../manager/self/` for every user with cycle protection. */
export function computeReportChains(
  managerByEmail: ReadonlyMap<string, string | null>,
  maxDepth = 16,
): Map<string, string> {
  const chains = new Map<string, string>();
  for (const email of managerByEmail.keys()) {
    const chain: string[] = [];
    const visited = new Set<string>();
    let cur: string | null = email;
    let guard = 0;
    while (cur && !visited.has(cur) && guard < maxDepth) {
      visited.add(cur);
      chain.unshift(cur);
      cur = managerByEmail.get(cur) ?? null;
      guard++;
    }
    chains.set(email, `/${chain.join("/")}/`);
  }
  return chains;
}

/** Highest data scope across multiple bound roles (union semantics, never shrinks). */
export function highestDataScope(scopes: readonly DataScope[]): DataScope {
  let best: DataScope = "self";
  for (const s of scopes) {
    if (DATA_SCOPE_META[s] && DATA_SCOPE_META[s].rank > DATA_SCOPE_META[best].rank) {
      best = s;
    }
  }
  return best;
}

/** Pure policy calculation: compute effective admin menus and frontend features for a user. */
export function resolveEffectiveAccess(input: {
  isSuperAdmin: boolean;
  roles: readonly { dataScope: DataScope; adminMenus: readonly string[]; featureMode: "default" | "custom"; featureAllowed: readonly string[] }[];
  policy?: {
    dataMode: VisibilityMode;
    adminMenuMode: VisibilityMode;
    assignedAdminMenus: readonly string[];
    featureMode: VisibilityMode;
    assignedFeatures: readonly string[];
  } | null;
  legacyFeaturePolicy?: { mode: "default" | "custom"; allowed: readonly string[] } | null;
}): {
  dataScope: DataScope;
  dataMode: VisibilityMode;
  adminMenus: string[];
  featureMode: "default" | "custom";
  featureAllowed: string[];
} {
  if (input.isSuperAdmin) {
    return {
      dataScope: "all",
      dataMode: "INHERIT",
      adminMenus: [...ALL_ADMIN_MENU_IDS],
      featureMode: "default",
      featureAllowed: [...ALL_FEATURE_IDS],
    };
  }

  const dataMode: VisibilityMode = input.policy?.dataMode ?? "INHERIT";
  const dataScope: DataScope = dataMode === "ASSIGNED_ONLY"
    ? "self"
    : highestDataScope(input.roles.map((r) => r.dataScope));

  // Admin menus
  let adminMenus: string[];
  if (input.policy?.adminMenuMode === "ASSIGNED_ONLY") {
    adminMenus = [...new Set(input.policy.assignedAdminMenus.filter((id) => ADMIN_MENU_SET.has(id)))];
  } else {
    const union = new Set<string>();
    for (const r of input.roles) {
      for (const m of r.adminMenus) {
        if (ADMIN_MENU_SET.has(m)) union.add(m);
      }
    }
    adminMenus = [...union];
  }

  // Frontend creative features
  const featureSet = new Set<string>(ALL_FEATURE_IDS);
  let featureMode: "default" | "custom" = "default";
  let featureAllowed: string[] = [...ALL_FEATURE_IDS];

  if (input.policy?.featureMode === "ASSIGNED_ONLY") {
    featureMode = "custom";
    featureAllowed = [...new Set(input.policy.assignedFeatures.filter((id) => featureSet.has(id)))].sort();
  } else if (input.legacyFeaturePolicy && input.legacyFeaturePolicy.mode === "custom") {
    featureMode = "custom";
    featureAllowed = [...new Set(input.legacyFeaturePolicy.allowed.filter((id) => featureSet.has(id)))].sort();
  } else if (input.roles.length > 0) {
    const anyDefault = input.roles.some((r) => r.featureMode === "default");
    if (anyDefault) {
      featureMode = "default";
      featureAllowed = [...ALL_FEATURE_IDS];
    } else {
      const union = new Set<string>();
      for (const r of input.roles) {
        for (const f of r.featureAllowed) {
          if (featureSet.has(f)) union.add(f);
        }
      }
      featureMode = "custom";
      featureAllowed = [...union].sort();
    }
  }

  return { dataScope, dataMode, adminMenus, featureMode, featureAllowed };
}

// -------------------- Validation Schemas --------------------

export const roleKeySchema = z.string().trim().regex(/^[a-z][a-z0-9_]{1,40}$/, "角色标识须为小写字母开头的字母数字下划线（2-41位）");

export const createRoleSchema = z.object({
  id: z.string().uuid().optional(),
  roleKey: roleKeySchema,
  roleName: z.string().trim().min(1, "角色名称不能为空").max(40),
  dataScope: z.enum(DATA_SCOPES),
  adminMenus: z.array(z.string()).max(ALL_ADMIN_MENU_IDS.length).refine((arr) => arr.every((m) => ADMIN_MENU_SET.has(m)), "包含无效后台菜单项"),
  featureMode: z.enum(["default", "custom"]).default("default"),
  featureAllowed: z.array(z.string()).max(ALL_FEATURE_IDS.length).default([]),
  sortOrder: z.number().int().min(0).max(9999).default(50),
  remark: z.string().trim().max(255).default(""),
  reason: z.string().trim().max(300).default("创建岗位角色"),
});

export const updateRoleSchema = z.object({
  id: z.string().uuid().optional(),
  roleName: z.string().trim().min(1).max(40),
  dataScope: z.enum(DATA_SCOPES),
  adminMenus: z.array(z.string()).max(ALL_ADMIN_MENU_IDS.length).refine((arr) => arr.every((m) => ADMIN_MENU_SET.has(m)), "包含无效后台菜单项"),
  featureMode: z.enum(["default", "custom"]).default("default"),
  featureAllowed: z.array(z.string()).max(ALL_FEATURE_IDS.length).default([]),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  status: z.enum(["active", "disabled"]).optional(),
  remark: z.string().trim().max(255).default(""),
  expectedVersion: z.number().int().nonnegative(),
  reason: z.string().trim().max(300).default("更新岗位角色与权限"),
});

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isAllowedDingTalkOrigin(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.username || u.password || u.search || u.hash) return false;
    if (u.pathname && u.pathname !== "/") return false;
    if (u.protocol === "https:" && /^[a-z0-9-]+\.dingtalk\.com$/i.test(u.hostname)) return true;
    return false;
  } catch {
    return false;
  }
}

const dataScopeEntrySchema = z.object({
  scopeType: z.enum(["DEPT", "USER"]),
  targetId: z.string().trim().min(1).max(254),
  roleInScope: z.string().trim().max(60).default("协作可见"),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  effectiveTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
}).refine(
  (v) => v.scopeType !== "DEPT" || uuidRegex.test(v.targetId),
  { message: "部门授权目标必须为有效部门编号" },
).refine(
  (v) => !v.effectiveFrom || !v.effectiveTo || v.effectiveTo >= v.effectiveFrom,
  { message: "失效日期不能早于生效日期" },
);

export const saveVisibilityPolicySchema = z.object({
  id: z.string().uuid().optional(),
  dataMode: z.enum(VISIBILITY_MODES),
  adminMenuMode: z.enum(VISIBILITY_MODES),
  assignedAdminMenus: z.array(z.string()).max(ALL_ADMIN_MENU_IDS.length).default([]),
  featureMode: z.enum(VISIBILITY_MODES),
  assignedFeatures: z.array(z.string()).max(ALL_FEATURE_IDS.length).default([]),
  remark: z.string().trim().max(255).default(""),
  expectedVersion: z.number().int().nonnegative().optional(),
  replaceScopes: z.boolean().default(false),
  scopes: z.array(dataScopeEntrySchema).max(200).optional(),
  reason: z.string().trim().max(300).default("配置员工可见范围策略"),
});

export const createDataScopeSchema = z.object({
  email: z.string().trim().min(1).max(254),
  scopeType: z.enum(["DEPT", "USER"]),
  targetId: z.string().trim().min(1).max(254),
  roleInScope: z.string().trim().max(60).default("协作可见"),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  effectiveTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
}).refine(
  (v) => v.scopeType !== "DEPT" || uuidRegex.test(v.targetId),
  { message: "部门授权目标必须为有效部门编号" },
).refine(
  (v) => !v.effectiveFrom || !v.effectiveTo || v.effectiveTo >= v.effectiveFrom,
  { message: "失效日期不能早于生效日期" },
);

export const upsertDepartmentSchema = z.object({
  id: z.string().uuid().optional(),
  parentId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1, "部门名称不能为空").max(64),
  leaderEmail: z.string().trim().max(254).nullable().optional(),
  sortOrder: z.number().int().min(0).max(9999).default(20),
  status: z.enum(["active", "disabled"]).default("active"),
});

export const dingtalkConfigUpdateSchema = z.object({
  enabled: z.boolean(),
  autoSyncEnabled: z.boolean().default(true),
  offboardingEnabled: z.boolean().default(true),
  appKey: z.string().trim().max(128),
  appSecret: z.string().trim().max(256).optional(),
  apiBase: z.string().trim().max(256).default("https://api.dingtalk.com").refine(isAllowedDingTalkOrigin, "钉钉 API 地址仅允许官方 HTTPS 域名 (*.dingtalk.com)"),
  oapiBase: z.string().trim().max(256).default("https://oapi.dingtalk.com").refine(isAllowedDingTalkOrigin, "钉钉 OAPI 地址仅允许官方 HTTPS 域名 (*.dingtalk.com)"),
  rootDeptId: z.string().trim().regex(/^\d+$/, "根部门 ID 必须为纯数字").default("1"),
  rootDeptName: z.string().trim().max(80).default(""),
  hrmFlowerFieldCode: z.string().trim().max(80).default("45976330-6be4-4838-8f94-d4b0ac752608"),
});
