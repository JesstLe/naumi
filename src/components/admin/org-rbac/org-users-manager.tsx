"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  Eye,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
  X,
} from "lucide-react";
import type { OrgDepartment, OrgDirectoryUser, RbacRole } from "@/lib/org-rbac/contracts";
import { generateStrongPassword, orgApi } from "./api";
import { DingTalkSyncControls } from "./dingtalk-sync-bar";
import { VisibilityPreviewDrawer } from "./visibility-preview-drawer";
import styles from "./org-rbac.module.css";

type MeInfo = {
  authenticated: boolean;
  actor: string;
  isSuperAdmin: boolean;
  isBossOrSuper: boolean;
};

type UsersListResponse = {
  users: OrgDirectoryUser[];
  total: number;
  page: number;
  size: number;
  stats: { activeCount: number; disabledCount: number; pendingReviewCount: number; dingBoundCount: number };
};

type DeptTreeResponse = {
  flat: OrgDepartment[];
  tree: OrgDepartment[];
  totalActiveUsers: number;
};

export function OrgUsersManager() {
  const [me, setMe] = useState<MeInfo | null>(null);
  const [depts, setDepts] = useState<DeptTreeResponse>({ flat: [], tree: [], totalActiveUsers: 0 });
  const [roles, setRoles] = useState<RbacRole[]>([]);
  const [selectedDeptId, setSelectedDeptId] = useState<string>("");
  const [expandedDepts, setExpandedDepts] = useState<Set<string>>(new Set());

  const [keyword, setKeyword] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [dingFilter, setDingFilter] = useState("");
  const [page, setPage] = useState(1);

  const [listData, setListData] = useState<UsersListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [previewEmail, setPreviewEmail] = useState<string | null>(null);
  const [deptModal, setDeptModal] = useState<{ mode: "create" | "edit"; dept?: OrgDepartment; parentId?: string | null } | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [editUser, setEditUser] = useState<OrgDirectoryUser | null>(null);
  const [approveUser, setApproveUser] = useState<OrgDirectoryUser | null>(null);
  const [resetUser, setResetUser] = useState<OrgDirectoryUser | null>(null);

  const loadMeta = useCallback(async () => {
    try {
      const [meRes, deptRes, roleRes] = await Promise.all([
        orgApi<MeInfo>("/api/admin/org-rbac/me"),
        orgApi<DeptTreeResponse>("/api/admin/org-rbac/departments"),
        orgApi<{ roles: RbacRole[] }>("/api/admin/org-rbac/roles"),
      ]);
      setMe(meRes);
      setDepts(deptRes);
      setRoles(roleRes.roles.filter((r) => r.status === "active"));
      setExpandedDepts((prev) => {
        if (prev.size > 0) return prev;
        return new Set(deptRes.tree.map((d) => d.id));
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载组织基础数据失败");
    }
  }, []);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const qs = new URLSearchParams({ page: String(page), size: "25" });
      if (selectedDeptId) qs.set("deptId", selectedDeptId);
      if (keyword.trim()) qs.set("keyword", keyword.trim());
      if (statusFilter) qs.set("status", statusFilter);
      if (dingFilter) qs.set("dingBound", dingFilter);
      const res = await orgApi<UsersListResponse>(`/api/admin/org-rbac/users?${qs.toString()}`);
      setListData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载人员列表失败");
    } finally {
      setLoading(false);
    }
  }, [page, selectedDeptId, keyword, statusFilter, dingFilter]);

  useEffect(() => { void loadMeta(); }, [loadMeta]);
  useEffect(() => { void loadUsers(); }, [loadUsers]);

  const refreshAll = useCallback(() => {
    void loadMeta();
    void loadUsers();
  }, [loadMeta, loadUsers]);

  const canWrite = Boolean(me?.isBossOrSuper);
  const canConfigureDingTalk = Boolean(me?.isSuperAdmin);
  const assignableRoles = useMemo(
    () => (me?.isSuperAdmin ? roles : roles.filter((r) => r.roleKey !== "super_admin" && r.roleKey !== "boss")),
    [roles, me?.isSuperAdmin],
  );

  async function handleToggleStatus(user: OrgDirectoryUser) {
    const nextBanned = !user.banned;
    const confirmed = window.confirm(
      nextBanned
        ? `确定停用「${user.flowerName}」？停用后该员工当前登录态将立即失效。`
        : `确定重新启用「${user.flowerName}」？`,
    );
    if (!confirmed) return;
    setError("");
    try {
      await orgApi(`/api/admin/org-rbac/users/${encodeURIComponent(user.email)}`, {
        method: "PATCH",
        body: JSON.stringify({ action: "toggle-status", banned: nextBanned }),
      });
      setNotice(nextBanned ? `已停用 ${user.flowerName} 并撤销其登录态` : `已启用 ${user.flowerName}`);
      void loadUsers();
    } catch (e) {
      setError(e instanceof Error ? e.message : "状态切换失败");
    }
  }

  async function handleDeleteDept(dept: OrgDepartment) {
    if (!window.confirm(`确定删除部门「${dept.name}」？`)) return;
    setError("");
    try {
      await orgApi(`/api/admin/org-rbac/departments/${dept.id}`, { method: "DELETE" });
      if (selectedDeptId === dept.id) setSelectedDeptId("");
      setNotice(`已删除部门「${dept.name}」`);
      void loadMeta();
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除部门失败");
    }
  }

  const toggleExpand = (id: string) => {
    setExpandedDepts((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderDeptNodes = (nodes: OrgDepartment[], depth = 0): React.ReactNode =>
    nodes.map((node) => {
      const hasChildren = Boolean(node.children && node.children.length > 0);
      const isExpanded = expandedDepts.has(node.id);
      const isActive = selectedDeptId === node.id;
      return (
        <div key={node.id}>
          <div
            className={`${styles.deptItem} ${isActive ? styles.deptItemActive : ""}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            onClick={() => { setSelectedDeptId(node.id); setPage(1); }}
          >
            {hasChildren ? (
              <button
                type="button"
                className={styles.iconBtn}
                aria-label={isExpanded ? "收起子部门" : "展开子部门"}
                onClick={(e) => { e.stopPropagation(); toggleExpand(node.id); }}
              >
                {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </button>
            ) : (
              <span style={{ width: 24, flex: "none" }} />
            )}
            <Building2 size={14} style={{ flex: "none" }} />
            <span className={styles.deptName} title={node.name}>{node.name}</span>
            <span className={styles.deptCount}>{node.subtreeMemberCount}</span>
            {canWrite && (
              <span className={styles.deptOps} onClick={(e) => e.stopPropagation()}>
                <button type="button" className={styles.iconBtn} title="新建子部门" aria-label={`在${node.name}下新建子部门`} onClick={() => setDeptModal({ mode: "create", parentId: node.id })}>
                  <Plus size={12} />
                </button>
                <button type="button" className={styles.iconBtn} title="编辑部门" aria-label={`编辑部门${node.name}`} onClick={() => setDeptModal({ mode: "edit", dept: node })}>
                  <Edit3 size={12} />
                </button>
                <button type="button" className={styles.iconBtn} title="删除部门" aria-label={`删除部门${node.name}`} onClick={() => void handleDeleteDept(node)}>
                  <Trash2 size={12} />
                </button>
              </span>
            )}
          </div>
          {hasChildren && isExpanded && renderDeptNodes(node.children!, depth + 1)}
        </div>
      );
    });

  const stats = listData?.stats;
  const totalPages = Math.max(1, Math.ceil((listData?.total || 0) / (listData?.size || 25)));

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div className={styles.headerTitleWrap}>
          <h1>组织与人员</h1>
          <div className={styles.kpiRow}>
            <button
              type="button"
              className={`${styles.kpiPill} ${styles.kpiPillClickable} ${statusFilter === "active" ? styles.kpiPillSuccess : ""}`}
              onClick={() => { setStatusFilter(statusFilter === "active" ? "" : "active"); setPage(1); }}
            >
              在职 <strong>{stats?.activeCount ?? "—"}</strong>
            </button>
            <button
              type="button"
              className={`${styles.kpiPill} ${styles.kpiPillClickable} ${(stats?.pendingReviewCount || 0) > 0 ? styles.kpiPillWarn : ""}`}
              onClick={() => { setStatusFilter(statusFilter === "pending_review" ? "" : "pending_review"); setPage(1); }}
            >
              待审新人 <strong>{stats?.pendingReviewCount ?? "—"}</strong>
            </button>
            <button
              type="button"
              className={`${styles.kpiPill} ${styles.kpiPillClickable}`}
              onClick={() => { setDingFilter(dingFilter === "bound" ? "" : "bound"); setPage(1); }}
            >
              已绑钉钉 <strong>{stats?.dingBoundCount ?? "—"}</strong>
            </button>
            <button
              type="button"
              className={`${styles.kpiPill} ${styles.kpiPillClickable}`}
              onClick={() => { setStatusFilter(statusFilter === "disabled" ? "" : "disabled"); setPage(1); }}
            >
              已停用 <strong>{stats?.disabledCount ?? "—"}</strong>
            </button>
          </div>
        </div>

        <div className={styles.actions}>
          {canWrite && (
            <button type="button" className={styles.btn} onClick={() => setCreateOpen(true)}>
              <UserPlus size={14} />新增员工
            </button>
          )}
        </div>
      </div>

      <DingTalkSyncControls
        canTrigger={canWrite}
        canConfigure={canConfigureDingTalk}
        onSyncCompleted={() => {
          setNotice("钉钉组织架构同步完成");
          refreshAll();
        }}
      />

      {notice && (
        <div className={styles.bannerSuccess} role="status">
          <span>{notice}</span>
          <button type="button" className={styles.iconBtn} aria-label="关闭通知" onClick={() => setNotice("")}><X size={14} /></button>
        </div>
      )}
      {error && (
        <div className={styles.bannerDanger} role="alert">
          <span>{error}</span>
          <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={refreshAll}>重试</button>
        </div>
      )}

      <div className={styles.splitLayout}>
        {/* Left Department Tree */}
        <section className={`${styles.card} ${styles.treePanel}`} aria-label="部门树">
          <div className={styles.treePanelHeader}>
            <h2>部门架构</h2>
            {canWrite && (
              <button type="button" className={`${styles.btnGhost} ${styles.btnSm}`} onClick={() => setDeptModal({ mode: "create", parentId: null })}>
                <Plus size={13} />新建
              </button>
            )}
          </div>
          <div
            className={`${styles.deptItem} ${selectedDeptId === "" ? styles.deptItemActive : ""}`}
            onClick={() => { setSelectedDeptId(""); setPage(1); }}
          >
            <Building2 size={14} />
            <span className={styles.deptName}>全部部门</span>
            <span className={styles.deptCount}>{depts.totalActiveUsers}</span>
          </div>
          {depts.tree.length === 0 ? (
            <span className={styles.muted} style={{ padding: "8px 10px" }}>暂无部门，可点击新建或同步钉钉自动生成</span>
          ) : (
            renderDeptNodes(depts.tree)
          )}
        </section>

        {/* Right Directory Table */}
        <section className={styles.card}>
          <div className={styles.toolbar}>
            <div className={styles.filterGroup}>
              <div className={styles.searchWrap}>
                <Search size={14} />
                <input
                  className={styles.input}
                  aria-label="搜索员工"
                  placeholder="搜索花名 / 姓名 / 账号 / 职位 / 手机"
                  value={keyword}
                  onChange={(e) => { setKeyword(e.target.value); setPage(1); }}
                />
              </div>
              <select
                className={styles.select}
                aria-label="状态筛选"
                value={statusFilter}
                onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
              >
                <option value="">全部状态</option>
                <option value="active">在职正常</option>
                <option value="pending_review">待审新人</option>
                <option value="disabled">已停用</option>
              </select>
              <select
                className={styles.select}
                aria-label="钉钉绑定筛选"
                value={dingFilter}
                onChange={(e) => { setDingFilter(e.target.value); setPage(1); }}
              >
                <option value="">全部来源</option>
                <option value="bound">已绑定钉钉</option>
                <option value="unbound">未绑钉钉 / 手工</option>
              </select>
            </div>
            <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={refreshAll} aria-label="刷新列表">
              <RefreshCw size={13} />刷新
            </button>
          </div>

          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>员工 / 花名</th>
                  <th>部门 / 岗位</th>
                  <th>直属上级</th>
                  <th>岗位角色</th>
                  <th>可用积分</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {loading && !listData ? (
                  <tr><td colSpan={7}><div className={styles.empty}><Loader2 size={18} className="animate-spin" /><span>加载组织人员中…</span></div></td></tr>
                ) : !listData || listData.users.length === 0 ? (
                  <tr><td colSpan={7}><div className={styles.empty}><span>当前筛选条件下暂无员工</span></div></td></tr>
                ) : (
                  listData.users.map((u) => (
                    <tr key={u.email}>
                      <td>
                        <div className={styles.personCell}>
                          <span className={styles.avatar}>
                            {u.avatarUrl ? <img src={u.avatarUrl} alt="" /> : (u.flowerName || u.name || "?").slice(0, 1)}
                          </span>
                          <div className={styles.personMeta}>
                            <div className={styles.personNameRow}>
                              <span className={styles.personName}>{u.flowerName}</span>
                              {u.realName && u.realName !== u.flowerName && <span className={styles.muted}>({u.realName})</span>}
                              {u.dingUserId && <span className={styles.badgeBlue}>钉钉</span>}
                              {u.whitelistExempt && (
                                <span className={styles.badgeAccent} title="豁免钉钉离职自动停用">
                                  <Shield size={10} />白名单
                                </span>
                              )}
                            </div>
                            <span className={styles.muted}>{u.handle}</span>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div>{u.deptName}</div>
                        {u.jobTitle && <div className={styles.muted}>{u.jobTitle}</div>}
                      </td>
                      <td>
                        {u.managerName ? (
                          <span>{u.managerName}</span>
                        ) : (
                          <span className={styles.muted}>—</span>
                        )}
                      </td>
                      <td>
                        <div className={styles.badgeRow}>
                          {u.roleNames.length > 0 ? (
                            u.roleNames.map((rn) => <span key={rn} className={styles.badgeAccent}>{rn}</span>)
                          ) : u.accountRole === "admin" ? (
                            <span className={styles.badgeAccent}>超级管理员</span>
                          ) : (
                            <span className={styles.muted}>未分配</span>
                          )}
                        </div>
                      </td>
                      <td>{u.availableCredits.toLocaleString("zh-CN")}</td>
                      <td>
                        {u.reviewStatus === "pending_review" ? (
                          <span className={styles.badgeWarn}>待审启用</span>
                        ) : u.banned ? (
                          <span className={styles.badgeDanger}>已停用</span>
                        ) : (
                          <span className={styles.badgeSuccess}>正常</span>
                        )}
                      </td>
                      <td>
                        <div className={styles.rowActions}>
                          <button
                            type="button"
                            className={`${styles.btnGhost} ${styles.btnSm}`}
                            title="预览实际可见范围"
                            onClick={() => setPreviewEmail(u.email)}
                          >
                            <Eye size={13} />预览
                          </button>
                          {canWrite && u.reviewStatus === "pending_review" && (
                            <button
                              type="button"
                              className={`${styles.btnWarn} ${styles.btnSm}`}
                              onClick={() => setApproveUser(u)}
                            >
                              <UserCheck size={13} />审核启用
                            </button>
                          )}
                          {canWrite && (
                            <>
                              <button type="button" className={`${styles.btnGhost} ${styles.btnSm}`} title="编辑资料" aria-label={`编辑 ${u.flowerName}`} onClick={() => setEditUser(u)}>
                                <Edit3 size={13} />{u.reviewStatus !== "pending_review" && "编辑"}
                              </button>
                              <button type="button" className={`${styles.btnGhost} ${styles.btnSm}`} title="重置登录密码" aria-label={`重置 ${u.flowerName} 密码`} onClick={() => setResetUser(u)}>
                                <KeyRound size={13} />
                              </button>
                              {u.reviewStatus !== "pending_review" && (
                                <button
                                  type="button"
                                  className={`${styles.btnGhost} ${styles.btnSm}`}
                                  title={u.banned ? "重新启用" : "停用账号"}
                                  aria-label={u.banned ? `启用 ${u.flowerName}` : `停用 ${u.flowerName}`}
                                  onClick={() => void handleToggleStatus(u)}
                                >
                                  {u.banned ? <UserCheck size={13} /> : <UserX size={13} />}
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {listData && (
            <div className={styles.pager}>
              <span>共 {listData.total} 名成员 · 第 {listData.page} / {totalPages} 页</span>
              <div className={styles.actions}>
                <button type="button" className={`${styles.btn} ${styles.btnSm}`} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  上一页
                </button>
                <button type="button" className={`${styles.btn} ${styles.btnSm}`} disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                  下一页
                </button>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Read-only Visibility Preview Drawer */}
      <VisibilityPreviewDrawer email={previewEmail} onClose={() => setPreviewEmail(null)} />

      {/* Department Modal */}
      {deptModal && (
        <DepartmentModal
          mode={deptModal.mode}
          dept={deptModal.dept}
          defaultParentId={deptModal.parentId ?? null}
          departments={depts.flat}
          onClose={() => setDeptModal(null)}
          onSaved={() => {
            setDeptModal(null);
            setNotice(deptModal.mode === "create" ? "部门创建成功" : "部门信息已更新");
            void loadMeta();
          }}
        />
      )}

      {/* Create Employee Modal */}
      {createOpen && (
        <CreateEmployeeModal
          departments={depts.flat}
          roles={assignableRoles}
          canGrantCredits={Boolean(me?.isSuperAdmin)}
          onClose={() => setCreateOpen(false)}
          onSaved={(email) => {
            setCreateOpen(false);
            setNotice(`已创建员工账号 ${email}`);
            refreshAll();
          }}
        />
      )}

      {/* Edit Employee Modal */}
      {editUser && (
        <EditEmployeeModal
          user={editUser}
          departments={depts.flat}
          roles={assignableRoles}
          onClose={() => setEditUser(null)}
          onSaved={() => {
            setEditUser(null);
            setNotice(`已更新 ${editUser.flowerName} 的组织与角色配置`);
            refreshAll();
          }}
        />
      )}

      {/* Approve Pending Employee Modal */}
      {approveUser && (
        <ApproveEmployeeModal
          user={approveUser}
          departments={depts.flat}
          roles={assignableRoles}
          canGrantCredits={Boolean(me?.isSuperAdmin)}
          onClose={() => setApproveUser(null)}
          onSaved={() => {
            setApproveUser(null);
            setNotice(`已审核通过并启用 ${approveUser.flowerName}`);
            refreshAll();
          }}
        />
      )}

      {/* Reset Password Modal */}
      {resetUser && (
        <ResetPasswordModal
          user={resetUser}
          onClose={() => setResetUser(null)}
          onSaved={() => {
            setResetUser(null);
            setNotice(`已重置 ${resetUser.flowerName} 的登录密码并撤销其旧会话`);
          }}
        />
      )}
    </div>
  );
}

function DepartmentModal({
  mode,
  dept,
  defaultParentId,
  departments,
  onClose,
  onSaved,
}: {
  mode: "create" | "edit";
  dept?: OrgDepartment;
  defaultParentId: string | null;
  departments: OrgDepartment[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(dept?.name || "");
  const [parentId, setParentId] = useState<string>(dept?.parentId || defaultParentId || "");
  const [leaderEmail, setLeaderEmail] = useState(dept?.leaderEmail || "");
  const [sortOrder, setSortOrder] = useState(dept?.sortOrder ?? 20);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErr("");
    try {
      await orgApi("/api/admin/org-rbac/departments", {
        method: "POST",
        body: JSON.stringify({
          id: dept?.id,
          parentId: parentId || null,
          name: name.trim(),
          leaderEmail: leaderEmail.trim() || null,
          sortOrder: Number(sortOrder) || 20,
          status: "active",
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
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className={styles.modal} role="dialog" aria-modal="true" aria-label={mode === "create" ? "新建部门" : "编辑部门"} onSubmit={(e) => void submit(e)}>
        <div className={styles.modalHeader}>
          <h3>{mode === "create" ? "新建部门" : "编辑部门"}</h3>
          <button type="button" className={styles.iconBtn} onClick={onClose} aria-label="关闭"><X size={16} /></button>
        </div>
        <div className={styles.modalBody}>
          {err && <div className={styles.bannerDanger} role="alert">{err}</div>}
          <div className={styles.formGrid}>
            <div className={`${styles.field} ${styles.fieldFull}`}>
              <label htmlFor="dept-name">部门名称</label>
              <input id="dept-name" className={styles.input} required value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：视觉设计部" />
            </div>
            <div className={`${styles.field} ${styles.fieldFull}`}>
              <label htmlFor="dept-parent">上级部门</label>
              <select id="dept-parent" className={styles.select} value={parentId} onChange={(e) => setParentId(e.target.value)}>
                <option value="">顶级部门（无上级）</option>
                {departments.filter((d) => d.id !== dept?.id).map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </div>
            <div className={styles.field}>
              <label htmlFor="dept-leader">部门负责人账号（可选）</label>
              <input id="dept-leader" className={styles.input} value={leaderEmail} onChange={(e) => setLeaderEmail(e.target.value)} placeholder="花名或邮箱" />
            </div>
            <div className={styles.field}>
              <label htmlFor="dept-sort">排序号</label>
              <input id="dept-sort" type="number" className={styles.input} value={sortOrder} onChange={(e) => setSortOrder(Number(e.target.value))} />
            </div>
          </div>
        </div>
        <div className={styles.modalFooter}>
          <button type="button" className={styles.btn} onClick={onClose}>取消</button>
          <button type="submit" className={styles.btnPrimary} disabled={saving || !name.trim()}>
            {saving && <Loader2 size={14} className="animate-spin" />}保存
          </button>
        </div>
      </form>
    </div>
  );
}

function CreateEmployeeModal({
  departments,
  roles,
  canGrantCredits,
  onClose,
  onSaved,
}: {
  departments: OrgDepartment[];
  roles: RbacRole[];
  canGrantCredits: boolean;
  onClose: () => void;
  onSaved: (email: string) => void;
}) {
  const [identifier, setIdentifier] = useState("");
  const [flowerName, setFlowerName] = useState("");
  const [realName, setRealName] = useState("");
  const [password, setPassword] = useState(() => generateStrongPassword());
  const [copied, setCopied] = useState(false);
  const [deptId, setDeptId] = useState("");
  const [managerEmail, setManagerEmail] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [phone, setPhone] = useState("");
  const [initialCredits, setInitialCredits] = useState(0);
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>(() => {
    const op = roles.find((r) => r.roleKey === "operator");
    return op ? [op.id] : [];
  });
  const [whitelistExempt, setWhitelistExempt] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  const toggleRole = (id: string) => {
    setSelectedRoleIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErr("");
    try {
      const res = await orgApi<{ email: string }>("/api/admin/org-rbac/users", {
        method: "POST",
        body: JSON.stringify({
          identifier: identifier.trim(),
          name: (flowerName || realName || identifier).trim(),
          flowerName: flowerName.trim() || undefined,
          realName: realName.trim() || undefined,
          password,
          deptId: deptId || null,
          managerEmail: managerEmail.trim() || null,
          jobTitle: jobTitle.trim(),
          phone: phone.trim(),
          roleIds: selectedRoleIds,
          initialCredits: Number(initialCredits) || 0,
          whitelistExempt,
        }),
      });
      onSaved(res.email);
    } catch (error) {
      setErr(error instanceof Error ? error.message : "新增失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className={styles.modal} role="dialog" aria-modal="true" aria-label="新增员工" onSubmit={(e) => void submit(e)}>
        <div className={styles.modalHeader}>
          <h3>新增员工账号</h3>
          <button type="button" className={styles.iconBtn} onClick={onClose} aria-label="关闭"><X size={16} /></button>
        </div>
        <div className={styles.modalBody}>
          {err && <div className={styles.bannerDanger} role="alert">{err}</div>}
          <div className={styles.formGrid}>
            <div className={styles.field}>
              <label htmlFor="cu-id">登录账号 / 花名</label>
              <input id="cu-id" className={styles.input} required value={identifier} onChange={(e) => setIdentifier(e.target.value)} placeholder="用户名或完整邮箱" />
            </div>
            <div className={styles.field}>
              <label htmlFor="cu-flower">展示花名</label>
              <input id="cu-flower" className={styles.input} required value={flowerName} onChange={(e) => setFlowerName(e.target.value)} placeholder="例如：温倩" />
            </div>
            <div className={styles.field}>
              <label htmlFor="cu-real">真实姓名（可选）</label>
              <input id="cu-real" className={styles.input} value={realName} onChange={(e) => setRealName(e.target.value)} />
            </div>
            <div className={styles.field}>
              <label htmlFor="cu-title">职位</label>
              <input id="cu-title" className={styles.input} value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} placeholder="例如：电商运营" />
            </div>
            <div className={styles.field}>
              <label htmlFor="cu-dept">所属部门</label>
              <select id="cu-dept" className={styles.select} value={deptId} onChange={(e) => setDeptId(e.target.value)}>
                <option value="">暂不分组</option>
                {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </div>
            <div className={styles.field}>
              <label htmlFor="cu-mgr">直属上级账号（可选）</label>
              <input id="cu-mgr" className={styles.input} value={managerEmail} onChange={(e) => setManagerEmail(e.target.value)} placeholder="上级花名或邮箱" />
            </div>
            <div className={styles.field}>
              <label htmlFor="cu-phone">手机号（可选）</label>
              <input id="cu-phone" className={styles.input} value={phone} onChange={(e) => setPhone(e.target.value)} />
            </div>
            {canGrantCredits && (
              <div className={styles.field}>
                <label htmlFor="cu-credits">初始配额积分</label>
                <input id="cu-credits" type="number" min={0} max={1000000} className={styles.input} value={initialCredits} onChange={(e) => setInitialCredits(Number(e.target.value))} />
              </div>
            )}
            <div className={`${styles.field} ${styles.fieldFull}`}>
              <label htmlFor="cu-pw">初始强密码（至少 12 位）</label>
              <div className={styles.actions}>
                <input id="cu-pw" className={styles.input} style={{ flex: 1 }} required minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} />
                <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => setPassword(generateStrongPassword())}>重新生成</button>
                <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => { void navigator.clipboard?.writeText(password); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
                  {copied ? <Check size={13} /> : <Copy size={13} />}{copied ? "已复制" : "复制"}
                </button>
              </div>
            </div>
            <div className={`${styles.field} ${styles.fieldFull}`}>
              <label>岗位角色</label>
              <div className={styles.checkGrid}>
                {roles.map((r) => {
                  const checked = selectedRoleIds.includes(r.id);
                  return (
                    <label key={r.id} className={`${styles.checkItem} ${checked ? styles.checkItemChecked : ""}`}>
                      <input type="checkbox" checked={checked} onChange={() => toggleRole(r.id)} />
                      {r.roleName}
                    </label>
                  );
                })}
              </div>
            </div>
            <label className={`${styles.checkItem} ${styles.fieldFull} ${whitelistExempt ? styles.checkItemChecked : ""}`}>
              <input type="checkbox" checked={whitelistExempt} onChange={(e) => setWhitelistExempt(e.target.checked)} />
              加入白名单保护（钉钉同步时不会被自动离职停用，适用于外部协作或系统账号）
            </label>
          </div>
        </div>
        <div className={styles.modalFooter}>
          <button type="button" className={styles.btn} onClick={onClose}>取消</button>
          <button type="submit" className={styles.btnPrimary} disabled={saving || !identifier.trim()}>
            {saving && <Loader2 size={14} className="animate-spin" />}确认新增
          </button>
        </div>
      </form>
    </div>
  );
}

function EditEmployeeModal({
  user,
  departments,
  roles,
  onClose,
  onSaved,
}: {
  user: OrgDirectoryUser;
  departments: OrgDepartment[];
  roles: RbacRole[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [flowerName, setFlowerName] = useState(user.flowerName);
  const [realName, setRealName] = useState(user.realName);
  const [jobTitle, setJobTitle] = useState(user.jobTitle);
  const [phone, setPhone] = useState(user.phone);
  const [deptId, setDeptId] = useState(user.deptId || "");
  const [managerEmail, setManagerEmail] = useState(user.managerEmail || "");
  const [roleIds, setRoleIds] = useState<string[]>(user.roleIds);
  const [whitelistExempt, setWhitelistExempt] = useState(user.whitelistExempt);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  const toggleRole = (id: string) => {
    setRoleIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErr("");
    try {
      await orgApi(`/api/admin/org-rbac/users/${encodeURIComponent(user.email)}`, {
        method: "PATCH",
        body: JSON.stringify({
          action: "update",
          name: flowerName.trim() || user.name,
          flowerName: flowerName.trim(),
          realName: realName.trim(),
          jobTitle: jobTitle.trim(),
          phone: phone.trim(),
          deptId: deptId || null,
          managerEmail: managerEmail.trim() || null,
          clearManager: !managerEmail.trim(),
          roleIds,
          whitelistExempt,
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
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className={styles.modal} role="dialog" aria-modal="true" aria-label="编辑员工档案" onSubmit={(e) => void submit(e)}>
        <div className={styles.modalHeader}>
          <h3>编辑员工 · {user.flowerName}</h3>
          <button type="button" className={styles.iconBtn} onClick={onClose} aria-label="关闭"><X size={16} /></button>
        </div>
        <div className={styles.modalBody}>
          {err && <div className={styles.bannerDanger} role="alert">{err}</div>}
          <div className={styles.formGrid}>
            <div className={styles.field}>
              <label htmlFor="eu-flower">展示花名</label>
              <input id="eu-flower" className={styles.input} value={flowerName} onChange={(e) => setFlowerName(e.target.value)} />
            </div>
            <div className={styles.field}>
              <label htmlFor="eu-real">真实姓名</label>
              <input id="eu-real" className={styles.input} value={realName} onChange={(e) => setRealName(e.target.value)} />
            </div>
            <div className={styles.field}>
              <label htmlFor="eu-dept">所属部门</label>
              <select id="eu-dept" className={styles.select} value={deptId} onChange={(e) => setDeptId(e.target.value)}>
                <option value="">未分组</option>
                {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </div>
            <div className={styles.field}>
              <label htmlFor="eu-title">岗位 / 职位</label>
              <input id="eu-title" className={styles.input} value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} />
            </div>
            <div className={styles.field}>
              <label htmlFor="eu-mgr">直属上级账号</label>
              <input id="eu-mgr" className={styles.input} value={managerEmail} onChange={(e) => setManagerEmail(e.target.value)} placeholder="留空表示顶级/无上级" />
            </div>
            <div className={styles.field}>
              <label htmlFor="eu-phone">手机号</label>
              <input id="eu-phone" className={styles.input} value={phone} onChange={(e) => setPhone(e.target.value)} />
            </div>
            <div className={`${styles.field} ${styles.fieldFull}`}>
              <label>岗位角色</label>
              <div className={styles.checkGrid}>
                {roles.map((r) => {
                  const checked = roleIds.includes(r.id);
                  return (
                    <label key={r.id} className={`${styles.checkItem} ${checked ? styles.checkItemChecked : ""}`}>
                      <input type="checkbox" checked={checked} onChange={() => toggleRole(r.id)} />
                      {r.roleName}
                    </label>
                  );
                })}
              </div>
            </div>
            <label className={`${styles.checkItem} ${styles.fieldFull} ${whitelistExempt ? styles.checkItemChecked : ""}`}>
              <input type="checkbox" checked={whitelistExempt} onChange={(e) => setWhitelistExempt(e.target.checked)} />
              白名单豁免保护（不参与钉钉离职自动停用）
            </label>
          </div>
        </div>
        <div className={styles.modalFooter}>
          <button type="button" className={styles.btn} onClick={onClose}>取消</button>
          <button type="submit" className={styles.btnPrimary} disabled={saving}>
            {saving && <Loader2 size={14} className="animate-spin" />}保存更改
          </button>
        </div>
      </form>
    </div>
  );
}

function ApproveEmployeeModal({
  user,
  departments,
  roles,
  canGrantCredits,
  onClose,
  onSaved,
}: {
  user: OrgDepartment extends never ? never : OrgDirectoryUser;
  departments: OrgDepartment[];
  roles: RbacRole[];
  canGrantCredits: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [roleIds, setRoleIds] = useState<string[]>(() => {
    if (user.roleIds.length > 0) return user.roleIds;
    const op = roles.find((r) => r.roleKey === "operator");
    return op ? [op.id] : [];
  });
  const [deptId, setDeptId] = useState(user.deptId || "");
  const [password, setPassword] = useState(() => generateStrongPassword());
  const [copied, setCopied] = useState(false);
  const [initialCredits, setInitialCredits] = useState(0);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  const toggleRole = (id: string) => {
    setRoleIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErr("");
    try {
      await orgApi(`/api/admin/org-rbac/users/${encodeURIComponent(user.email)}`, {
        method: "PATCH",
        body: JSON.stringify({
          action: "approve",
          roleIds,
          password,
          deptId: deptId || null,
          initialCredits: Number(initialCredits) || 0,
        }),
      });
      onSaved();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "审核启用失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className={styles.modal} role="dialog" aria-modal="true" aria-label="审核启用新人账号" onSubmit={(e) => void submit(e)}>
        <div className={styles.modalHeader}>
          <h3>审核启用 · {user.flowerName}</h3>
          <button type="button" className={styles.iconBtn} onClick={onClose} aria-label="关闭"><X size={16} /></button>
        </div>
        <div className={styles.modalBody}>
          {err && <div className={styles.bannerDanger} role="alert">{err}</div>}
          <div className={styles.bannerWarn}>
            <span>钉钉同步新入职账号默认停用且无可用密码，需分配岗位角色并设置独立强密码后方可登录。</span>
          </div>
          <div className={styles.formGrid}>
            <div className={styles.field}>
              <label htmlFor="ap-dept">所属部门</label>
              <select id="ap-dept" className={styles.select} value={deptId} onChange={(e) => setDeptId(e.target.value)}>
                <option value="">保持现有部门</option>
                {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </div>
            {canGrantCredits && (
              <div className={styles.field}>
                <label htmlFor="ap-credits">开通配额积分（可选）</label>
                <input id="ap-credits" type="number" min={0} max={1000000} className={styles.input} value={initialCredits} onChange={(e) => setInitialCredits(Number(e.target.value))} />
              </div>
            )}
            <div className={`${styles.field} ${styles.fieldFull}`}>
              <label htmlFor="ap-pw">初始登录密码（至少 12 位）</label>
              <div className={styles.actions}>
                <input id="ap-pw" className={styles.input} style={{ flex: 1 }} required minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} />
                <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => setPassword(generateStrongPassword())}>换一个</button>
                <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => { void navigator.clipboard?.writeText(password); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
                  {copied ? <Check size={13} /> : <Copy size={13} />}{copied ? "已复制" : "复制"}
                </button>
              </div>
            </div>
            <div className={`${styles.field} ${styles.fieldFull}`}>
              <label>分配岗位角色（必选）</label>
              <div className={styles.checkGrid}>
                {roles.map((r) => {
                  const checked = roleIds.includes(r.id);
                  return (
                    <label key={r.id} className={`${styles.checkItem} ${checked ? styles.checkItemChecked : ""}`}>
                      <input type="checkbox" checked={checked} onChange={() => toggleRole(r.id)} />
                      {r.roleName}
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
        <div className={styles.modalFooter}>
          <button type="button" className={styles.btn} onClick={onClose}>取消</button>
          <button type="submit" className={styles.btnPrimary} disabled={saving || roleIds.length === 0}>
            {saving && <Loader2 size={14} className="animate-spin" />}审核通过并启用
          </button>
        </div>
      </form>
    </div>
  );
}

function ResetPasswordModal({
  user,
  onClose,
  onSaved,
}: {
  user: OrgDirectoryUser;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [password, setPassword] = useState(() => generateStrongPassword());
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErr("");
    try {
      await orgApi(`/api/admin/org-rbac/users/${encodeURIComponent(user.email)}`, {
        method: "PATCH",
        body: JSON.stringify({ action: "reset-password", password }),
      });
      onSaved();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "重置失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className={styles.modal} role="dialog" aria-modal="true" aria-label="重置登录密码" onSubmit={(e) => void submit(e)}>
        <div className={styles.modalHeader}>
          <h3>重置密码 · {user.flowerName}</h3>
          <button type="button" className={styles.iconBtn} onClick={onClose} aria-label="关闭"><X size={16} /></button>
        </div>
        <div className={styles.modalBody}>
          {err && <div className={styles.bannerDanger} role="alert">{err}</div>}
          <div className={styles.field}>
            <label htmlFor="rp-pw">新密码（至少 12 位，重置后将立即踢下旧会话）</label>
            <div className={styles.actions}>
              <input id="rp-pw" className={styles.input} style={{ flex: 1 }} required minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} />
              <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => setPassword(generateStrongPassword())}>重新生成</button>
              <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => { void navigator.clipboard?.writeText(password); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
                {copied ? <Check size={13} /> : <Copy size={13} />}{copied ? "已复制" : "复制"}
              </button>
            </div>
          </div>
        </div>
        <div className={styles.modalFooter}>
          <button type="button" className={styles.btn} onClick={onClose}>取消</button>
          <button type="submit" className={styles.btnPrimary} disabled={saving || password.length < 12}>
            {saving && <Loader2 size={14} className="animate-spin" />}确认重置
          </button>
        </div>
      </form>
    </div>
  );
}
