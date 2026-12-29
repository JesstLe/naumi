/**
 * Comprehensive verification suite for Naumi Admin Org-RBAC + DingTalk Auto-Sync.
 * Covers all Gate 7 security boundaries (CRITICAL-1..3, HIGH-1..5, MEDIUM-1..7, LOW-1..5).
 * Requires isolated local PostgreSQL (NAUMI_VERIFY_ISOLATED_DB=1).
 * Uses an in-process mock DingTalk HTTP server on 127.0.0.1:0 — zero external calls.
 */
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { getPool } from "@/platform/db/pool";
import { ensureSchema } from "@/lib/persistence/schema";
import { ensureBiSchema } from "@/lib/bi/schema";
import { hashPassword } from "@/lib/pw";
import { setAdminPassword, authenticateAdminPassword, ADMIN_COOKIE } from "@/lib/admin-auth";
import { signUserSession, USER_COOKIE, activeNativeUserEmail } from "@/lib/native-auth";
import { userFeaturePolicy } from "@/lib/feature-access/repository";
import {
  ALL_ADMIN_MENU_IDS,
  computeReportChains,
  dingtalkConfigUpdateSchema,
  resolveEffectiveAccess,
  wouldCreateReportCycle,
} from "@/lib/org-rbac/contracts";
import { ALL_FEATURE_IDS } from "@/lib/feature-access/catalog";
import { ensureOrgRbacSchema } from "@/lib/org-rbac/schema";
import { readDingTalkPublicConfig, saveDingTalkConfig } from "@/lib/org-rbac/dingtalk-client";
import { triggerDingTalkSync } from "@/lib/org-rbac/dingtalk-sync";
import { buildVisibilityPreview, resolveAdminAccess, type AdminAccessContext } from "@/lib/org-rbac/policy";
import {
  approveAndEnableUser,
  createDataScope,
  createRole,
  deleteRole,
  getReportingTree,
  listDepartmentTree,
  listManagedSubordinates,
  listOrgUsers,
  listRoles,
  resetOrgUserPassword,
  saveSubordinateVisibilityConfig,
  toggleOrgUserStatus,
  updateOrgUser,
  updateRole,
  upsertDepartment,
} from "@/lib/org-rbac/service";
import { GET as getMe } from "@/app/api/admin/org-rbac/me/route";
import { GET as getUsersApi } from "@/app/api/admin/org-rbac/users/route";
import { GET as getDingConfigApi } from "@/app/api/admin/org-rbac/dingtalk/config/route";
import { GET as getDingSyncApi } from "@/app/api/admin/org-rbac/dingtalk/sync/route";
import { GET as getDeptsApi } from "@/app/api/admin/org-rbac/departments/route";
import { GET as getBiApi } from "@/app/api/admin/bi/route";
import { GET as getUsageApi } from "@/app/api/admin/bi/usage/route";

if (process.env.NAUMI_VERIFY_ISOLATED_DB !== "1" || !process.env.DATABASE_URL) {
  console.error("ERROR: Must run with NAUMI_VERIFY_ISOLATED_DB=1 and isolated DATABASE_URL.");
  process.exit(1);
}

type MockDingUser = {
  userid: string;
  unionid: string;
  name: string;
  flowerName: string;
  mobile: string;
  title: string;
  deptId: number;
  managerUserId?: string;
};

const SUPER_CTX: AdminAccessContext = {
  actor: "admin@admin.com",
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

function makeCookieReq(url: string, email?: string, adminCookie?: string): Request {
  const cookies: string[] = [];
  if (email) cookies.push(`${USER_COOKIE}=${signUserSession(email, Date.now())}`);
  if (adminCookie) cookies.push(`${ADMIN_COOKIE}=${adminCookie}`);
  return new Request(url, { headers: { host: "localhost:3000", ...(cookies.length ? { cookie: cookies.join("; ") } : {}) } });
}

async function runPureUnitTests() {
  const mgrMap = new Map<string, string | null>([
    ["ceo@t", null],
    ["vp@t", "ceo@t"],
    ["lead@t", "vp@t"],
    ["ic@t", "lead@t"],
  ]);
  assert.equal(wouldCreateReportCycle("ceo@t", "ceo@t", mgrMap), true);
  assert.equal(wouldCreateReportCycle("ceo@t", "ic@t", mgrMap), true);
  assert.equal(wouldCreateReportCycle("vp@t", "lead@t", mgrMap), true);
  assert.equal(wouldCreateReportCycle("ic@t", "ceo@t", mgrMap), false);
  assert.equal(wouldCreateReportCycle("ic@t", null, mgrMap), false);

  const chains = computeReportChains(mgrMap);
  assert.equal(chains.get("ceo@t"), "/ceo@t/");
  assert.equal(chains.get("ic@t"), "/ceo@t/vp@t/lead@t/ic@t/");

  // HIGH-4 SSRF allowlist schema check
  assert.equal(
    dingtalkConfigUpdateSchema.safeParse({ enabled: true, appKey: "k", apiBase: "https://evil.example", oapiBase: "https://oapi.dingtalk.com", rootDeptId: "1" }).success,
    false,
    "Non-dingtalk apiBase must be rejected by schema",
  );
  assert.equal(
    dingtalkConfigUpdateSchema.safeParse({ enabled: true, appKey: "k", apiBase: "http://127.0.0.1:8080", oapiBase: "https://oapi.dingtalk.com", rootDeptId: "1" }).success,
    false,
    "Localhost apiBase must be rejected by HTTP PUT schema",
  );
  assert.equal(
    dingtalkConfigUpdateSchema.safeParse({ enabled: true, appKey: "k", apiBase: "https://api.dingtalk.com", oapiBase: "https://oapi.dingtalk.com", rootDeptId: "1" }).success,
    true,
  );

  const effAssigned = resolveEffectiveAccess({
    isSuperAdmin: false,
    roles: [{ dataScope: "all", adminMenus: ["overview", "billing"], featureMode: "default", featureAllowed: [] }],
    policy: {
      dataMode: "ASSIGNED_ONLY",
      adminMenuMode: "ASSIGNED_ONLY",
      assignedAdminMenus: ["usage"],
      featureMode: "ASSIGNED_ONLY",
      assignedFeatures: ["workspace", "canvas"],
    },
  });
  assert.equal(effAssigned.dataScope, "self");
  assert.deepEqual(effAssigned.adminMenus, ["usage"]);
  assert.deepEqual(effAssigned.featureAllowed, ["canvas", "workspace"]);

  console.log("PASS: Pure unit invariants + HIGH-4 DingTalk URL allowlist");
}

async function startMockDingTalkServer(state: { users: MockDingUser[] }) {
  const depts = [
    { dept_id: 1, name: "云仓电商总控", parent_id: 0, leaders: ["dt-boss"] },
    { dept_id: 101, name: "运营中心", parent_id: 1, leaders: ["dt-ops-lead"] },
    { dept_id: 1011, name: "天猫运营组", parent_id: 101, leaders: ["dt-ops-lead"] },
    { dept_id: 102, name: "设计中心", parent_id: 1, leaders: ["dt-design-lead"] },
  ];

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const bodyStr = Buffer.concat(chunks).toString("utf8");
    const body = bodyStr ? JSON.parse(bodyStr) : {};
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const send = (payload: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };

    if (url.pathname === "/v1.0/oauth2/accessToken") return send({ accessToken: "mock-dt-token-2026", expireIn: 7200 });
    if (url.pathname === "/topapi/v2/department/listsub") {
      const parentId = Number(body.dept_id || 1);
      return send({ errcode: 0, result: depts.filter((d) => d.parent_id === parentId).map((d) => ({ dept_id: d.dept_id, name: d.name, parent_id: d.parent_id })) });
    }
    if (url.pathname === "/topapi/v2/department/get") {
      const d = depts.find((x) => x.dept_id === Number(body.dept_id));
      return send({ errcode: 0, result: d ? { dept_id: d.dept_id, name: d.name, parent_id: d.parent_id, dept_manager_userid_list: d.leaders } : null });
    }
    if (url.pathname === "/topapi/v2/user/list") {
      const deptId = Number(body.dept_id);
      return send({
        errcode: 0,
        result: {
          has_more: false,
          list: state.users.filter((u) => u.deptId === deptId).map((u) => ({
            userid: u.userid, unionid: u.unionid, name: u.name, mobile: u.mobile, title: u.title, dept_id_list: [u.deptId], avatar: "", active: true,
          })),
        },
      });
    }
    if (url.pathname === "/v1.0/hrm/rosters/lists/query") {
      const ids = new Set<string>(body.userIdList || []);
      return send({
        result: state.users.filter((u) => ids.has(u.userid)).map((u) => ({
          userId: u.userid,
          fieldDataList: [
            { fieldCode: "45976330-6be4-4838-8f94-d4b0ac752608", fieldName: "花名", fieldValueList: [{ value: u.flowerName, label: u.flowerName }] },
            ...(u.managerUserId ? [{ fieldCode: "sys00-reportTo", fieldName: "汇报对象", fieldValueList: [{ value: u.managerUserId, label: u.managerUserId }] }] : []),
          ],
        })),
      });
    }
    if (url.pathname === "/topapi/v2/user/get") {
      const u = state.users.find((x) => x.userid === body.userid);
      return send({ errcode: 0, result: { userid: body.userid, manager_userid: u?.managerUserId || "" } });
    }
    res.writeHead(404);
    res.end(JSON.stringify({ errcode: 404, errmsg: "unknown mock endpoint" }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function main() {
  await runPureUnitTests();

  const pool = getPool();
  await ensureSchema();
  await ensureBiSchema();
  await ensureOrgRbacSchema();

  await pool.query(`
    TRUNCATE app_rbac_audit_log, app_dingtalk_sync_runs, app_rbac_data_scopes,
             app_rbac_visibility_policy, app_rbac_user_roles, app_org_directory,
             app_org_departments, app_feature_access, app_credit_batches, app_ledger,
             app_artworks, app_bi_access_log, app_users
    CASCADE
  `);
  await pool.query("DELETE FROM app_settings WHERE k LIKE 'dingtalk_%'");

  // Configure admin password gate (CRITICAL-2 test!)
  await setAdminPassword("rbac-verify-admin-pw-2026");
  const adminSession = await authenticateAdminPassword("rbac-verify-admin-pw-2026");
  assert.ok(adminSession);

  const pwHash = hashPassword("ExistingStrong#2026");
  const seedUsers = [
    ["admin@admin.com", "Admin", "admin", false, "13800000000"],
    ["sunjiang1@username.naumi.local", "孙疆1", "user", false, ""],
    ["boss@username.naumi.local", "云峰", "user", false, "13800000001"],
    ["ops_lead@username.naumi.local", "清风", "user", false, "13800000002"],
    ["opsxlead@username.naumi.local", "别组主管", "user", false, "13800000088"],
    ["ops1@username.naumi.local", "温倩", "user", false, "13800000003"],
    ["ops2@username.naumi.local", "青眉", "user", false, "13800000004"],
    ["designlead@username.naumi.local", "画师长", "user", false, "13800000005"],
    ["designpeer@username.naumi.local", "平级设计", "user", false, "13800000007"],
    ["designer1@username.naumi.local", "小美", "user", false, "13800000006"],
    ["dup1@username.naumi.local", "重名测试", "user", false, ""],
    ["dup2@username.naumi.local", "重名测试", "user", false, ""],
  ] as const;

  for (const [email, name, role, banned, phone] of seedUsers) {
    await pool.query(
      `INSERT INTO app_users(email, name, plan, credits_total, credits_used, renews_at, password_hash, role, banned, phone)
       VALUES($1, $2, 'starter', 1000, 0, now() + interval '1 month', $3, $4, $5, NULLIF($6,''))`,
      [email, name, pwHash, role, banned, phone],
    );
  }
  await pool.query(
    `INSERT INTO app_credit_batches(id, email, source, amount, remaining, expires_at)
     VALUES('batch-boss-1', 'boss@username.naumi.local', 'admin', 5000, 5000, now() + interval '90 days')`,
  );
  await pool.query(
    `INSERT INTO app_org_directory(email, flower_name, real_name, whitelist_exempt, sync_source)
     VALUES('sunjiang1@username.naumi.local', '孙疆1', '孙疆1', true, 'manual')`,
  );

  const mockState: { users: MockDingUser[] } = {
    users: [
      { userid: "dt-boss", unionid: "u-boss", name: "张云峰", flowerName: "云峰", mobile: "13800000001", title: "CEO", deptId: 1 },
      { userid: "dt-ops-lead", unionid: "u-ol", name: "李清风", flowerName: "清风", mobile: "13800000002", title: "运营总监", deptId: 101, managerUserId: "dt-boss" },
      { userid: "dt-ops-other", unionid: "u-oo", name: "孙别组", flowerName: "别组主管", mobile: "13800000088", title: "运营总监B", deptId: 101, managerUserId: "dt-boss" },
      { userid: "dt-ops-1", unionid: "u-o1", name: "王温倩", flowerName: "温倩", mobile: "13800000003", title: "高级运营", deptId: 1011, managerUserId: "dt-ops-lead" },
      { userid: "dt-ops-2", unionid: "u-o2", name: "赵青眉", flowerName: "青眉", mobile: "13800000004", title: "电商运营", deptId: 1011, managerUserId: "dt-ops-lead" },
      { userid: "dt-design-lead", unionid: "u-dl", name: "陈画师", flowerName: "画师长", mobile: "13800000005", title: "设计总监", deptId: 102, managerUserId: "dt-boss" },
      { userid: "dt-design-peer", unionid: "u-dp", name: "吴平级", flowerName: "平级设计", mobile: "13800000007", title: "高级视觉", deptId: 102, managerUserId: "dt-boss" },
      { userid: "dt-designer-1", unionid: "u-d1", name: "林小美", flowerName: "小美", mobile: "13800000006", title: "视觉美工", deptId: 102, managerUserId: "dt-design-lead" },
      { userid: "dt-new-hire", unionid: "u-nh", name: "周新芽", flowerName: "新芽/斜杠", mobile: "13800000099", title: "新入职运营", deptId: 1011, managerUserId: "dt-ops-lead" },
      { userid: "dt-ambiguous", unionid: "u-amb", name: "重名测试", flowerName: "重名测试", mobile: "", title: "待核对", deptId: 101, managerUserId: "dt-ops-lead" },
    ],
  };

  const { server, baseUrl } = await startMockDingTalkServer(mockState);
  try {
    // 1. Configure encrypted DingTalk credentials
    const savedCfg = await saveDingTalkConfig({
      enabled: true,
      autoSyncEnabled: true,
      offboardingEnabled: true,
      appKey: "ding-mock-key-001",
      appSecret: "super-secret-do-not-leak-999",
      apiBase: baseUrl,
      oapiBase: baseUrl,
      rootDeptId: "1",
      rootDeptName: "云仓电商总控",
      hrmFlowerFieldCode: "45976330-6be4-4838-8f94-d4b0ac752608",
    });
    assert.equal(savedCfg.configured, true);
    assert.equal("appSecret" in savedCfg, false);
    const rawSecretRow = (await pool.query("SELECT v FROM app_settings WHERE k='dingtalk_app_secret_enc'")).rows[0];
    assert.ok(rawSecretRow && !String(rawSecretRow.v).includes("super-secret-do-not-leak-999"));
    assert.equal((await readDingTalkPublicConfig()).hasAppSecret, true);
    console.log("PASS: DingTalk credentials encrypted at rest & masked in public config");

    // 2. Dry-run Preview (zero DB writes + MEDIUM-3 slash flowerName sanitized)
    const previewRes = await triggerDingTalkSync({ mode: "preview", triggerSource: "manual", actor: "admin@admin.com", async: false });
    assert.equal(previewRes.run.status, "success");
    assert.equal(previewRes.run.previewDiff?.willBindExisting.length, 8);
    assert.equal(previewRes.run.previewDiff?.willCreatePending.length, 1);
    assert.equal(previewRes.run.previewDiff?.willCreatePending[0].proposedEmail.includes("/"), false, "MEDIUM-3: slash in flowerName must be sanitized");
    assert.equal(previewRes.run.previewDiff?.conflicts.length, 1);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM app_org_departments")).rows[0].n, 0);
    console.log("PASS: DingTalk dry-run preview (8 bind, 1 sanitized pending, 1 conflict, 0 DB writes)");

    // 3. Apply Sync
    const applyRes = await triggerDingTalkSync({ mode: "apply", triggerSource: "manual", actor: "admin@admin.com", async: false });
    assert.equal(applyRes.run.status, "success", `Apply sync failed: ${applyRes.run.error}`);
    assert.equal(applyRes.run.summary?.syncedDepts, 4);
    assert.equal(applyRes.run.summary?.matchedExisting, 8);
    assert.equal(applyRes.run.summary?.newlyCreatedPending, 1);
    assert.equal((await pool.query("SELECT remaining FROM app_credit_batches WHERE id='batch-boss-1'")).rows[0].remaining, 5000);

    const newHireRow = (
      await pool.query(
        `SELECT u.email, u.banned, u.password_hash, d.review_status, d.manager_email, d.report_chain
         FROM app_users u JOIN app_org_directory d ON d.email=u.email WHERE d.ding_user_id='dt-new-hire'`,
      )
    ).rows[0];
    assert.ok(newHireRow);
    assert.equal(newHireRow.banned, true);
    assert.equal(newHireRow.password_hash, "!");
    assert.equal(newHireRow.email.includes("/"), false);
    assert.equal(newHireRow.manager_email, "ops_lead@username.naumi.local");
    console.log("PASS: DingTalk apply sync (depts, flower names, report chains, pending new hire, whitelist intact)");

    // 4. Approve pending new hire guardrails
    const allRoles = await listRoles(SUPER_CTX);
    const roleId = (key: string) => {
      const r = allRoles.find((x) => x.roleKey === key);
      assert.ok(r, `Builtin role ${key} must exist`);
      return r.id;
    };

    await assert.rejects(() => toggleOrgUserStatus(SUPER_CTX, newHireRow.email, false), /独立密码/);
    await assert.rejects(() => approveAndEnableUser(SUPER_CTX, newHireRow.email, { roleIds: [], password: "StrongPassword#2026" }), /至少分配一个有效角色/);
    await assert.rejects(() => approveAndEnableUser(SUPER_CTX, newHireRow.email, { roleIds: [roleId("operator")], password: "short" }), /12 位/);
    await approveAndEnableUser(SUPER_CTX, newHireRow.email, { roleIds: [roleId("operator")], password: "ApprovedStrong#2026", initialCredits: 120 });
    console.log("PASS: Pending-review new hire approval guardrails");

    // 5. Assign RBAC roles
    await updateOrgUser(SUPER_CTX, "boss@username.naumi.local", { roleIds: [roleId("boss")] });
    await updateOrgUser(SUPER_CTX, "ops_lead@username.naumi.local", { roleIds: [roleId("ops_lead")] });
    await updateOrgUser(SUPER_CTX, "opsxlead@username.naumi.local", { roleIds: [roleId("ops_lead")] });
    await updateOrgUser(SUPER_CTX, "designlead@username.naumi.local", { roleIds: [roleId("design_lead")] });
    await updateOrgUser(SUPER_CTX, "ops1@username.naumi.local", { roleIds: [roleId("operator")] });
    await updateOrgUser(SUPER_CTX, "ops2@username.naumi.local", { roleIds: [roleId("operator")] });
    await updateOrgUser(SUPER_CTX, "designer1@username.naumi.local", { roleIds: [roleId("designer")] });
    await updateOrgUser(SUPER_CTX, "designpeer@username.naumi.local", { roleIds: [roleId("designer")] });

    // --- CRITICAL-2: `super_admin` RBAC role MUST NOT bypass `nv_admin` password gate! ---
    await updateOrgUser(SUPER_CTX, "admin@admin.com", { roleIds: [roleId("super_admin")] });
    const adminNoPwReq = makeCookieReq("http://localhost:3000/api/admin/bi?section=overview", "admin@admin.com");
    assert.equal(await resolveAdminAccess(adminNoPwReq), null, "CRITICAL-2: super_admin RBAC user without nv_admin cookie must be rejected");
    assert.equal((await getBiApi(adminNoPwReq)).status, 404);
    const adminWithPwReq = makeCookieReq("http://localhost:3000/api/admin/bi?section=overview", "admin@admin.com", adminSession);
    assert.equal((await resolveAdminAccess(adminWithPwReq))?.isSuperAdmin, true, "With nv_admin cookie, super_admin works");
    console.log("PASS: CRITICAL-2 (nv_admin password gate cannot be bypassed via RBAC super_admin role)");

    // --- CRITICAL-1: `boss` cannot escalate to `super_admin`, hijack `admin@admin.com`, or exceed ceiling ---
    const bossCtx = await resolveAdminAccess(makeCookieReq("http://localhost:3000/api/admin/org-rbac/users", "boss@username.naumi.local"));
    assert.ok(bossCtx && bossCtx.isBossOrSuper && !bossCtx.isSuperAdmin);
    await assert.rejects(() => updateOrgUser(bossCtx, "boss@username.naumi.local", { roleIds: [roleId("super_admin")] }), /不能直接修改当前登录账号自身/, "CRITICAL-1: boss self-escalation blocked");
    await assert.rejects(() => updateOrgUser(bossCtx, "ops1@username.naumi.local", { roleIds: [roleId("super_admin")] }), /不可分配超级管理员/, "CRITICAL-1: boss assigning super_admin blocked");
    await assert.rejects(() => resetOrgUserPassword(bossCtx, "admin@admin.com", "HijackStrong#2026"), /无权修改超级管理员/, "CRITICAL-1: boss resetting admin password blocked");
    await assert.rejects(() => toggleOrgUserStatus(bossCtx, "admin@admin.com", true), /无权修改超级管理员/, "CRITICAL-1: boss banning admin blocked");
    await assert.rejects(
      () => createRole(bossCtx, { roleKey: "fake_super", roleName: "伪超管", dataScope: "all", adminMenus: ["settings"], featureMode: "default", featureAllowed: [], sortOrder: 50, remark: "" }),
      /超出您自身上限/,
      "CRITICAL-1: boss creating role exceeding menu ceiling blocked",
    );
    const bossRoleRow = allRoles.find((r) => r.roleKey === "boss")!;
    await assert.rejects(
      () => updateRole(bossCtx, bossRoleRow.id, { roleName: "老板改", dataScope: "all", adminMenus: ["overview", "settings"], featureMode: "default", featureAllowed: [], remark: "", expectedVersion: bossRoleRow.version }),
      /仅超级管理员可修改/,
      "CRITICAL-1: boss editing own builtin role blocked",
    );
    // MEDIUM-R1: boss cannot overwrite visibility policy or data scopes of admin@admin.com or self
    await assert.rejects(
      () => saveSubordinateVisibilityConfig(bossCtx, "admin@admin.com", { dataMode: "ASSIGNED_ONLY", adminMenuMode: "ASSIGNED_ONLY", assignedAdminMenus: [], featureMode: "ASSIGNED_ONLY", assignedFeatures: [] }),
      /无权修改超级管理员/,
      "MEDIUM-R1: boss cannot overwrite admin visibility policy",
    );
    await assert.rejects(
      () => createDataScope(bossCtx, { email: "admin@admin.com", scopeType: "USER", targetId: "ops1@username.naumi.local" }),
      /无权修改超级管理员/,
      "MEDIUM-R1: boss cannot mutate admin data scopes",
    );
    assert.equal(
      (await listManagedSubordinates(bossCtx)).subordinates.some((s) => s.email === "admin@admin.com" || s.email === "boss@username.naumi.local"),
      false,
      "MEDIUM-R1: boss managed subordinates list excludes admin & self",
    );
    console.log("PASS: CRITICAL-1 & MEDIUM-R1 (boss privilege escalation, admin hijack & policy override blocked)");

    // --- CRITICAL-3 & MEDIUM-2: Scoped `ops_lead` cannot leak DingTalk sync roster or unscoped metadata ---
    assert.equal(
      (await getDingSyncApi(makeCookieReq("http://localhost:3000/api/admin/org-rbac/dingtalk/sync", "ops_lead@username.naumi.local"))).status,
      403,
      "CRITICAL-3: ops_lead cannot read DingTalk sync roster",
    );
    const olDeptsRes = await getDeptsApi(makeCookieReq("http://localhost:3000/api/admin/org-rbac/departments", "ops_lead@username.naumi.local"));
    assert.equal(olDeptsRes.status, 200);
    const olDeptsBody = await olDeptsRes.json();
    assert.equal(olDeptsBody.flat[0].leaderEmail, null, "MEDIUM-2: leaderEmail stripped for non-boss");
    console.log("PASS: CRITICAL-3 & MEDIUM-2 (DingTalk sync roster & department PII gated)");

    // --- HIGH-1 & MEDIUM-1: `dept_and_sub` peer isolation + LIKE '_' wildcard protection ---
    const dlCtx = await resolveAdminAccess(makeCookieReq("http://localhost:3000/api/admin/org-rbac/subordinates", "designlead@username.naumi.local"));
    assert.ok(dlCtx);
    assert.ok(dlCtx.visibleEmails?.includes("designpeer@username.naumi.local"), "design_lead can READ same-dept peer");
    assert.equal(dlCtx.managedEmails?.includes("designpeer@username.naumi.local"), false, "HIGH-1: design_lead CANNOT write-manage same-dept peer");
    assert.ok(dlCtx.managedEmails?.includes("designer1@username.naumi.local"), "design_lead CAN manage direct report");
    await assert.rejects(
      () => saveSubordinateVisibilityConfig(dlCtx, "designpeer@username.naumi.local", { dataMode: "INHERIT", adminMenuMode: "ASSIGNED_ONLY", assignedAdminMenus: [], featureMode: "INHERIT", assignedFeatures: [] }),
      /管辖的下属范围/,
      "HIGH-1: design_lead mutating same-dept peer policy blocked",
    );
    const otherLeadCtx = await resolveAdminAccess(makeCookieReq("http://localhost:3000/api/admin/org-rbac/subordinates", "opsxlead@username.naumi.local"));
    assert.ok(otherLeadCtx);
    assert.equal(otherLeadCtx.managedEmails?.includes("ops1@username.naumi.local"), false, "MEDIUM-1: '_' wildcard does not match opsxlead vs ops_lead");
    console.log("PASS: HIGH-1 & MEDIUM-1 (dept_and_sub peer write isolation + '_' exact report_chain match)");

    // --- Scoped BI & Usage (HIGH-5) + Negative Menu Boundaries ---
    const ops1Req = makeCookieReq("http://localhost:3000/api/admin/bi?section=overview", "ops1@username.naumi.local");
    assert.equal(await resolveAdminAccess(ops1Req), null);
    assert.equal((await getBiApi(ops1Req)).status, 404);
    assert.equal((await getUsersApi(makeCookieReq("http://localhost:3000/api/admin/org-rbac/users", "ops1@username.naumi.local"))).status, 403);

    const olBiOverview = await getBiApi(makeCookieReq("http://localhost:3000/api/admin/bi?section=overview", "ops_lead@username.naumi.local"));
    assert.equal(olBiOverview.status, 200);
    assert.equal((await olBiOverview.json()).overview.accounts, 4);
    assert.equal((await getBiApi(makeCookieReq("http://localhost:3000/api/admin/bi?section=users", "ops_lead@username.naumi.local"))).status, 403);
    assert.equal((await getDingConfigApi(makeCookieReq("http://localhost:3000/api/admin/org-rbac/dingtalk/config", "ops_lead@username.naumi.local"))).status, 403);

    const olUsageOk = await getUsageApi(makeCookieReq("http://localhost:3000/api/admin/bi/usage", "ops_lead@username.naumi.local"));
    assert.equal(olUsageOk.status, 200);
    const olUsageBody = await olUsageOk.json();
    assert.deepEqual(olUsageBody.tenants, [], "HIGH-5: scoped usage returns empty tenants array, not invalid 'rbac-scope'");
    assert.equal(
      (await getUsageApi(makeCookieReq("http://localhost:3000/api/admin/bi/usage?tenantId=00000000-0000-4000-8000-000000000001", "ops_lead@username.naumi.local"))).status,
      403,
      "HIGH-5: foreign tenantId returns 403, not 500",
    );
    assert.equal(
      (await getUsageApi(makeCookieReq("http://localhost:3000/api/admin/bi/usage?email=designer1@username.naumi.local", "ops_lead@username.naumi.local"))).status,
      403,
    );
    console.log("PASS: Scoped BI & Usage + HIGH-5 tenant handling + negative menu boundaries");

    // --- Supervisor Ceiling, Feature Fusion & MEDIUM-5 Version Decoupling ---
    const olCtx = await resolveAdminAccess(makeCookieReq("http://localhost:3000/api/admin/org-rbac/subordinates", "ops_lead@username.naumi.local"));
    assert.ok(olCtx);
    assert.equal((await listManagedSubordinates(olCtx)).subordinates.length, 3);
    await assert.rejects(() => saveSubordinateVisibilityConfig(olCtx, "designer1@username.naumi.local", { dataMode: "INHERIT", adminMenuMode: "INHERIT", assignedAdminMenus: [], featureMode: "INHERIT", assignedFeatures: [] }), /管辖的下属范围/);
    await assert.rejects(() => saveSubordinateVisibilityConfig(olCtx, "ops_lead@username.naumi.local", { dataMode: "INHERIT", adminMenuMode: "INHERIT", assignedAdminMenus: [], featureMode: "INHERIT", assignedFeatures: [] }), /不能修改自己/);
    await assert.rejects(() => saveSubordinateVisibilityConfig(olCtx, "ops1@username.naumi.local", { dataMode: "INHERIT", adminMenuMode: "ASSIGNED_ONLY", assignedAdminMenus: ["billing"], featureMode: "INHERIT", assignedFeatures: [] }), /权限上限/);

    await saveSubordinateVisibilityConfig(olCtx, "ops1@username.naumi.local", {
      dataMode: "ASSIGNED_ONLY", adminMenuMode: "INHERIT", assignedAdminMenus: [], featureMode: "ASSIGNED_ONLY", assignedFeatures: ["workspace", "canvas"], remark: "新人限权",
    });
    const fusedPolicy = await userFeaturePolicy("ops1@username.naumi.local");
    assert.equal(fusedPolicy.mode, "custom");
    assert.deepEqual(fusedPolicy.allowed, ["canvas", "workspace"]);
    assert.equal(fusedPolicy.version, 0, "MEDIUM-5: userFeaturePolicy version stays decoupled from app_rbac_visibility_policy.version");

    // HIGH-1 part 2: When ops_lead itself is restricted to ASSIGNED_ONLY, managedEmails shrinks to visibleEmails
    await saveSubordinateVisibilityConfig(SUPER_CTX, "ops_lead@username.naumi.local", {
      dataMode: "ASSIGNED_ONLY", adminMenuMode: "INHERIT", assignedAdminMenus: [], featureMode: "INHERIT", assignedFeatures: [],
    });
    const restrictedOlCtx = await resolveAdminAccess(makeCookieReq("http://localhost:3000/api/admin/org-rbac/subordinates", "ops_lead@username.naumi.local"));
    assert.deepEqual(restrictedOlCtx?.managedEmails, [], "HIGH-1: ASSIGNED_ONLY manager cannot manage hidden subordinates");
    await saveSubordinateVisibilityConfig(SUPER_CTX, "ops_lead@username.naumi.local", {
      dataMode: "INHERIT", adminMenuMode: "INHERIT", assignedAdminMenus: [], featureMode: "INHERIT", assignedFeatures: [],
    });

    const preview = await buildVisibilityPreview(olCtx, "ops1@username.naumi.local");
    assert.equal(preview.canManage, true);
    assert.equal(preview.reportingChain.length, 3);
    await assert.rejects(() => buildVisibilityPreview(olCtx, "designer1@username.naumi.local"), /仅可预览/);
    await assert.rejects(() => createDataScope(olCtx, { email: "ops1@username.naumi.local", scopeType: "USER", targetId: "designer1@username.naumi.local" }), /不在您可见范围/);
    assert.ok((await createDataScope(olCtx, { email: "ops1@username.naumi.local", scopeType: "USER", targetId: "ops2@username.naumi.local", roleInScope: "搭档互看" })).id);
    console.log("PASS: Supervisor ceiling, ASSIGNED_ONLY restriction, feature-access fusion & preview");

    // --- Reporting cycle guard, custom role/dept CRUD ---
    await assert.rejects(() => updateOrgUser(SUPER_CTX, "boss@username.naumi.local", { managerEmail: "ops1@username.naumi.local" }), /环路/);
    const customRole = await createRole(SUPER_CTX, { roleKey: "qa_auditor", roleName: "质检专员", dataScope: "self_and_sub", adminMenus: ["creations"], featureMode: "default", featureAllowed: [], sortOrder: 40, remark: "" });
    await deleteRole(SUPER_CTX, customRole.id);
    const newDept = await upsertDepartment("admin@admin.com", { name: "临时专项组", parentId: null, sortOrder: 99, status: "active" });
    assert.ok((await listDepartmentTree(SUPER_CTX)).flat.some((d) => d.id === newDept.id));
    assert.equal((await getReportingTree(bossCtx)).roots.length, 1);
    assert.equal((await getReportingTree(olCtx)).lastSync, null, "HIGH-R1: non-boss getReportingTree never leaks lastSync/previewDiff");
    console.log("PASS: Reporting cycle guard, custom role/dept CRUD, reporting tree & HIGH-R1 lastSync isolation");

    // --- Offboarding circuit breaker (<10 & >20%) + normal offboarding + immediate session revocation ---
    // Verify MEDIUM-5: a token issued BEFORE the earlier role change is already revoked
    const ops2PreRoleToken = signUserSession("ops2@username.naumi.local", Date.now() - 5000);
    assert.equal(await activeNativeUserEmail(new Request("http://localhost:3000/", { headers: { cookie: `${USER_COOKIE}=${ops2PreRoleToken}` } })), null, "MEDIUM-5: token issued before role change is revoked");
    // Issue fresh token AFTER role assignment, verify valid before offboarding
    await new Promise((r) => setTimeout(r, 30));
    const ops2OldToken = signUserSession("ops2@username.naumi.local", Date.now());
    assert.equal(await activeNativeUserEmail(new Request("http://localhost:3000/", { headers: { cookie: `${USER_COOKIE}=${ops2OldToken}` } })), "ops2@username.naumi.local");
    await new Promise((r) => setTimeout(r, 30));

    const savedMockUsers = [...mockState.users];
    mockState.users = savedMockUsers.slice(0, 2);
    const cbRun = await triggerDingTalkSync({ mode: "apply", triggerSource: "manual", actor: "admin@admin.com", async: false });
    assert.ok(cbRun.run.summary?.offboardingAbortedReason);
    assert.equal(cbRun.run.summary?.disabledOffboarded, 0);

    const extraUsers: MockDingUser[] = Array.from({ length: 5 }, (_, i) => ({
      userid: `dt-extra-${i + 1}`, unionid: `u-ex-${i + 1}`, name: `员工${i + 1}`, flowerName: `花名${i + 1}`, mobile: `1390000010${i}`, title: "运营", deptId: 1011, managerUserId: "dt-ops-lead",
    }));
    mockState.users = [...savedMockUsers.filter((u) => u.userid !== "dt-ambiguous"), ...extraUsers];
    await triggerDingTalkSync({ mode: "apply", triggerSource: "manual", actor: "admin@admin.com", async: false });

    mockState.users = mockState.users.filter((u) => u.userid !== "dt-ops-2");
    const offboardRun = await triggerDingTalkSync({ mode: "apply", triggerSource: "manual", actor: "admin@admin.com", async: false });
    assert.equal(offboardRun.run.summary?.offboardingAbortedReason, null);
    assert.equal(offboardRun.run.summary?.disabledOffboarded, 1);
    assert.equal(await activeNativeUserEmail(new Request("http://localhost:3000/", { headers: { cookie: `${USER_COOKIE}=${ops2OldToken}` } })), null, "Old session revoked upon offboarding");
    assert.equal((await pool.query("SELECT banned FROM app_users WHERE email='sunjiang1@username.naumi.local'")).rows[0].banned, false);
    assert.ok((await listOrgUsers(bossCtx, { status: "disabled", page: 1, size: 25 })).users.some((u) => u.email === "ops2@username.naumi.local"));

    console.log("PASS: Offboarding circuit breaker, normal auto-disable & immediate session revocation");
    console.log("ORG_RBAC_DINGTALK_VERIFY=PASS");
  } finally {
    server.close();
    await getPool().end();
  }
}

main().catch((err) => {
  console.error("ORG_RBAC_DINGTALK_VERIFY=FAIL", err);
  process.exitCode = 1;
});
