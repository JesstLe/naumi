"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Eye,
  GitBranch,
  Loader2,
  RefreshCw,
  Search,
  UserCog,
  X,
} from "lucide-react";
import type { OrgDepartment, ReportingTreeNode } from "@/lib/org-rbac/contracts";
import { orgApi } from "./api";
import { DingTalkSyncControls } from "./dingtalk-sync-bar";
import { VisibilityPreviewDrawer } from "./visibility-preview-drawer";
import styles from "./org-rbac.module.css";

type ReportingTreeResponse = {
  roots: ReportingTreeNode[];
  unassigned: ReportingTreeNode[];
  stats: { totalActive: number; linkedCount: number; dingSyncedCount: number; unassignedCount: number };
};

type MeInfo = { isBossOrSuper: boolean; isSuperAdmin: boolean };

function collectAllEmails(nodes: ReportingTreeNode[], out: Set<string> = new Set()): Set<string> {
  for (const n of nodes) {
    out.add(n.email);
    collectAllEmails(n.children, out);
  }
  return out;
}

function flattenNodes(nodes: ReportingTreeNode[], out: ReportingTreeNode[] = []): ReportingTreeNode[] {
  for (const n of nodes) {
    out.push(n);
    flattenNodes(n.children, out);
  }
  return out;
}

function filterTree(nodes: ReportingTreeNode[], kw: string, deptId: string): ReportingTreeNode[] {
  const result: ReportingTreeNode[] = [];
  for (const node of nodes) {
    const filteredChildren = filterTree(node.children, kw, deptId);
    const matchesKw = !kw || `${node.flowerName} ${node.realName} ${node.email} ${node.deptName} ${node.jobTitle}`.toLowerCase().includes(kw);
    const matchesDept = !deptId || node.deptId === deptId;
    if ((matchesKw && matchesDept) || filteredChildren.length > 0) {
      result.push({ ...node, children: filteredChildren });
    }
  }
  return result;
}

export function OrgReportingTree() {
  const [me, setMe] = useState<MeInfo | null>(null);
  const [data, setData] = useState<ReportingTreeResponse | null>(null);
  const [depts, setDepts] = useState<OrgDepartment[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [keyword, setKeyword] = useState("");
  const [deptId, setDeptId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [previewEmail, setPreviewEmail] = useState<string | null>(null);
  const [reassignTarget, setReassignTarget] = useState<ReportingTreeNode | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [meRes, treeRes, deptRes] = await Promise.all([
        orgApi<MeInfo>("/api/admin/org-rbac/me"),
        orgApi<ReportingTreeResponse>("/api/admin/org-rbac/reporting-tree"),
        orgApi<{ flat: OrgDepartment[] }>("/api/admin/org-rbac/departments"),
      ]);
      setMe(meRes);
      setData(treeRes);
      setDepts(deptRes.flat);
      // Expand top 2 levels by default for immediate readability
      setExpanded((prev) => {
        if (prev.size > 0) return prev;
        const init = new Set<string>();
        for (const r of treeRes.roots) {
          init.add(r.email);
          for (const c of r.children) init.add(c.email);
        }
        return init;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载汇报关系树失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadData(); }, [loadData]);

  const kw = keyword.trim().toLowerCase();
  const visibleRoots = useMemo(() => (data ? filterTree(data.roots, kw, deptId) : []), [data, kw, deptId]);
  const visibleUnassigned = useMemo(() => {
    if (!data) return [];
    return data.unassigned.filter((u) => {
      const matchesKw = !kw || `${u.flowerName} ${u.realName} ${u.email} ${u.deptName} ${u.jobTitle}`.toLowerCase().includes(kw);
      const matchesDept = !deptId || u.deptId === deptId;
      return matchesKw && matchesDept;
    });
  }, [data, kw, deptId]);

  const allActivePeople = useMemo(() => {
    if (!data) return [];
    return [...flattenNodes(data.roots), ...data.unassigned].sort((a, b) => a.flowerName.localeCompare(b.flowerName, "zh-CN"));
  }, [data]);

  const canWrite = Boolean(me?.isBossOrSuper);

  const toggleNode = (email: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(email)) next.delete(email);
      else next.add(email);
      return next;
    });
  };

  const expandAll = () => { if (data) setExpanded(collectAllEmails(data.roots)); };
  const collapseAll = () => setExpanded(new Set());

  const flatRows = useMemo(() => {
    const out: { node: ReportingTreeNode; depth: number }[] = [];
    const walk = (nodes: ReportingTreeNode[], depth: number) => {
      for (const node of nodes) {
        out.push({ node, depth });
        if (node.children.length > 0 && (kw || deptId || expanded.has(node.email))) {
          walk(node.children, depth + 1);
        }
      }
    };
    walk(visibleRoots, 0);
    return out;
  }, [visibleRoots, expanded, kw, deptId]);

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div className={styles.headerTitleWrap}>
          <h1>全员汇报关系树</h1>
          <div className={styles.kpiRow}>
            <span className={styles.kpiPill}>在职总人数 <strong>{data?.stats.totalActive ?? "—"}</strong></span>
            <span className={`${styles.kpiPill} ${styles.kpiPillSuccess}`}>已接入汇报树 <strong>{data?.stats.linkedCount ?? "—"}</strong></span>
            <span className={styles.kpiPill}>钉钉同步上级 <strong>{data?.stats.dingSyncedCount ?? "—"}</strong></span>
            <span className={`${styles.kpiPill} ${(data?.stats.unassignedCount || 0) > 0 ? styles.kpiPillWarn : ""}`}>
              待补齐汇报关系 <strong>{data?.stats.unassignedCount ?? "—"}</strong>
            </span>
          </div>
        </div>
        <div className={styles.actions}>
          <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={expandAll}>
            <ChevronsUpDown size={13} />全部展开
          </button>
          <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={collapseAll}>
            <ChevronsDownUp size={13} />全部折叠
          </button>
        </div>
      </div>

      <DingTalkSyncControls
        canTrigger={canWrite}
        canConfigure={false}
        compact
        onSyncCompleted={() => {
          setNotice("已从钉钉刷新组织汇报关系树");
          void loadData();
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
          <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => void loadData()}>重试</button>
        </div>
      )}

      {/* Main Reporting Tree */}
      <section className={styles.card}>
        <div className={styles.toolbar}>
          <div className={styles.filterGroup}>
            <div className={styles.searchWrap}>
              <Search size={14} />
              <input
                className={styles.input}
                aria-label="搜索汇报树成员"
                placeholder="搜索花名 / 姓名 / 职位 / 部门"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
              />
            </div>
            <select className={styles.select} aria-label="按部门筛选" value={deptId} onChange={(e) => setDeptId(e.target.value)}>
              <option value="">全部部门</option>
              {depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
          <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => void loadData()}>
            <RefreshCw size={13} />刷新
          </button>
        </div>

        {loading && !data ? (
          <div className={styles.empty}><Loader2 size={18} className="animate-spin" /><span>加载汇报关系树中…</span></div>
        ) : flatRows.length === 0 ? (
          <div className={styles.empty}>
            <GitBranch size={24} />
            <span>暂无已建立上下级关系的汇报树节点，可在下方「待补齐」列表中指定直属上级或同步钉钉。</span>
          </div>
        ) : (
          <div>
            {flatRows.map(({ node, depth }) => {
              const hasKids = node.children.length > 0;
              const isOpen = Boolean(kw || deptId || expanded.has(node.email));
              return (
                <div key={node.email} className={styles.treeRow} style={{ paddingLeft: 14 + Math.min(depth, 8) * 24 }}>
                  <div className={styles.treeLeft}>
                    {hasKids ? (
                      <button
                        type="button"
                        className={styles.treeToggle}
                        aria-label={isOpen ? "收起下属" : "展开下属"}
                        onClick={() => toggleNode(node.email)}
                      >
                        {isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                      </button>
                    ) : (
                      <span className={styles.treeSpacer} />
                    )}
                    <span className={styles.avatar}>
                      {node.avatarUrl ? <img src={node.avatarUrl} alt="" /> : (node.flowerName || node.name).slice(0, 1)}
                    </span>
                    <div className={styles.personMeta}>
                      <div className={styles.personNameRow}>
                        <span className={styles.personName}>{node.flowerName}</span>
                        {node.realName && node.realName !== node.flowerName && <span className={styles.muted}>({node.realName})</span>}
                        <span className={styles.badge}>{node.deptName}</span>
                        {node.jobTitle && <span className={styles.muted}>{node.jobTitle}</span>}
                        {node.roleNames.map((rn) => <span key={rn} className={styles.badgeAccent}>{rn}</span>)}
                        {node.dingManagerLinked && <span className={styles.badgeBlue}>钉钉同步</span>}
                      </div>
                    </div>
                  </div>
                  <div className={styles.rowActions}>
                    {node.teamSize > 1 && (
                      <span className={styles.badgeSuccess}>直属 {node.directCount} · 团队 {node.teamSize}</span>
                    )}
                    <button type="button" className={`${styles.btnGhost} ${styles.btnSm}`} onClick={() => setPreviewEmail(node.email)}>
                      <Eye size={13} />预览
                    </button>
                    {canWrite && (
                      <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => setReassignTarget(node)}>
                        <UserCog size={13} />调整上级
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Unassigned Active Members */}
      {visibleUnassigned.length > 0 && (
        <section className={styles.card}>
          <div className={styles.toolbar}>
            <strong style={{ fontSize: 13 }}>待补齐汇报关系的在职人员 ({visibleUnassigned.length})</strong>
          </div>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>员工</th>
                  <th>部门 / 岗位</th>
                  <th>岗位角色</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleUnassigned.map((u) => (
                  <tr key={u.email}>
                    <td>
                      <div className={styles.personCell}>
                        <span className={styles.avatar}>{(u.flowerName || u.name).slice(0, 1)}</span>
                        <div className={styles.personMeta}>
                          <span className={styles.personName}>{u.flowerName}</span>
                          <span className={styles.muted}>{u.email}</span>
                        </div>
                      </div>
                    </td>
                    <td>{u.deptName} {u.jobTitle && `· ${u.jobTitle}`}</td>
                    <td>
                      <div className={styles.badgeRow}>
                        {u.roleNames.length ? u.roleNames.map((rn) => <span key={rn} className={styles.badgeAccent}>{rn}</span>) : <span className={styles.muted}>未分配</span>}
                      </div>
                    </td>
                    <td>
                      <div className={styles.rowActions}>
                        <button type="button" className={`${styles.btnGhost} ${styles.btnSm}`} onClick={() => setPreviewEmail(u.email)}>
                          <Eye size={13} />预览
                        </button>
                        {canWrite && (
                          <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => setReassignTarget(u)}>
                            <UserCog size={13} />指定直属上级
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <VisibilityPreviewDrawer email={previewEmail} onClose={() => setPreviewEmail(null)} />

      {reassignTarget && (
        <ReassignManagerModal
          target={reassignTarget}
          candidates={allActivePeople.filter((p) => p.email !== reassignTarget.email)}
          onClose={() => setReassignTarget(null)}
          onSaved={() => {
            const label = reassignTarget.flowerName;
            setReassignTarget(null);
            setNotice(`已更新「${label}」的直属上级并重建汇报链路`);
            void loadData();
          }}
        />
      )}
    </div>
  );
}

function ReassignManagerModal({
  target,
  candidates,
  onClose,
  onSaved,
}: {
  target: ReportingTreeNode;
  candidates: ReportingTreeNode[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [managerEmail, setManagerEmail] = useState(target.managerEmail || "");
  const [filter, setFilter] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  const filtered = useMemo(() => {
    const kw = filter.trim().toLowerCase();
    if (!kw) return candidates;
    return candidates.filter((c) => `${c.flowerName} ${c.realName} ${c.deptName} ${c.email}`.toLowerCase().includes(kw));
  }, [candidates, filter]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErr("");
    try {
      await orgApi(`/api/admin/org-rbac/users/${encodeURIComponent(target.email)}`, {
        method: "PATCH",
        body: JSON.stringify({
          action: "manager",
          managerEmail: managerEmail || null,
          reason: managerEmail ? `调整直属上级为 ${managerEmail}` : "清空直属上级（设为顶层）",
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
      <form className={styles.modal} role="dialog" aria-modal="true" aria-label={`调整 ${target.flowerName} 直属上级`} onSubmit={(e) => void submit(e)}>
        <div className={styles.modalHeader}>
          <h3>调整直属上级 · {target.flowerName}</h3>
          <button type="button" className={styles.iconBtn} onClick={onClose} aria-label="关闭"><X size={16} /></button>
        </div>
        <div className={styles.modalBody}>
          {err && <div className={styles.bannerDanger} role="alert">{err}</div>}
          <div className={styles.field}>
            <label htmlFor="rm-filter">筛选候选上级</label>
            <input id="rm-filter" className={styles.input} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="输入花名、部门或账号筛选…" />
          </div>
          <div className={styles.field}>
            <label htmlFor="rm-select">直属上级</label>
            <select id="rm-select" className={styles.select} value={managerEmail} onChange={(e) => setManagerEmail(e.target.value)}>
              <option value="">设为顶层（无直属上级）</option>
              {filtered.map((c) => (
                <option key={c.email} value={c.email}>
                  {c.flowerName} · {c.deptName}{c.jobTitle ? ` (${c.jobTitle})` : ""}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className={styles.modalFooter}>
          <button type="button" className={styles.btn} onClick={onClose}>取消</button>
          <button type="submit" className={styles.btnPrimary} disabled={saving}>
            {saving && <Loader2 size={14} className="animate-spin" />}确认保存
          </button>
        </div>
      </form>
    </div>
  );
}
