import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { dbEnabled, getPool } from "@/platform/db/pool";
import { USERNAME_DOMAIN } from "@/lib/account-identity";
import {
  computeReportChains,
  type DingTalkPreviewDiff,
  type DingTalkSyncRun,
  type DingTalkSyncSummary,
} from "./contracts";
import {
  extractFlowerFromExtension,
  fetchDingDepartmentLeaders,
  fetchDingDepartmentSubtree,
  fetchDingDeptUsers,
  fetchDingHrmMeta,
  fetchDingUserManagers,
  getDingTalkAccessToken,
  hasValidDingTalkCreds,
  readDingTalkCreds,
  type DingDeptItem,
  type DingMemberRaw,
  type DingTalkCreds,
} from "./dingtalk-client";
import { ensureOrgRbacSchema, OrgRbacError } from "./schema";

const SYNC_LOCK_KEY = "naumi-dingtalk-org-sync-lock";
const AUTO_SYNC_INTERVAL_MS = 2 * 60 * 60 * 1000; // 2 hours (matches middle-platform cadence)
const MIN_OFFBOARDING_HEADCOUNT = 10;
const MAX_OFFBOARDING_DROP_RATIO = 0.2;

let localRunningRunId: string | null = null;

function mapRunRow(row: Record<string, any>): DingTalkSyncRun {
  return {
    id: row.id,
    mode: row.mode,
    triggerSource: row.trigger_source,
    actor: row.actor,
    status: row.status,
    stage: row.stage,
    stageLabel: row.stage_label,
    percent: Number(row.percent || 0),
    summary: row.summary || null,
    previewDiff: row.preview_diff || null,
    error: row.error || null,
    startedAt: row.started_at instanceof Date ? row.started_at.toISOString() : String(row.started_at),
    finishedAt: row.finished_at ? (row.finished_at instanceof Date ? row.finished_at.toISOString() : String(row.finished_at)) : null,
  };
}

async function updateRunProgress(runId: string, stage: string, stageLabel: string, percent: number) {
  await getPool().query(
    "UPDATE app_dingtalk_sync_runs SET stage=$2, stage_label=$3, percent=$4 WHERE id=$1",
    [runId, stage, stageLabel, Math.max(0, Math.min(99, Math.round(percent)))],
  );
}

export async function getLatestDingTalkSyncStatus(): Promise<{
  running: boolean;
  latestRun: DingTalkSyncRun | null;
  latestApplyRun: DingTalkSyncRun | null;
  latestPreviewRun: DingTalkSyncRun | null;
}> {
  if (!dbEnabled) return { running: false, latestRun: null, latestApplyRun: null, latestPreviewRun: null };
  await ensureOrgRbacSchema();
  const pool = getPool();
  // Reap stale runs crashed > 15 min ago so UI never gets stuck
  await pool.query(
    `UPDATE app_dingtalk_sync_runs
     SET status='failed', stage='FAILED', stage_label='同步进程中断，请重试', error='同步超时或进程重启', finished_at=now()
     WHERE status='running' AND started_at < now() - interval '15 minutes'`,
  );
  const [latest, latestApply, latestPreview] = await Promise.all([
    pool.query("SELECT * FROM app_dingtalk_sync_runs ORDER BY started_at DESC LIMIT 1"),
    pool.query("SELECT * FROM app_dingtalk_sync_runs WHERE mode='apply' ORDER BY started_at DESC LIMIT 1"),
    pool.query("SELECT * FROM app_dingtalk_sync_runs WHERE mode='preview' ORDER BY started_at DESC LIMIT 1"),
  ]);
  const latestRun = latest.rows[0] ? mapRunRow(latest.rows[0]) : null;
  return {
    running: latestRun?.status === "running",
    latestRun,
    latestApplyRun: latestApply.rows[0] ? mapRunRow(latestApply.rows[0]) : null,
    latestPreviewRun: latestPreview.rows[0] ? mapRunRow(latestPreview.rows[0]) : null,
  };
}

type ExistingAccountRow = {
  email: string;
  name: string;
  phone: string | null;
  role: string;
  banned: boolean;
  ding_user_id: string | null;
  ding_union_id: string | null;
  flower_name: string | null;
  real_name: string | null;
  dept_id: string | null;
  dept_name: string | null;
  whitelist_exempt: boolean | null;
};

type MatchPlan = {
  member: DingMemberRaw;
  deptName: string;
  matchedEmail: string | null;
  matchReason: string;
  conflictReason: string | null;
  conflictCandidates: string[];
  proposedEmail: string;
};

function normalizePhone(raw: string | null | undefined): string {
  return (raw || "").replace(/\D+/g, "").slice(-11);
}

function proposePendingEmail(member: DingMemberRaw, existingEmails: ReadonlySet<string>): string {
  // Sanitize flowerName so '/', '@', whitespace or control characters never corrupt report_chain or email parsing.
  const rawFlower = member.flowerName.trim();
  const safeFlower = rawFlower && !/[\s/@\\<>:;"'(),[\]]/.test(rawFlower) ? rawFlower : "";
  if (safeFlower) {
    const candidate = `${safeFlower}@${USERNAME_DOMAIN}`.toLowerCase();
    if (!existingEmails.has(candidate)) return candidate;
  }
  const cleanId = member.dingUserId.replace(/[^a-zA-Z0-9_-]/g, "").toLowerCase().slice(0, 24) || "emp";
  const baseCandidate = `dd_${cleanId}@${USERNAME_DOMAIN}`;
  if (!existingEmails.has(baseCandidate)) return baseCandidate;
  for (let i = 2; i < 1000; i++) {
    const suffixCandidate = `dd_${cleanId}_${i}@${USERNAME_DOMAIN}`;
    if (!existingEmails.has(suffixCandidate)) return suffixCandidate;
  }
  return `dd_${randomUUID().slice(0, 12)}@${USERNAME_DOMAIN}`;
}

/** Deterministic matching of DingTalk members against existing Naumi accounts (zero silent duplicates). */
export function planMemberMatching(
  members: readonly DingMemberRaw[],
  deptNameByDingId: ReadonlyMap<string, string>,
  existingRows: readonly ExistingAccountRow[],
): {
  plans: MatchPlan[];
  offboardedCandidates: ExistingAccountRow[];
  whitelistProtectedCount: number;
} {
  const byDingUid = new Map<string, ExistingAccountRow[]>();
  const byUnionId = new Map<string, ExistingAccountRow[]>();
  const byPhone = new Map<string, ExistingAccountRow[]>();
  const byHandle = new Map<string, ExistingAccountRow[]>();
  const byName = new Map<string, ExistingAccountRow[]>();
  const existingEmails = new Set<string>();

  let whitelistProtectedCount = 0;

  for (const row of existingRows) {
    const emailLower = row.email.toLowerCase();
    existingEmails.add(emailLower);
    if (row.whitelist_exempt || row.role === "admin") whitelistProtectedCount++;

    if (row.ding_user_id) {
      const k = row.ding_user_id.trim();
      byDingUid.set(k, [...(byDingUid.get(k) || []), row]);
    }
    if (row.ding_union_id) {
      const k = row.ding_union_id.trim();
      byUnionId.set(k, [...(byUnionId.get(k) || []), row]);
    }
    const ph = normalizePhone(row.phone);
    if (ph.length >= 7 && !row.banned) {
      byPhone.set(ph, [...(byPhone.get(ph) || []), row]);
    }
    if (emailLower.endsWith(`@${USERNAME_DOMAIN}`)) {
      const handle = emailLower.slice(0, -(`@${USERNAME_DOMAIN}`).length);
      if (handle) byHandle.set(handle, [...(byHandle.get(handle) || []), row]);
    }
    if (!row.banned) {
      const nameKeys = new Set<string>();
      const n1 = (row.name || "").trim().toLowerCase();
      const n2 = (row.flower_name || "").trim().toLowerCase();
      if (n1) nameKeys.add(n1);
      if (n2) nameKeys.add(n2);
      for (const nk of nameKeys) {
        byName.set(nk, [...(byName.get(nk) || []), row]);
      }
    }
  }

  const claimedEmails = new Set<string>();
  const activeDingUids = new Set(members.map((m) => m.dingUserId));
  const plans: MatchPlan[] = [];

  for (const member of members) {
    const deptName = deptNameByDingId.get(member.dingDeptId) || "";
    const proposedEmail = proposePendingEmail(member, existingEmails);

    // 1. Exact ding_user_id match (highest priority)
    const uidHits = byDingUid.get(member.dingUserId) || [];
    if (uidHits.length === 1) {
      claimedEmails.add(uidHits[0].email.toLowerCase());
      plans.push({ member, deptName, matchedEmail: uidHits[0].email, matchReason: "ding_user_id", conflictReason: null, conflictCandidates: [], proposedEmail });
      continue;
    }
    if (uidHits.length > 1) {
      plans.push({ member, deptName, matchedEmail: null, matchReason: "", conflictReason: "多个本地账号绑定了同一钉钉 ID", conflictCandidates: uidHits.map((r) => r.email), proposedEmail });
      continue;
    }

    // 2. Exact ding_union_id match
    const unionHits = member.unionId ? (byUnionId.get(member.unionId) || []).filter((r) => !claimedEmails.has(r.email.toLowerCase())) : [];
    if (unionHits.length === 1) {
      claimedEmails.add(unionHits[0].email.toLowerCase());
      plans.push({ member, deptName, matchedEmail: unionHits[0].email, matchReason: "ding_union_id", conflictReason: null, conflictCandidates: [], proposedEmail });
      continue;
    }
    if (unionHits.length > 1) {
      plans.push({ member, deptName, matchedEmail: null, matchReason: "", conflictReason: "多个本地账号绑定了同一 UnionID", conflictCandidates: unionHits.map((r) => r.email), proposedEmail });
      continue;
    }

    // 3. Unique phone match (only unbound active accounts)
    const ph = normalizePhone(member.mobile);
    const phoneHits = ph.length >= 7
      ? (byPhone.get(ph) || []).filter((r) => !r.ding_user_id && !claimedEmails.has(r.email.toLowerCase()))
      : [];
    if (phoneHits.length === 1) {
      claimedEmails.add(phoneHits[0].email.toLowerCase());
      plans.push({ member, deptName, matchedEmail: phoneHits[0].email, matchReason: "phone", conflictReason: null, conflictCandidates: [], proposedEmail });
      continue;
    }
    if (phoneHits.length > 1) {
      plans.push({ member, deptName, matchedEmail: null, matchReason: "", conflictReason: "手机号命中多个未绑定账号，需人工核对", conflictCandidates: phoneHits.map((r) => r.email), proposedEmail });
      continue;
    }

    // 4. Unique flower_name match: check login handle first, then display/flower name
    const flowerLower = member.flowerName.trim().toLowerCase();
    const flowerHandleHits = flowerLower
      ? (byHandle.get(flowerLower) || []).filter((r) => !r.ding_user_id && !claimedEmails.has(r.email.toLowerCase()))
      : [];
    const flowerNameHits = flowerLower
      ? (byName.get(flowerLower) || []).filter((r) => !r.ding_user_id && !claimedEmails.has(r.email.toLowerCase()))
      : [];
    const flowerHits = flowerHandleHits.length > 0 ? flowerHandleHits : flowerNameHits;
    if (flowerHits.length === 1) {
      claimedEmails.add(flowerHits[0].email.toLowerCase());
      plans.push({ member, deptName, matchedEmail: flowerHits[0].email, matchReason: "flower_name", conflictReason: null, conflictCandidates: [], proposedEmail });
      continue;
    }
    if (flowerHits.length > 1) {
      plans.push({ member, deptName, matchedEmail: null, matchReason: "", conflictReason: "花名命中多个待绑定账号，需人工核对", conflictCandidates: flowerHits.map((r) => r.email), proposedEmail });
      continue;
    }

    // 5. Fallback: unique real-name handle or display name match (only if unbound)
    const nickLower = member.nickName.trim().toLowerCase();
    const nickHandleHits = nickLower
      ? (byHandle.get(nickLower) || []).filter((r) => !r.ding_user_id && !claimedEmails.has(r.email.toLowerCase()))
      : [];
    const nickNameHits = nickLower
      ? (byName.get(nickLower) || []).filter((r) => !r.ding_user_id && !claimedEmails.has(r.email.toLowerCase()))
      : [];
    const nickHits = nickHandleHits.length > 0 ? nickHandleHits : nickNameHits;
    if (nickHits.length === 1) {
      claimedEmails.add(nickHits[0].email.toLowerCase());
      plans.push({ member, deptName, matchedEmail: nickHits[0].email, matchReason: "nick_name", conflictReason: null, conflictCandidates: [], proposedEmail });
      continue;
    }
    if (nickHits.length > 1) {
      plans.push({ member, deptName, matchedEmail: null, matchReason: "", conflictReason: "姓名命中多个待绑定账号，需人工核对", conflictCandidates: nickHits.map((r) => r.email), proposedEmail });
      continue;
    }

    // 6. Unmatched -> will create pending-review disabled account
    existingEmails.add(proposedEmail);
    plans.push({ member, deptName, matchedEmail: null, matchReason: "new_pending", conflictReason: null, conflictCandidates: [], proposedEmail });
  }

  // Offboarding candidates: ONLY previously DingTalk-bound, non-admin, non-whitelist, currently active users missing from DingTalk
  const offboardedCandidates = existingRows.filter(
    (r) =>
      Boolean(r.ding_user_id) &&
      !r.whitelist_exempt &&
      r.role !== "admin" &&
      !r.banned &&
      !activeDingUids.has(r.ding_user_id!.trim()),
  );

  return { plans, offboardedCandidates, whitelistProtectedCount };
}

/** Rebuild materialized report_chain for all directory rows inside an active transaction. */
export async function rebuildAllReportChainsTx(tx: PoolClient): Promise<number> {
  const { rows } = await tx.query<{ email: string; manager_email: string | null }>(
    "SELECT email, manager_email FROM app_org_directory",
  );
  const map = new Map<string, string | null>();
  for (const r of rows) {
    map.set(r.email.toLowerCase(), r.manager_email ? r.manager_email.toLowerCase() : null);
  }
  const chains = computeReportChains(map);
  let updated = 0;
  for (const [email, chain] of chains.entries()) {
    await tx.query("UPDATE app_org_directory SET report_chain=$2 WHERE email=$1 AND report_chain IS DISTINCT FROM $2", [
      email,
      chain,
    ]);
    updated++;
  }
  return updated;
}

/** Rebuild department ancestors strings inside an active transaction. */
export async function rebuildDepartmentAncestorsTx(tx: PoolClient): Promise<void> {
  const { rows } = await tx.query<{ id: string; parent_id: string | null }>(
    "SELECT id, parent_id FROM app_org_departments",
  );
  const parentMap = new Map(rows.map((r) => [r.id, r.parent_id]));
  for (const r of rows) {
    const ancestors: string[] = [];
    const seen = new Set<string>([r.id]);
    let cur = r.parent_id;
    let guard = 0;
    while (cur && !seen.has(cur) && guard < 16) {
      seen.add(cur);
      ancestors.unshift(cur);
      cur = parentMap.get(cur) ?? null;
      guard++;
    }
    const str = ancestors.length ? `/${ancestors.join("/")}/` : "/";
    await tx.query("UPDATE app_org_departments SET ancestors=$2 WHERE id=$1 AND ancestors IS DISTINCT FROM $2", [r.id, str]);
  }
}

async function executeSyncInternal(
  runId: string,
  creds: DingTalkCreds,
  mode: "preview" | "apply",
  actor: string,
): Promise<DingTalkSyncRun> {
  const startedMs = Date.now();
  const pool = getPool();

  try {
    await updateRunProgress(runId, "AUTH", "正在连接钉钉开放平台获取令牌...", 8);
    const token = await getDingTalkAccessToken(creds, false);

    await updateRunProgress(runId, "FETCH_DEPTS", "正在并发拉取钉钉组织部门树...", 14);
    const depts: DingDeptItem[] = await fetchDingDepartmentSubtree(
      creds,
      token,
      creds.rootDeptId,
      creds.rootDeptName,
      (found) => {
        void updateRunProgress(runId, "FETCH_DEPTS", `正在拉取钉钉部门树（已发现 ${found} 个部门）...`, Math.min(25, 14 + found / 3));
      },
    );
    const deptNameByDingId = new Map(depts.map((d) => [d.dingDeptId, d.name]));

    await updateRunProgress(runId, "FETCH_USERS", `正在并发拉取 ${depts.length} 个部门的在职人员...`, 28);
    const memberMap = await fetchDingDeptUsers(
      creds,
      token,
      depts.map((d) => d.dingDeptId),
      (done, total) => {
        const pct = 28 + (18 * done) / Math.max(1, total);
        void updateRunProgress(runId, "FETCH_USERS", `正在拉取部门人员（${done}/${total} 个部门）...`, pct);
      },
    );
    const members = [...memberMap.values()];
    const allDingUserIds = members.map((m) => m.dingUserId);

    await updateRunProgress(runId, "FETCH_HRM_AND_MANAGERS", `已拉取 ${members.length} 人，正在并发同步花名与直属主管...`, 48);
    const [hrmMeta, contactManagers, deptLeaders] = await Promise.all([
      fetchDingHrmMeta(creds, token, allDingUserIds, creds.hrmFlowerFieldCode),
      fetchDingUserManagers(creds, token, allDingUserIds, (done, total) => {
        const pct = 48 + (28 * done) / Math.max(1, total);
        void updateRunProgress(runId, "FETCH_HRM_AND_MANAGERS", `正在拉取花名与直属主管（${done}/${total} 人）...`, pct);
      }),
      fetchDingDepartmentLeaders(creds, token, depts.map((d) => d.dingDeptId)),
    ]);

    let syncedFlowerNames = 0;
    for (const m of members) {
      const hrmFlower = (hrmMeta.flowerNames.get(m.dingUserId) || "").trim();
      m.flowerName = hrmFlower || extractFlowerFromExtension(m.extensionRaw);
      if (m.flowerName) syncedFlowerNames++;
    }

    await updateRunProgress(runId, "RECONCILE", "正在与 Naumi 现有账号进行精准对账...", 80);
    const existingRes = await pool.query<ExistingAccountRow>(`
      SELECT u.email, u.name, u.phone, u.role, u.banned,
             d.ding_user_id, d.ding_union_id, d.flower_name, d.real_name,
             d.dept_id, dp.name AS dept_name, d.whitelist_exempt
      FROM app_users u
      LEFT JOIN app_org_directory d ON d.email = u.email
      LEFT JOIN app_org_departments dp ON dp.id = d.dept_id
    `);
    const { plans, offboardedCandidates, whitelistProtectedCount } = planMemberMatching(
      members,
      deptNameByDingId,
      existingRes.rows,
    );

    // Offboarding safety circuit-breaker
    const previouslyBoundActiveCount = existingRes.rows.filter(
      (r) => Boolean(r.ding_user_id) && !r.whitelist_exempt && r.role !== "admin" && !r.banned,
    ).length;
    let offboardingAbortedReason: string | null = null;
    if (!creds.offboardingEnabled) {
      offboardingAbortedReason = "后台未开启离职自动停用开关";
    } else if (members.length < MIN_OFFBOARDING_HEADCOUNT) {
      offboardingAbortedReason = `安全熔断：钉钉本次仅返回 ${members.length} 人（低于 ${MIN_OFFBOARDING_HEADCOUNT} 人阈值），跳过自动离职停用`;
    } else if (
      previouslyBoundActiveCount > 0 &&
      (previouslyBoundActiveCount >= 3 || offboardedCandidates.length === previouslyBoundActiveCount) &&
      offboardedCandidates.length / previouslyBoundActiveCount > MAX_OFFBOARDING_DROP_RATIO
    ) {
      offboardingAbortedReason = `安全熔断：拟离职停用 ${offboardedCandidates.length}/${previouslyBoundActiveCount} 人（超过 20% 骤降阈值），请人工核查钉钉根部门配置`;
    }

    const willDisableOffboarded = offboardingAbortedReason
      ? []
      : offboardedCandidates.map((r) => ({
          email: r.email,
          name: r.flower_name || r.name || r.email,
          dingUserId: r.ding_user_id || "",
          deptName: r.dept_name || "",
        }));

    const previewDiff: DingTalkPreviewDiff = {
      willBindExisting: plans
        .filter((p) => p.matchedEmail)
        .map((p) => ({
          dingUserId: p.member.dingUserId,
          nickName: p.member.nickName,
          flowerName: p.member.flowerName,
          deptName: p.deptName,
          matchedEmail: p.matchedEmail!,
          matchReason: p.matchReason,
        })),
      willCreatePending: plans
        .filter((p) => !p.matchedEmail && !p.conflictReason)
        .map((p) => ({
          dingUserId: p.member.dingUserId,
          nickName: p.member.nickName,
          flowerName: p.member.flowerName,
          deptName: p.deptName,
          jobTitle: p.member.jobTitle,
          proposedEmail: p.proposedEmail,
        })),
      conflicts: plans
        .filter((p) => Boolean(p.conflictReason))
        .map((p) => ({
          dingUserId: p.member.dingUserId,
          nickName: p.member.nickName,
          flowerName: p.member.flowerName,
          deptName: p.deptName,
          reason: p.conflictReason!,
          candidates: p.conflictCandidates,
        })),
      willDisableOffboarded,
      offboardingAbortedReason,
      whitelistProtectedCount,
      departmentsCount: depts.length,
    };

    let syncedManagers = 0;
    let rebuiltReportChains = 0;
    let disabledOffboarded = 0;

    if (mode === "apply") {
      await updateRunProgress(runId, "WRITE_DB", "正在原子写入部门树、人员映射与汇报链...", 88);
      const tx = await pool.connect();
      try {
        await tx.query("BEGIN");

        // 1. Upsert departments in BFS parent-before-child order
        const dingToLocalDeptId = new Map<string, string>();
        for (const dept of depts) {
          const parentLocalId = dept.parentDingDeptId ? (dingToLocalDeptId.get(dept.parentDingDeptId) ?? null) : null;
          const existingDept = await tx.query<{ id: string }>(
            "SELECT id FROM app_org_departments WHERE ding_dept_id=$1 LIMIT 1",
            [dept.dingDeptId],
          );
          let localId: string;
          if (existingDept.rows[0]) {
            localId = existingDept.rows[0].id;
            await tx.query(
              "UPDATE app_org_departments SET name=$2, parent_id=$3, status='active', updated_at=now() WHERE id=$1",
              [localId, dept.name, parentLocalId],
            );
          } else {
            localId = randomUUID();
            await tx.query(
              `INSERT INTO app_org_departments(id, parent_id, ancestors, name, ding_dept_id, sort_order, status)
               VALUES($1, $2, '/', $3, $4, 20, 'active')`,
              [localId, parentLocalId, dept.name, dept.dingDeptId],
            );
          }
          dingToLocalDeptId.set(dept.dingDeptId, localId);
        }
        await rebuildDepartmentAncestorsTx(tx);

        // 2. Bind existing accounts (NEVER touch banned, password_hash, role, credits!) and create pending-review new hires
        const dingUidToEmail = new Map<string, string>();
        const displayNameToEmails = new Map<string, string[]>();

        for (const plan of plans) {
          if (plan.conflictReason) continue;
          const m = plan.member;
          const localDeptId = dingToLocalDeptId.get(m.dingDeptId) ?? null;

          let targetEmail: string;
          if (plan.matchedEmail) {
            targetEmail = plan.matchedEmail;
            await tx.query(
              `INSERT INTO app_org_directory(
                 email, dept_id, real_name, flower_name, avatar_url, job_title,
                 ding_user_id, ding_union_id, sync_source, review_status, last_synced_at, updated_at
               ) VALUES($1, $2, $3, $4, $5, $6, $7, NULLIF($8, ''), 'dingtalk', 'approved', now(), now())
               ON CONFLICT (email) DO UPDATE SET
                 dept_id = excluded.dept_id,
                 real_name = COALESCE(NULLIF(excluded.real_name, ''), app_org_directory.real_name),
                 flower_name = COALESCE(NULLIF(excluded.flower_name, ''), app_org_directory.flower_name),
                 avatar_url = COALESCE(NULLIF(excluded.avatar_url, ''), app_org_directory.avatar_url),
                 job_title = COALESCE(NULLIF(excluded.job_title, ''), app_org_directory.job_title),
                 ding_user_id = excluded.ding_user_id,
                 ding_union_id = COALESCE(excluded.ding_union_id, app_org_directory.ding_union_id),
                 sync_source = 'dingtalk',
                 last_synced_at = now(),
                 updated_at = now()`,
              [targetEmail, localDeptId, m.nickName, m.flowerName, m.avatarUrl, m.jobTitle, m.dingUserId, m.unionId],
            );
            // Fill missing phone on app_users if blank (non-destructive)
            if (m.mobile) {
              await tx.query(
                "UPDATE app_users SET phone = COALESCE(NULLIF(trim(phone), ''), $2) WHERE email=$1",
                [targetEmail, m.mobile],
              );
            }
          } else {
            // New hire -> strictly disabled pending-review account, zero credits, unusable password '!'
            targetEmail = plan.proposedEmail.toLowerCase();
            const displayName = m.flowerName || m.nickName;
            const ins = await tx.query(
              `INSERT INTO app_users(email, name, plan, credits_total, credits_used, renews_at, password_hash, role, banned, phone, note)
               VALUES($1, $2, 'starter', 0, 0, now() + interval '1 month', '!', 'user', true, NULLIF($3, ''), '钉钉同步待审核新人')
               ON CONFLICT (email) DO NOTHING
               RETURNING email`,
              [targetEmail, displayName, m.mobile],
            );
            if (!ins.rowCount) {
              // Concurrent collision with an existing account -> never hijack its directory record.
              continue;
            }
            await tx.query(
              `INSERT INTO app_org_directory(
                 email, dept_id, real_name, flower_name, avatar_url, job_title,
                 ding_user_id, ding_union_id, sync_source, review_status, whitelist_exempt, last_synced_at
               ) VALUES($1, $2, $3, $4, $5, $6, $7, NULLIF($8, ''), 'dingtalk', 'pending_review', false, now())
               ON CONFLICT (email) DO NOTHING`,
              [targetEmail, localDeptId, m.nickName, m.flowerName, m.avatarUrl, m.jobTitle, m.dingUserId, m.unionId],
            );
          }

          dingUidToEmail.set(m.dingUserId, targetEmail);
          for (const key of [m.flowerName, m.nickName]) {
            if (!key) continue;
            const arr = displayNameToEmails.get(key) || [];
            if (!arr.includes(targetEmail)) arr.push(targetEmail);
            displayNameToEmails.set(key, arr);
          }
        }

        // 3. Sync direct reporting managers (preserve existing manual manager if DingTalk has none; cycle-safe)
        const dirRes = await tx.query<{ email: string; manager_email: string | null }>(
          "SELECT email, manager_email FROM app_org_directory",
        );
        const currentManagers = new Map(dirRes.rows.map((r) => [r.email.toLowerCase(), r.manager_email ? r.manager_email.toLowerCase() : null]));

        for (const [dingUid, email] of dingUidToEmail.entries()) {
          const rawMgr = (contactManagers.get(dingUid) || hrmMeta.reportToValues.get(dingUid) || "").trim();
          if (!rawMgr) continue;
          let mgrEmail = dingUidToEmail.get(rawMgr) || null;
          let dingMgrUid: string | null = mgrEmail ? rawMgr : null;
          if (!mgrEmail) {
            const nameHits = displayNameToEmails.get(rawMgr) || [];
            if (nameHits.length === 1) mgrEmail = nameHits[0];
          }
          if (!mgrEmail || mgrEmail === email) continue;
          // Cycle check before applying
          const seen = new Set<string>([email]);
          let cursor: string | null = mgrEmail;
          let cyclic = false;
          let guard = 0;
          while (cursor && guard < 16) {
            if (seen.has(cursor)) { cyclic = true; break; }
            seen.add(cursor);
            cursor = currentManagers.get(cursor) ?? null;
            guard++;
          }
          if (cyclic) continue;

          currentManagers.set(email, mgrEmail);
          await tx.query(
            `UPDATE app_org_directory
             SET manager_email=$2, ding_manager_user_id=COALESCE($3, ding_manager_user_id), updated_at=now()
             WHERE email=$1`,
            [email, mgrEmail, dingMgrUid],
          );
          syncedManagers++;
        }

        // 4. Sync department leaders (only when DingTalk defines them)
        for (const [dingDeptId, leaderUids] of deptLeaders.entries()) {
          const localDeptId = dingToLocalDeptId.get(dingDeptId);
          if (!localDeptId || leaderUids.length === 0) continue;
          const primaryEmail = dingUidToEmail.get(leaderUids[0]) || null;
          const leaderNames = leaderUids
            .map((uid) => {
              const m = memberMap.get(uid);
              return m ? (m.flowerName || m.nickName) : "";
            })
            .filter(Boolean);
          if (leaderNames.length > 0) {
            await tx.query(
              "UPDATE app_org_departments SET leader_email=$2, leader_name=$3, updated_at=now() WHERE id=$1",
              [localDeptId, primaryEmail, leaderNames.join("、").slice(0, 80)],
            );
          }
        }

        // 5. Rebuild materialized report chains
        rebuiltReportChains = await rebuildAllReportChainsTx(tx);

        // 6. Auto-disable offboarded DingTalk employees (guarded by circuit-breaker & whitelist)
        for (const off of willDisableOffboarded) {
          await tx.query(
            `UPDATE app_users
             SET banned=true, auth_revoked_before=now(), management_version=management_version+1
             WHERE email=$1 AND role <> 'admin' AND NOT banned`,
            [off.email],
          );
          // Also suspend enterprise membership if table exists
          const hasEnt = await tx.query("SELECT to_regclass('app_enterprise_members') IS NOT NULL AS ok");
          if (hasEnt.rows[0]?.ok) {
            await tx.query(
              "UPDATE app_enterprise_members SET membership_status='suspended', left_at=COALESCE(left_at, now()), version=version+1 WHERE email=$1 AND membership_status='active'",
              [off.email],
            );
          }
          disabledOffboarded++;
        }

        // 7. Write RBAC audit log for sync execution
        const fp = createHash("sha256").update(`${runId}:${mode}:${members.length}:${disabledOffboarded}`).digest("hex");
        await tx.query(
          `INSERT INTO app_rbac_audit_log(id, actor, target_type, target_id, action, reason, fingerprint, after_state)
           VALUES($1, $2, 'dingtalk_sync', $3, 'dingtalk.sync.apply', '钉钉组织架构自动/手动同步', $4, $5::jsonb)`,
          [
            randomUUID(),
            actor,
            runId,
            fp,
            JSON.stringify({
              syncedDepts: depts.length,
              fetchedUsers: members.length,
              matchedExisting: previewDiff.willBindExisting.length,
              newlyCreatedPending: previewDiff.willCreatePending.length,
              conflicts: previewDiff.conflicts.length,
              syncedManagers,
              disabledOffboarded,
              offboardingAbortedReason,
            }),
          ],
        );

        await tx.query("COMMIT");
      } catch (err) {
        await tx.query("ROLLBACK");
        throw err;
      } finally {
        tx.release();
      }
    }

    const summary: DingTalkSyncSummary = {
      rootDeptId: creds.rootDeptId,
      rootDeptName: creds.rootDeptName || (depts[0]?.name || "全公司"),
      syncedDepts: depts.length,
      fetchedUsers: members.length,
      matchedExisting: previewDiff.willBindExisting.length,
      newlyCreatedPending: previewDiff.willCreatePending.length,
      conflictsCount: previewDiff.conflicts.length,
      syncedFlowerNames,
      syncedManagers,
      rebuiltReportChains,
      disabledOffboarded,
      offboardingAbortedReason,
      costMs: Date.now() - startedMs,
    };

    const doneRes = await pool.query(
      `UPDATE app_dingtalk_sync_runs
       SET status='success', stage='DONE', stage_label=$2, percent=100, summary=$3::jsonb, preview_diff=$4::jsonb, finished_at=now()
       WHERE id=$1 RETURNING *`,
      [
        runId,
        mode === "preview" ? "对账试运行完成，请核对预览结果" : "钉钉组织同步完成",
        JSON.stringify(summary),
        JSON.stringify(previewDiff),
      ],
    );
    return mapRunRow(doneRes.rows[0]);
  } catch (err) {
    const message = err instanceof Error ? err.message : "钉钉同步异常";
    const failRes = await pool.query(
      `UPDATE app_dingtalk_sync_runs
       SET status='failed', stage='FAILED', stage_label=$2, error=$3, finished_at=now()
       WHERE id=$1 RETURNING *`,
      [runId, `同步失败：${message.slice(0, 120)}`, message],
    );
    return mapRunRow(failRes.rows[0]);
  }
}

/**
 * Trigger DingTalk org sync (preview or apply).
 * - `async: true` immediately returns run progress and executes in background (prevents HTTP timeout & 409 storms).
 * - If another sync is already running, smoothly attaches and returns `alreadyRunning: true`.
 */
export async function triggerDingTalkSync(options: {
  mode: "preview" | "apply";
  triggerSource: "manual" | "scheduled";
  actor: string;
  async?: boolean;
}): Promise<{ accepted: boolean; alreadyRunning: boolean; run: DingTalkSyncRun }> {
  await ensureOrgRbacSchema();
  const creds = await readDingTalkCreds();
  if (!hasValidDingTalkCreds(creds)) {
    throw new OrgRbacError("请先在「钉钉同步配置」填写有效的 AppKey / AppSecret 并启用同步", 400, "DINGTALK_NOT_CONFIGURED");
  }

  const pool = getPool();
  // Check if another run is currently active
  const activeRes = await pool.query(
    "SELECT * FROM app_dingtalk_sync_runs WHERE status='running' AND started_at >= now() - interval '15 minutes' ORDER BY started_at DESC LIMIT 1",
  );
  if (activeRes.rows[0] || localRunningRunId) {
    const existing = activeRes.rows[0]
      ? mapRunRow(activeRes.rows[0])
      : (await getLatestDingTalkSyncStatus()).latestRun!;
    return { accepted: true, alreadyRunning: true, run: existing };
  }

  const lockClient = await pool.connect();
  const gotLock = (await lockClient.query<{ locked: boolean }>("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [SYNC_LOCK_KEY])).rows[0]?.locked;
  if (!gotLock) {
    lockClient.release();
    const status = await getLatestDingTalkSyncStatus();
    if (status.latestRun) return { accepted: true, alreadyRunning: true, run: status.latestRun };
    throw new OrgRbacError("钉钉组织同步正在进行中，请稍候", 409, "DINGTALK_SYNC_BUSY");
  }

  const runId = randomUUID();
  let initialRun: DingTalkSyncRun;
  try {
    localRunningRunId = runId;
    const inserted = await pool.query(
      `INSERT INTO app_dingtalk_sync_runs(id, mode, trigger_source, actor, status, stage, stage_label, percent)
       VALUES($1, $2, $3, $4, 'running', 'INIT', '正在初始化钉钉组织同步...', 5) RETURNING *`,
      [runId, options.mode, options.triggerSource, options.actor],
    );
    initialRun = mapRunRow(inserted.rows[0]);
  } catch (err) {
    localRunningRunId = null;
    try {
      await lockClient.query("SELECT pg_advisory_unlock(hashtext($1))", [SYNC_LOCK_KEY]);
    } catch {
      // ignore unlock error on failed connection
    }
    lockClient.release();
    throw err;
  }

  const finishAndRelease = async () => {
    try {
      return await executeSyncInternal(runId, creds, options.mode, options.actor);
    } finally {
      localRunningRunId = null;
      try {
        await lockClient.query("SELECT pg_advisory_unlock(hashtext($1))", [SYNC_LOCK_KEY]);
      } catch {
        // connection close also releases session advisory lock
      }
      lockClient.release();
    }
  };

  if (options.async) {
    void finishAndRelease();
    return { accepted: true, alreadyRunning: false, run: initialRun };
  }

  const finished = await finishAndRelease();
  return { accepted: true, alreadyRunning: false, run: finished };
}

/** Called from the independent background Worker tick; runs at most once every 2 hours when enabled. */
export async function runScheduledDingTalkSyncIfDue(): Promise<{ ran: boolean; reason: string }> {
  if (!dbEnabled) return { ran: false, reason: "db-disabled" };
  try {
    const creds = await readDingTalkCreds();
    if (!hasValidDingTalkCreds(creds) || !creds.autoSyncEnabled) {
      return { ran: false, reason: "disabled" };
    }
    await ensureOrgRbacSchema();
    const last = await getPool().query<{ started_at: Date; status: string }>(
      "SELECT started_at, status FROM app_dingtalk_sync_runs WHERE mode='apply' ORDER BY started_at DESC LIMIT 1",
    );
    const row = last.rows[0];
    if (row && (row.status === "running" || Date.now() - row.started_at.getTime() < AUTO_SYNC_INTERVAL_MS)) {
      return { ran: false, reason: row.status === "running" ? "running" : "not-due" };
    }
    const res = await triggerDingTalkSync({
      mode: "apply",
      triggerSource: "scheduled",
      actor: "system-dingtalk-scheduler",
      async: true,
    });
    return { ran: !res.alreadyRunning, reason: res.alreadyRunning ? "already-running" : "started" };
  } catch (err) {
    return { ran: false, reason: err instanceof Error ? err.message : "error" };
  }
}
