"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  Edit3,
  Eye,
  History,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { ACCESS_FEATURES } from "@/lib/feature-access/catalog";
import {
  ADMIN_MENU_CATALOG,
  DATA_SCOPES,
  DATA_SCOPE_META,
  type AdminMenuDef,
  type DataScope,
  type DataScopeGrant,
  type ManagedSubordinateRow,
  type OrgDepartment,
  type RbacRole,
  type VisibilityMode,
  type VisibilityPolicyRecord,
} from "@/lib/org-rbac/contracts";
import { formatShortTime, orgApi } from "./api";
import { VisibilityPreviewDrawer } from "./visibility-preview-drawer";
import styles from "./org-rbac.module.css";

type SubordinatesResponse = {
  subordinates: ManagedSubordinateRow[];
  ceiling: {
    allData: boolean;
    isSuperAdmin: boolean;
    isBossOrSuper: boolean;
    allowedMenus: AdminMenuDef[];
    allowedFeatures: string[];
    visibleMemberCount: number;
  };
};

type AuditRow = {
  id: string;
  actor: string;
  targetType: string;
  targetId: string;
  action: string;
  reason: string;
  beforeState: unknown;
  afterState: unknown;
  createdAt: string;
};

type TabKey = "subordinates" | "scopes" | "roles" | "audit";

export function OrgPermissionsManager() {
  const searchParams = useSearchParams();
  const [tab, setTab] = useState<TabKey>("subordinates");
  const [subsData, setSubsData] = useState<SubordinatesResponse | null>(null);
  const [scopes, setScopes] = useState<DataScopeGrant[]>([]);
  const [roles, setRoles] = useState<RbacRole[]>([]);
  const [depts, setDepts] = useState<OrgDepartment[]>([]);
  const [audit, setAudit] = useState<{ rows: AuditRow[]; total: number; page: number }>({ rows: [], total: 0, page: 1 });

  const [subQuery, setSubQuery] = useState("");
  const [subModeFilter, setSubModeFilter] = useState<"" | "ASSIGNED_ONLY" | "INHERIT">("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [previewEmail, setPreviewEmail] = useState<string | null>(null);
  const [configTarget, setConfigTarget] = useState<{ email: string; name: string } | null>(null);
  const [scopeModalOpen, setScopeModalOpen] = useState(false);
  const [roleDrawer, setRoleDrawer] = useState<{ mode: "create" | "edit"; role?: RbacRole } | null>(null);
  const [expandedAuditId, setExpandedAuditId] = useState<string | null>(null);

  const isBossOrSuper = Boolean(subsData?.ceiling.isBossOrSuper);

  const loadCore = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [subRes, scopeRes, roleRes, deptRes] = await Promise.all([
        orgApi<SubordinatesResponse>("/api/admin/org-rbac/subordinates"),
        orgApi<{ scopes: DataScopeGrant[] }>("/api/admin/org-rbac/scopes"),
        orgApi<{ roles: RbacRole[] }>("/api/admin/org-rbac/roles"),
        orgApi<{ flat: OrgDepartment[] }>("/api/admin/org-rbac/departments"),
      ]);
      setSubsData(subRes);
      setScopes(scopeRes.scopes);
      setRoles(roleRes.roles);
      setDepts(deptRes.flat);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载权限配置数据失败");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadAudit = useCallback(async (page = 1) => {
    try {
      const res = await orgApi<{ rows: AuditRow[]; total: number; page: number }>(`/api/admin/org-rbac/audit?page=${page}&size=25`);
      setAudit(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载审计日志失败");
    }
  }, []);

  useEffect(() => { void loadCore(); }, [loadCore]);
  useEffect(() => {
    if (tab === "audit" && isBossOrSuper) void loadAudit(1);
  }, [tab, isBossOrSuper, loadAudit]);

  // Support deep link `/admin/org/permissions?configure=<email>` from Users / Reporting Tree drawer
  useEffect(() => {
    const target = searchParams?.get("configure");
    if (target && subsData) {
      const found = subsData.subordinates.find((s) => s.email === target);
      if (found) setConfigTarget({ email: found.email, name: found.flowerName });
    }
  }, [searchParams, subsData]);

  const filteredSubs = useMemo(() => {
    const rows = subsData?.subordinates || [];
    const kw = subQuery.trim().toLowerCase();
    return rows.filter((r) => {
      if (subModeFilter === "ASSIGNED_ONLY" && r.dataMode !== "ASSIGNED_ONLY" && r.adminMenuMode !== "ASSIGNED_ONLY" && r.featureMode !== "ASSIGNED_ONLY") {
        return false;
      }
      if (subModeFilter === "INHERIT" && (r.dataMode === "ASSIGNED_ONLY" || r.adminMenuMode === "ASSIGNED_ONLY" || r.featureMode === "ASSIGNED_ONLY")) {
        return false;
      }
      if (!kw) return true;
      return `${r.flowerName} ${r.realName} ${r.email} ${r.deptName} ${r.jobTitle}`.toLowerCase().includes(kw);
    });
  }, [subsData, subQuery, subModeFilter]);

  async function handleRevokeScope(grant: DataScopeGrant) {
    if (!window.confirm(`确定撤销「${grant.userName}」对「${grant.targetLabel}」的协作数据授权？`)) return;
    setError("");
    try {
      await orgApi(`/api/admin/org-rbac/scopes/${grant.id}`, { method: "DELETE" });
      setNotice(`已撤销 ${grant.userName} 的协作数据授权`);
      void loadCore();
    } catch (e) {
      setError(e instanceof Error ? e.message : "撤销失败");
    }
  }

  async function handleDeleteRole(role: RbacRole) {
    if (!window.confirm(`确定删除自定义角色「${role.roleName}」？`)) return;
    setError("");
    try {
      await orgApi(`/api/admin/org-rbac/roles/${role.id}`, { method: "DELETE" });
      setNotice(`已删除角色「${role.roleName}」`);
      void loadCore();
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除角色失败");
    }
  }

  const ceiling = subsData?.ceiling;

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div className={styles.headerTitleWrap}>
          <h1>权限与可见范围</h1>
          {ceiling && (
            <div className={styles.kpiRow}>
              <span className={styles.kpiPill}>
                <ShieldCheck size={13} />
                授权上限：<strong>{ceiling.allData ? "全公司" : `${ceiling.visibleMemberCount} 人`}</strong>
              </span>
              <span className={styles.kpiPill}>
                可分配后台菜单 <strong>{ceiling.allowedMenus.length}</strong> 项
              </span>
              <span className={styles.kpiPill}>
                可分配创作功能 <strong>{ceiling.allowedFeatures.length}</strong> 项
              </span>
            </div>
          )}
        </div>
        <div className={styles.actions}>
          <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => void loadCore()}>
            <RefreshCw size={13} />刷新
          </button>
        </div>
      </div>

      {notice && (
        <div className={styles.bannerSuccess} role="status">
          <span>{notice}</span>
          <button type="button" className={styles.iconBtn} aria-label="关闭通知" onClick={() => setNotice("")}><X size={14} /></button>
        </div>
      )}
      {error && (
        <div className={styles.bannerDanger} role="alert">
          <span>{error}</span>
          <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => void loadCore()}>重试</button>
        </div>
      )}

      <div className={styles.tabs} role="tablist" aria-label="权限管理分区">
        <button type="button" role="tab" aria-selected={tab === "subordinates"} className={`${styles.tabBtn} ${tab === "subordinates" ? styles.tabBtnActive : ""}`} onClick={() => setTab("subordinates")}>
          <Users size={14} />管辖下属可见范围 ({subsData?.subordinates.length ?? 0})
        </button>
        <button type="button" role="tab" aria-selected={tab === "scopes"} className={`${styles.tabBtn} ${tab === "scopes" ? styles.tabBtnActive : ""}`} onClick={() => setTab("scopes")}>
          <SlidersHorizontal size={14} />协作数据授权 ({scopes.length})
        </button>
        <button type="button" role="tab" aria-selected={tab === "roles"} className={`${styles.tabBtn} ${tab === "roles" ? styles.tabBtnActive : ""}`} onClick={() => setTab("roles")}>
          <ShieldCheck size={14} />角色权限模板 ({roles.length})
        </button>
        {isBossOrSuper && (
          <button type="button" role="tab" aria-selected={tab === "audit"} className={`${styles.tabBtn} ${tab === "audit" ? styles.tabBtnActive : ""}`} onClick={() => setTab("audit")}>
            <History size={14} />权限审计日志
          </button>
        )}
      </div>

      {/* TAB 1: Subordinates Visibility Allocation */}
      {tab === "subordinates" && (
        <section className={styles.card}>
          <div className={styles.toolbar}>
            <div className={styles.filterGroup}>
              <div className={styles.searchWrap}>
                <Search size={14} />
                <input
                  className={styles.input}
                  aria-label="搜索下属"
                  placeholder="搜索花名 / 部门 / 岗位"
                  value={subQuery}
                  onChange={(e) => setSubQuery(e.target.value)}
                />
              </div>
              <select className={styles.select} aria-label="策略筛选" value={subModeFilter} onChange={(e) => setSubModeFilter(e.target.value as "" | "ASSIGNED_ONLY" | "INHERIT")}>
                <option value="">全部策略</option>
                <option value="ASSIGNED_ONLY">已开启仅主管分配</option>
                <option value="INHERIT">默认继承角色</option>
              </select>
            </div>
          </div>

          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>员工</th>
                  <th>部门 / 岗位</th>
                  <th>岗位角色</th>
                  <th>数据范围策略</th>
                  <th>后台菜单策略</th>
                  <th>创作功能策略</th>
                  <th>最近配置</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {loading && !subsData ? (
                  <tr><td colSpan={8}><div className={styles.empty}><Loader2 size={18} className="animate-spin" /><span>加载管辖下属中…</span></div></td></tr>
                ) : filteredSubs.length === 0 ? (
                  <tr><td colSpan={8}><div className={styles.empty}><span>当前暂无可配置的下属成员</span></div></td></tr>
                ) : (
                  filteredSubs.map((s) => (
                    <tr key={s.email}>
                      <td>
                        <div className={styles.personCell}>
                          <span className={styles.avatar}>
                            {s.avatarUrl ? <img src={s.avatarUrl} alt="" /> : (s.flowerName || s.name).slice(0, 1)}
                          </span>
                          <div className={styles.personMeta}>
                            <div className={styles.personNameRow}>
                              <span className={styles.personName}>{s.flowerName}</span>
                              {s.directReport && <span className={styles.badgeBlue}>直属</span>}
                            </div>
                            <span className={styles.muted}>{s.email}</span>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div>{s.deptName}</div>
                        {s.jobTitle && <div className={styles.muted}>{s.jobTitle}</div>}
                      </td>
                      <td>
                        <div className={styles.badgeRow}>
                          {s.roleNames.length ? s.roleNames.map((r) => <span key={r} className={styles.badgeAccent}>{r}</span>) : <span className={styles.muted}>未分配</span>}
                        </div>
                      </td>
                      <td>
                        <span className={s.dataMode === "ASSIGNED_ONLY" ? styles.badgeWarn : styles.badge}>
                          {s.dataMode === "ASSIGNED_ONLY" ? `仅分配 (+${s.extraScopeCount})` : "继承角色"}
                        </span>
                      </td>
                      <td>
                        <span className={s.adminMenuMode === "ASSIGNED_ONLY" ? styles.badgeWarn : styles.badge}>
                          {s.adminMenuMode === "ASSIGNED_ONLY" ? `自定义 (${s.assignedAdminMenuCount})` : "继承角色"}
                        </span>
                      </td>
                      <td>
                        <span className={s.featureMode === "ASSIGNED_ONLY" ? styles.badgeWarn : styles.badge}>
                          {s.featureMode === "ASSIGNED_ONLY" ? `自定义 (${s.assignedFeatureCount})` : "继承角色"}
                        </span>
                      </td>
                      <td className={styles.muted}>{s.assignedByName || "—"}</td>
                      <td>
                        <div className={styles.rowActions}>
                          <button type="button" className={`${styles.btnGhost} ${styles.btnSm}`} onClick={() => setPreviewEmail(s.email)}>
                            <Eye size={13} />预览
                          </button>
                          <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => setConfigTarget({ email: s.email, name: s.flowerName })}>
                            <SlidersHorizontal size={13} />配置范围
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 2: Extra Collaborative Data Scopes */}
      {tab === "scopes" && (
        <section className={styles.card}>
          <div className={styles.toolbar}>
            <div className={styles.filterGroup}>
              <strong style={{ fontSize: 13 }}>跨部门 / 跨人协作数据授权</strong>
            </div>
            <button type="button" className={`${styles.btnPrimary} ${styles.btnSm}`} onClick={() => setScopeModalOpen(true)}>
              <Plus size={13} />添加协作授权
            </button>
          </div>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>被授权员工</th>
                  <th>授权类型</th>
                  <th>可见目标</th>
                  <th>协作说明</th>
                  <th>有效期</th>
                  <th>授权人</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {scopes.length === 0 ? (
                  <tr><td colSpan={7}><div className={styles.empty}><span>暂无额外协作授权记录</span></div></td></tr>
                ) : (
                  scopes.map((g) => (
                    <tr key={g.id}>
                      <td>
                        <strong>{g.userName}</strong>
                        <div className={styles.muted}>{g.deptName} · {g.email}</div>
                      </td>
                      <td><span className={styles.badgeBlue}>{g.scopeType === "DEPT" ? "整部门及子部门" : "指定成员"}</span></td>
                      <td><strong>{g.targetLabel}</strong></td>
                      <td>{g.roleInScope}</td>
                      <td>
                        {g.expired ? (
                          <span className={styles.badgeDanger}>已过期 ({g.effectiveTo})</span>
                        ) : g.effectiveFrom || g.effectiveTo ? (
                          <span>{g.effectiveFrom || "即日起"} ~ {g.effectiveTo || "长期"}</span>
                        ) : (
                          <span className={styles.badgeSuccess}>长期有效</span>
                        )}
                      </td>
                      <td className={styles.muted}>{g.grantedBy}</td>
                      <td>
                        <button type="button" className={`${styles.btnDanger} ${styles.btnSm}`} onClick={() => void handleRevokeScope(g)}>
                          <Trash2 size={12} />撤销
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 3: Role Permission Templates */}
      {tab === "roles" && (
        <section className={styles.card}>
          <div className={styles.toolbar}>
            <div className={styles.filterGroup}>
              <strong style={{ fontSize: 13 }}>岗位角色权限模板（后台菜单 + 数据范围 + 前台创作功能）</strong>
            </div>
            {isBossOrSuper && (
              <button type="button" className={`${styles.btnPrimary} ${styles.btnSm}`} onClick={() => setRoleDrawer({ mode: "create" })}>
                <Plus size={13} />新建自定义角色
              </button>
            )}
          </div>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>角色名称</th>
                  <th>数据范围</th>
                  <th>后台管理菜单</th>
                  <th>前台创作功能</th>
                  <th>在职人数</th>
                  <th>说明</th>
                  {isBossOrSuper && <th>操作</th>}
                </tr>
              </thead>
              <tbody>
                {roles.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div className={styles.personNameRow}>
                        <strong>{r.roleName}</strong>
                        {r.isBuiltin && <span className={styles.badge}>内置</span>}
                      </div>
                      <div className={styles.muted}>{r.roleKey}</div>
                    </td>
                    <td><span className={styles.badgeBlue}>{DATA_SCOPE_META[r.dataScope]?.label || r.dataScope}</span></td>
                    <td>
                      {r.adminMenus.length === 0 ? (
                        <span className={styles.muted}>仅前台</span>
                      ) : (
                        <span className={styles.badgeAccent}>{r.adminMenus.length} 个模块</span>
                      )}
                    </td>
                    <td>
                      <span className={r.featureMode === "default" ? styles.badgeSuccess : styles.badgeWarn}>
                        {r.featureMode === "default" ? "全量开放" : `白名单 ${r.featureAllowed.length} 项`}
                      </span>
                    </td>
                    <td><strong>{r.userCount}</strong></td>
                    <td className={styles.muted} style={{ maxWidth: 260 }}>{r.remark || "—"}</td>
                    {isBossOrSuper && (
                      <td>
                        <div className={styles.rowActions}>
                          {(ceiling?.isSuperAdmin || (r.roleKey !== "super_admin" && r.roleKey !== "boss")) && (
                            <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => setRoleDrawer({ mode: "edit", role: r })}>
                              <Edit3 size={12} />编辑
                            </button>
                          )}
                          {!r.isBuiltin && (
                            <button type="button" className={`${styles.btnDanger} ${styles.btnSm}`} onClick={() => void handleDeleteRole(r)}>
                              <Trash2 size={12} />删除
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 4: RBAC Audit Log */}
      {tab === "audit" && isBossOrSuper && (
        <section className={styles.card}>
          <div className={styles.toolbar}>
            <strong style={{ fontSize: 13 }}>组织与权限变更审计（共 {audit.total} 条）</strong>
            <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => void loadAudit(audit.page)}>
              <RefreshCw size={13} />刷新
            </button>
          </div>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>时间</th>
                  <th>操作人</th>
                  <th>动作</th>
                  <th>目标对象</th>
                  <th>变更说明</th>
                  <th>明细</th>
                </tr>
              </thead>
              <tbody>
                {audit.rows.length === 0 ? (
                  <tr><td colSpan={6}><div className={styles.empty}><span>暂无审计记录</span></div></td></tr>
                ) : (
                  audit.rows.map((row) => (
                    <tr key={row.id}>
                      <td className={styles.muted}>{formatShortTime(row.createdAt)}</td>
                      <td>{row.actor}</td>
                      <td><span className={styles.badgeAccent}>{row.action}</span></td>
                      <td>{row.targetType}: {row.targetId}</td>
                      <td>{row.reason || "—"}</td>
                      <td>
                        <button
                          type="button"
                          className={`${styles.btnGhost} ${styles.btnSm}`}
                          onClick={() => setExpandedAuditId(expandedAuditId === row.id ? null : row.id)}
                        >
                          {expandedAuditId === row.id ? "收起" : "查看"}
                        </button>
                        {expandedAuditId === row.id && (
                          <pre className={styles.codeBlock} style={{ marginTop: 6 }}>
                            {JSON.stringify({ before: row.beforeState, after: row.afterState }, null, 2)}
                          </pre>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div className={styles.pager}>
            <span>第 {audit.page} 页 · 共 {audit.total} 条</span>
            <div className={styles.actions}>
              <button type="button" className={`${styles.btn} ${styles.btnSm}`} disabled={audit.page <= 1} onClick={() => void loadAudit(audit.page - 1)}>上一页</button>
              <button type="button" className={`${styles.btn} ${styles.btnSm}`} disabled={audit.page * 25 >= audit.total} onClick={() => void loadAudit(audit.page + 1)}>下一页</button>
            </div>
          </div>
        </section>
      )}

      {/* Visibility Preview Drawer */}
      <VisibilityPreviewDrawer
        email={previewEmail}
        onClose={() => setPreviewEmail(null)}
        onConfigure={(em) => {
          const found = subsData?.subordinates.find((s) => s.email === em);
          setConfigTarget({ email: em, name: found?.flowerName || em });
        }}
      />

      {/* Subordinate Visibility Policy Config Drawer */}
      {configTarget && (
        <SubordinatePolicyDrawer
          email={configTarget.email}
          name={configTarget.name}
          onClose={() => setConfigTarget(null)}
          onSaved={() => {
            const label = configTarget.name;
            setConfigTarget(null);
            setNotice(`已保存「${label}」的可见范围策略`);
            void loadCore();
          }}
        />
      )}

      {/* Add Extra Data Scope Modal */}
      {scopeModalOpen && subsData && (
        <AddDataScopeModal
          subordinates={subsData.subordinates}
          departments={depts}
          isBossOrSuper={isBossOrSuper}
          onClose={() => setScopeModalOpen(false)}
          onSaved={() => {
            setScopeModalOpen(false);
            setNotice("已添加协作数据授权");
            void loadCore();
          }}
        />
      )}

      {/* Role Editor Drawer */}
      {roleDrawer && (
        <RoleEditorDrawer
          mode={roleDrawer.mode}
          role={roleDrawer.role}
          allowedMenuIds={ceiling?.isSuperAdmin ? null : (ceiling?.allowedMenus.map((m) => m.id) ?? [])}
          onClose={() => setRoleDrawer(null)}
          onSaved={() => {
            setRoleDrawer(null);
            setNotice(roleDrawer.mode === "create" ? "自定义角色创建成功" : "角色权限模板已更新");
            void loadCore();
          }}
        />
      )}
    </div>
  );
}

function SubordinatePolicyDrawer({
  email,
  name,
  onClose,
  onSaved,
}: {
  email: string;
  name: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [policy, setPolicy] = useState<VisibilityPolicyRecord | null>(null);
  const [assignableMenus, setAssignableMenus] = useState<AdminMenuDef[]>([]);
  const [assignableFeatures, setAssignableFeatures] = useState<string[]>([]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setErr("");
    void orgApi<{
      policy: VisibilityPolicyRecord;
      assignableMenus: AdminMenuDef[];
      assignableFeatures: string[];
    }>(`/api/admin/org-rbac/policies/${encodeURIComponent(email)}`)
      .then((res) => {
        if (!active) return;
        setPolicy(res.policy);
        setAssignableMenus(res.assignableMenus);
        setAssignableFeatures(res.assignableFeatures);
      })
      .catch((e) => { if (active) setErr(e instanceof Error ? e.message : "加载策略失败"); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [email]);

  const featureGroups = useMemo(() => {
    const allowedSet = new Set(assignableFeatures);
    const map = new Map<string, typeof ACCESS_FEATURES>();
    for (const f of ACCESS_FEATURES) {
      if (!allowedSet.has(f.id)) continue;
      map.set(f.group, [...(map.get(f.group) || []), f]);
    }
    return [...map.entries()];
  }, [assignableFeatures]);

  const toggleMenu = (id: string) => {
    if (!policy) return;
    const set = new Set(policy.assignedAdminMenus);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    setPolicy({ ...policy, assignedAdminMenus: [...set] });
  };

  const toggleFeature = (id: string) => {
    if (!policy) return;
    const set = new Set(policy.assignedFeatures);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    setPolicy({ ...policy, assignedFeatures: [...set] });
  };

  const setGroupFeatures = (ids: string[], enabled: boolean) => {
    if (!policy) return;
    const set = new Set(policy.assignedFeatures);
    for (const id of ids) {
      if (enabled) set.add(id);
      else set.delete(id);
    }
    setPolicy({ ...policy, assignedFeatures: [...set] });
  };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!policy) return;
    setSaving(true);
    setErr("");
    try {
      await orgApi(`/api/admin/org-rbac/policies/${encodeURIComponent(email)}`, {
        method: "PUT",
        body: JSON.stringify({
          dataMode: policy.dataMode,
          adminMenuMode: policy.adminMenuMode,
          assignedAdminMenus: policy.assignedAdminMenus,
          featureMode: policy.featureMode,
          assignedFeatures: policy.assignedFeatures,
          remark: policy.remark,
          expectedVersion: policy.version,
          replaceScopes: false,
        }),
      });
      onSaved();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.drawerOverlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className={styles.drawer} role="dialog" aria-modal="true" aria-label={`配置 ${name} 可见范围`} onSubmit={(e) => void save(e)}>
        <div className={styles.modalHeader}>
          <h3>配置可见范围 · {name}</h3>
          <button type="button" className={styles.iconBtn} onClick={onClose} aria-label="关闭"><X size={16} /></button>
        </div>

        <div className={styles.modalBody}>
          <div className={styles.bannerWarn}>
            <span>所有选项均受您的权限上限约束，无法授予超出您自身范围的菜单或功能。</span>
          </div>
          {err && <div className={styles.bannerDanger} role="alert">{err}</div>}
          {loading || !policy ? (
            <div className={styles.empty}><Loader2 size={18} className="animate-spin" /><span>加载配置中…</span></div>
          ) : (
            <>
              {/* 1. Data scope mode */}
              <div className={styles.field}>
                <label>数据可见范围策略</label>
                <div className={styles.segmentRow}>
                  <button
                    type="button"
                    className={`${styles.segmentOpt} ${policy.dataMode === "INHERIT" ? styles.segmentOptActive : ""}`}
                    onClick={() => setPolicy({ ...policy, dataMode: "INHERIT" })}
                  >
                    <strong>继承角色与汇报树</strong>
                    <span>按岗位角色数据范围与上下级关系自动计算</span>
                  </button>
                  <button
                    type="button"
                    className={`${styles.segmentOpt} ${policy.dataMode === "ASSIGNED_ONLY" ? styles.segmentOptActive : ""}`}
                    onClick={() => setPolicy({ ...policy, dataMode: "ASSIGNED_ONLY" })}
                  >
                    <strong>仅主管分配</strong>
                    <span>仅看本人及「协作数据授权」中显式授予的对象</span>
                  </button>
                </div>
              </div>

              {/* 2. Admin menus mode */}
              <div className={styles.field}>
                <label>后台管理菜单策略</label>
                <div className={styles.segmentRow}>
                  <button
                    type="button"
                    className={`${styles.segmentOpt} ${policy.adminMenuMode === "INHERIT" ? styles.segmentOptActive : ""}`}
                    onClick={() => setPolicy({ ...policy, adminMenuMode: "INHERIT" })}
                  >
                    <strong>继承角色菜单</strong>
                    <span>跟随岗位角色模板定义的后台模块</span>
                  </button>
                  <button
                    type="button"
                    className={`${styles.segmentOpt} ${policy.adminMenuMode === "ASSIGNED_ONLY" ? styles.segmentOptActive : ""}`}
                    onClick={() => setPolicy({ ...policy, adminMenuMode: "ASSIGNED_ONLY" })}
                  >
                    <strong>仅主管分配</strong>
                    <span>仅开放下方勾选的后台模块</span>
                  </button>
                </div>
                {policy.adminMenuMode === "ASSIGNED_ONLY" && (
                  <div className={styles.checkGrid} style={{ marginTop: 8 }}>
                    {assignableMenus.map((m) => {
                      const checked = policy.assignedAdminMenus.includes(m.id);
                      return (
                        <label key={m.id} className={`${styles.checkItem} ${checked ? styles.checkItemChecked : ""}`}>
                          <input type="checkbox" checked={checked} onChange={() => toggleMenu(m.id)} />
                          {m.label}
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 3. Frontend creative features mode */}
              <div className={styles.field}>
                <label>前台创作工具权限策略</label>
                <div className={styles.segmentRow}>
                  <button
                    type="button"
                    className={`${styles.segmentOpt} ${policy.featureMode === "INHERIT" ? styles.segmentOptActive : ""}`}
                    onClick={() => setPolicy({ ...policy, featureMode: "INHERIT" })}
                  >
                    <strong>继承角色功能</strong>
                    <span>跟随岗位角色配置的前台工具集</span>
                  </button>
                  <button
                    type="button"
                    className={`${styles.segmentOpt} ${policy.featureMode === "ASSIGNED_ONLY" ? styles.segmentOptActive : ""}`}
                    onClick={() => setPolicy({ ...policy, featureMode: "ASSIGNED_ONLY" })}
                  >
                    <strong>仅主管分配</strong>
                    <span>自定义精确开放的创作功能</span>
                  </button>
                </div>
                {policy.featureMode === "ASSIGNED_ONLY" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 8 }}>
                    {featureGroups.map(([group, items]) => {
                      const ids = items.map((i) => i.id);
                      const allOn = ids.every((id) => policy.assignedFeatures.includes(id));
                      return (
                        <div key={group} className={styles.groupBox}>
                          <div className={styles.groupBoxHeader}>
                            <strong>{group}</strong>
                            <button
                              type="button"
                              className={`${styles.btnGhost} ${styles.btnSm}`}
                              onClick={() => setGroupFeatures(ids, !allOn)}
                            >
                              {allOn ? "取消全选" : "全选本组"}
                            </button>
                          </div>
                          <div className={styles.checkGrid}>
                            {items.map((f) => {
                              const checked = policy.assignedFeatures.includes(f.id);
                              return (
                                <label key={f.id} className={`${styles.checkItem} ${checked ? styles.checkItemChecked : ""}`}>
                                  <input type="checkbox" checked={checked} onChange={() => toggleFeature(f.id)} />
                                  {f.label}
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className={styles.field}>
                <label htmlFor="pol-remark">配置备注</label>
                <input
                  id="pol-remark"
                  className={styles.input}
                  value={policy.remark}
                  onChange={(e) => setPolicy({ ...policy, remark: e.target.value })}
                  placeholder="如：仅负责美妆品线数据复盘"
                />
              </div>
            </>
          )}
        </div>

        <div className={styles.modalFooter}>
          <button type="button" className={styles.btn} onClick={onClose}>取消</button>
          <button type="submit" className={styles.btnPrimary} disabled={saving || !policy}>
            {saving && <Loader2 size={14} className="animate-spin" />}保存策略
          </button>
        </div>
      </form>
    </div>
  );
}

function AddDataScopeModal({
  subordinates,
  departments,
  isBossOrSuper,
  onClose,
  onSaved,
}: {
  subordinates: ManagedSubordinateRow[];
  departments: OrgDepartment[];
  isBossOrSuper: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [email, setEmail] = useState(subordinates[0]?.email || "");
  const [scopeType, setScopeType] = useState<"DEPT" | "USER">(isBossOrSuper ? "DEPT" : "USER");
  const [targetId, setTargetId] = useState("");
  const [roleInScope, setRoleInScope] = useState("协作可见");
  const [effectiveFrom, setEffectiveFrom] = useState("");
  const [effectiveTo, setEffectiveTo] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErr("");
    try {
      await orgApi("/api/admin/org-rbac/scopes", {
        method: "POST",
        body: JSON.stringify({
          email,
          scopeType,
          targetId,
          roleInScope: roleInScope.trim() || "协作可见",
          effectiveFrom: effectiveFrom || null,
          effectiveTo: effectiveTo || null,
        }),
      });
      onSaved();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "授权失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className={styles.modal} role="dialog" aria-modal="true" aria-label="添加协作数据授权" onSubmit={(e) => void submit(e)}>
        <div className={styles.modalHeader}>
          <h3>添加协作数据授权</h3>
          <button type="button" className={styles.iconBtn} onClick={onClose} aria-label="关闭"><X size={16} /></button>
        </div>
        <div className={styles.modalBody}>
          {err && <div className={styles.bannerDanger} role="alert">{err}</div>}
          <div className={styles.formGrid}>
            <div className={`${styles.field} ${styles.fieldFull}`}>
              <label htmlFor="sc-user">被授权员工</label>
              <select id="sc-user" className={styles.select} required value={email} onChange={(e) => setEmail(e.target.value)}>
                <option value="">请选择员工</option>
                {subordinates.map((s) => <option key={s.email} value={s.email}>{s.flowerName} ({s.deptName})</option>)}
              </select>
            </div>
            <div className={styles.field}>
              <label htmlFor="sc-type">授权范围类型</label>
              <select id="sc-type" className={styles.select} value={scopeType} onChange={(e) => { setScopeType(e.target.value as "DEPT" | "USER"); setTargetId(""); }}>
                {isBossOrSuper && <option value="DEPT">指定部门及子部门</option>}
                <option value="USER">指定成员</option>
              </select>
            </div>
            <div className={styles.field}>
              <label htmlFor="sc-target">{scopeType === "DEPT" ? "目标部门" : "目标成员"}</label>
              {scopeType === "DEPT" ? (
                <select id="sc-target" className={styles.select} required value={targetId} onChange={(e) => setTargetId(e.target.value)}>
                  <option value="">请选择部门</option>
                  {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              ) : (
                <select id="sc-target" className={styles.select} required value={targetId} onChange={(e) => setTargetId(e.target.value)}>
                  <option value="">请选择成员</option>
                  {subordinates.map((s) => <option key={s.email} value={s.email}>{s.flowerName} ({s.deptName})</option>)}
                </select>
              )}
            </div>
            <div className={`${styles.field} ${styles.fieldFull}`}>
              <label htmlFor="sc-role">协作角色说明</label>
              <input id="sc-role" className={styles.input} value={roleInScope} onChange={(e) => setRoleInScope(e.target.value)} placeholder="例如：跨组协助复盘" />
            </div>
            <div className={styles.field}>
              <label htmlFor="sc-from">生效日期（可选）</label>
              <input id="sc-from" type="date" className={styles.input} value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
            </div>
            <div className={styles.field}>
              <label htmlFor="sc-to">失效日期（可选）</label>
              <input id="sc-to" type="date" className={styles.input} value={effectiveTo} onChange={(e) => setEffectiveTo(e.target.value)} />
            </div>
          </div>
        </div>
        <div className={styles.modalFooter}>
          <button type="button" className={styles.btn} onClick={onClose}>取消</button>
          <button type="submit" className={styles.btnPrimary} disabled={saving || !email || !targetId}>
            {saving && <Loader2 size={14} className="animate-spin" />}确认授权
          </button>
        </div>
      </form>
    </div>
  );
}

function RoleEditorDrawer({
  mode,
  role,
  allowedMenuIds,
  onClose,
  onSaved,
}: {
  mode: "create" | "edit";
  role?: RbacRole;
  allowedMenuIds: string[] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [roleKey, setRoleKey] = useState(role?.roleKey || "");
  const [roleName, setRoleName] = useState(role?.roleName || "");
  const [dataScope, setDataScope] = useState<DataScope>(role?.dataScope || "self");
  const [adminMenus, setAdminMenus] = useState<string[]>(role?.adminMenus || []);
  const [featureMode, setFeatureMode] = useState<"default" | "custom">(role?.featureMode || "default");
  const [featureAllowed, setFeatureAllowed] = useState<string[]>(role?.featureAllowed || []);
  const [remark, setRemark] = useState(role?.remark || "");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  const menuGroups = useMemo(() => {
    const allowedSet = allowedMenuIds ? new Set(allowedMenuIds) : null;
    const map = new Map<string, AdminMenuDef[]>();
    for (const m of ADMIN_MENU_CATALOG) {
      if (allowedSet && !allowedSet.has(m.id)) continue;
      map.set(m.group, [...(map.get(m.group) || []), m]);
    }
    return [...map.entries()];
  }, [allowedMenuIds]);

  const featureGroups = useMemo(() => {
    const map = new Map<string, typeof ACCESS_FEATURES>();
    for (const f of ACCESS_FEATURES) {
      map.set(f.group, [...(map.get(f.group) || []), f]);
    }
    return [...map.entries()];
  }, []);

  const toggleMenu = (id: string) => {
    setAdminMenus((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };
  const toggleFeature = (id: string) => {
    setFeatureAllowed((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErr("");
    try {
      if (mode === "create") {
        await orgApi("/api/admin/org-rbac/roles", {
          method: "POST",
          body: JSON.stringify({ roleKey: roleKey.trim(), roleName: roleName.trim(), dataScope, adminMenus, featureMode, featureAllowed, remark }),
        });
      } else if (role) {
        await orgApi(`/api/admin/org-rbac/roles/${role.id}`, {
          method: "PUT",
          body: JSON.stringify({
            roleName: roleName.trim(),
            dataScope,
            adminMenus,
            featureMode,
            featureAllowed,
            remark,
            expectedVersion: role.version,
          }),
        });
      }
      onSaved();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "保存角色失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.drawerOverlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className={styles.drawer} role="dialog" aria-modal="true" aria-label={mode === "create" ? "新建角色模板" : "编辑角色模板"} onSubmit={(e) => void submit(e)}>
        <div className={styles.modalHeader}>
          <h3>{mode === "create" ? "新建自定义角色" : `编辑角色 · ${role?.roleName}`}</h3>
          <button type="button" className={styles.iconBtn} onClick={onClose} aria-label="关闭"><X size={16} /></button>
        </div>
        <div className={styles.modalBody}>
          {err && <div className={styles.bannerDanger} role="alert">{err}</div>}
          <div className={styles.formGrid}>
            <div className={styles.field}>
              <label htmlFor="rl-name">角色名称</label>
              <input id="rl-name" className={styles.input} required value={roleName} onChange={(e) => setRoleName(e.target.value)} placeholder="如：品线主管" />
            </div>
            <div className={styles.field}>
              <label htmlFor="rl-key">角色标识 Key</label>
              <input id="rl-key" className={styles.input} required disabled={mode === "edit"} value={roleKey} onChange={(e) => setRoleKey(e.target.value)} placeholder="如：category_lead" />
            </div>
          </div>

          <div className={styles.field}>
            <label>数据范围</label>
            <div className={styles.segmentRow}>
              {DATA_SCOPES.map((sc) => (
                <button
                  key={sc}
                  type="button"
                  disabled={role?.roleKey === "super_admin" && sc !== "all"}
                  className={`${styles.segmentOpt} ${dataScope === sc ? styles.segmentOptActive : ""}`}
                  onClick={() => setDataScope(sc)}
                >
                  <strong>{DATA_SCOPE_META[sc].shortLabel}</strong>
                  <span>{DATA_SCOPE_META[sc].description}</span>
                </button>
              ))}
            </div>
          </div>

          <div className={styles.field}>
            <label>后台管理菜单权限（已选 {adminMenus.length} 项）</label>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {menuGroups.map(([group, items]) => (
                <div key={group} className={styles.groupBox}>
                  <div className={styles.groupBoxHeader}><strong>{group}</strong></div>
                  <div className={styles.checkGrid}>
                    {items.map((m) => {
                      const checked = adminMenus.includes(m.id);
                      return (
                        <label key={m.id} className={`${styles.checkItem} ${checked ? styles.checkItemChecked : ""}`}>
                          <input type="checkbox" disabled={role?.roleKey === "super_admin"} checked={checked} onChange={() => toggleMenu(m.id)} />
                          {m.label}
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className={styles.field}>
            <label>前台创作功能</label>
            <div className={styles.segmentRow}>
              <button type="button" className={`${styles.segmentOpt} ${featureMode === "default" ? styles.segmentOptActive : ""}`} onClick={() => setFeatureMode("default")}>
                <strong>全部开放</strong>
                <span>开放全部前台 AI 创作工具</span>
              </button>
              <button type="button" className={`${styles.segmentOpt} ${featureMode === "custom" ? styles.segmentOptActive : ""}`} onClick={() => setFeatureMode("custom")}>
                <strong>自定义白名单</strong>
                <span>按需勾选允许使用的工具</span>
              </button>
            </div>
            {featureMode === "custom" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
                {featureGroups.map(([group, items]) => (
                  <div key={group} className={styles.groupBox}>
                    <div className={styles.groupBoxHeader}><strong>{group}</strong></div>
                    <div className={styles.checkGrid}>
                      {items.map((f) => {
                        const checked = featureAllowed.includes(f.id);
                        return (
                          <label key={f.id} className={`${styles.checkItem} ${checked ? styles.checkItemChecked : ""}`}>
                            <input type="checkbox" checked={checked} onChange={() => toggleFeature(f.id)} />
                            {f.label}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className={styles.field}>
            <label htmlFor="rl-remark">角色说明</label>
            <input id="rl-remark" className={styles.input} value={remark} onChange={(e) => setRemark(e.target.value)} />
          </div>
        </div>
        <div className={styles.modalFooter}>
          <button type="button" className={styles.btn} onClick={onClose}>取消</button>
          <button type="submit" className={styles.btnPrimary} disabled={saving || !roleName.trim()}>
            {saving && <Loader2 size={14} className="animate-spin" />}保存角色
          </button>
        </div>
      </form>
    </div>
  );
}
