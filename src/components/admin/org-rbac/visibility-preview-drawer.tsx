"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight, Eye, Loader2, ShieldCheck, SlidersHorizontal, X } from "lucide-react";
import { ACCESS_FEATURES } from "@/lib/feature-access/catalog";
import type { VisibilityPreview } from "@/lib/org-rbac/contracts";
import { formatShortTime, orgApi } from "./api";
import styles from "./org-rbac.module.css";

type Props = {
  email: string | null;
  onClose: () => void;
  onConfigure?: (email: string) => void;
};

export function VisibilityPreviewDrawer({ email, onClose, onConfigure }: Props) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [data, setData] = useState<VisibilityPreview | null>(null);
  const [showAllFeatures, setShowAllFeatures] = useState(false);

  useEffect(() => {
    if (!email) {
      setData(null);
      return;
    }
    let active = true;
    setLoading(true);
    setError("");
    setShowAllFeatures(false);
    void orgApi<VisibilityPreview>(`/api/admin/org-rbac/preview/${encodeURIComponent(email)}`)
      .then((res) => { if (active) setData(res); })
      .catch((e) => { if (active) setError(e instanceof Error ? e.message : "预览加载失败"); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [email]);

  useEffect(() => {
    if (!email) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [email, onClose]);

  if (!email) return null;

  const featureMap = new Map(ACCESS_FEATURES.map((f) => [f.id, f]));
  const allowedFeatureObjs = (data?.effectiveFeatures.allowed || [])
    .map((id) => featureMap.get(id))
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  return (
    <div className={styles.drawerOverlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className={styles.drawer} role="dialog" aria-modal="true" aria-label="员工可见范围预览">
        <div className={styles.modalHeader}>
          <div className={styles.badgeRow}>
            <Eye size={16} />
            <h3>员工权限与可见范围预览（只读）</h3>
          </div>
          <button type="button" className={styles.iconBtn} aria-label="关闭预览" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className={styles.modalBody}>
          {loading && (
            <div className={styles.empty}>
              <Loader2 size={20} className="animate-spin" />
              <span>正在计算生效权限…</span>
            </div>
          )}

          {error && <div className={styles.bannerDanger} role="alert">{error}</div>}

          {!loading && data && (
            <>
              <div className={styles.groupBox} style={{ background: "#fff" }}>
                <div className={styles.personCell}>
                  <span className={styles.avatar}>
                    {data.subject.avatarUrl ? (
                      <img src={data.subject.avatarUrl} alt="" />
                    ) : (
                      (data.subject.flowerName || data.subject.name || "?").slice(0, 1)
                    )}
                  </span>
                  <div className={styles.personMeta}>
                    <div className={styles.personNameRow}>
                      <span className={styles.personName}>{data.subject.flowerName}</span>
                      {data.subject.realName && data.subject.realName !== data.subject.flowerName && (
                        <span className={styles.muted}>({data.subject.realName})</span>
                      )}
                      {data.subject.banned ? (
                        <span className={styles.badgeDanger}>
                          {data.subject.reviewStatus === "pending_review" ? "待审停用" : "已停用"}
                        </span>
                      ) : (
                        <span className={styles.badgeSuccess}>在职正常</span>
                      )}
                    </div>
                    <span className={styles.muted}>
                      {data.subject.deptName}
                      {data.subject.jobTitle ? ` · ${data.subject.jobTitle}` : ""} · {data.subject.email}
                    </span>
                  </div>
                </div>
                <div className={styles.badgeRow}>
                  {data.subject.roleNames.map((rn) => (
                    <span key={rn} className={styles.badgeAccent}>{rn}</span>
                  ))}
                  <span className={styles.badgeBlue}>数据范围：{data.subject.dataScopeLabel}</span>
                </div>
              </div>

              <div className={styles.statCards}>
                <div className={styles.statCard}>
                  <span>可见人员</span>
                  <strong>{data.allData ? "全公司" : `${data.visibleMemberCount} 人`}</strong>
                </div>
                <div className={styles.statCard}>
                  <span>后台菜单</span>
                  <strong>{data.effectiveAdminMenus.length} 项</strong>
                </div>
                <div className={styles.statCard}>
                  <span>创作功能</span>
                  <strong>{data.effectiveFeatures.allowed.length}/{data.effectiveFeatures.totalCount}</strong>
                </div>
                <div className={styles.statCard}>
                  <span>汇报下属</span>
                  <strong>{data.subordinates.length} 人</strong>
                </div>
              </div>

              {/* Policy Mode Breakdown */}
              <div className={styles.groupBox}>
                <div className={styles.groupBoxHeader}>
                  <strong>当前策略模式</strong>
                  {data.policy.updatedAt && (
                    <span className={styles.muted}>
                      {data.policy.assignedByName || data.policy.assignedBy} 更新于 {formatShortTime(data.policy.updatedAt)}
                    </span>
                  )}
                </div>
                <div className={styles.badgeRow}>
                  <span className={data.policy.dataMode === "ASSIGNED_ONLY" ? styles.badgeWarn : styles.badge}>
                    数据：{data.policy.dataMode === "ASSIGNED_ONLY" ? "仅主管分配" : "继承角色与汇报树"}
                  </span>
                  <span className={data.policy.adminMenuMode === "ASSIGNED_ONLY" ? styles.badgeWarn : styles.badge}>
                    后台菜单：{data.policy.adminMenuMode === "ASSIGNED_ONLY" ? "仅主管分配" : "继承角色"}
                  </span>
                  <span className={data.policy.featureMode === "ASSIGNED_ONLY" ? styles.badgeWarn : styles.badge}>
                    创作功能：{data.policy.featureMode === "ASSIGNED_ONLY" ? "仅主管分配" : "继承角色"}
                  </span>
                </div>
                {data.policy.remark && <span className={styles.muted}>备注：{data.policy.remark}</span>}
              </div>

              {/* Reporting Chain */}
              <div className={styles.field}>
                <label>汇报链路</label>
                <div className={styles.chainRow}>
                  {data.reportingChain.length === 0 ? (
                    <span className={styles.muted}>未配置汇报关系</span>
                  ) : (
                    data.reportingChain.map((node, idx) => (
                      <span key={node.email} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        {idx > 0 && <ChevronRight size={13} className={styles.muted} />}
                        <span className={node.email === data.subject.email ? styles.badgeAccent : styles.badge}>
                          {node.flowerName}
                        </span>
                      </span>
                    ))
                  )}
                </div>
              </div>

              {/* Effective Admin Menus */}
              <div className={styles.groupBox}>
                <div className={styles.groupBoxHeader}>
                  <strong>生效的后台管理模块 ({data.effectiveAdminMenus.length})</strong>
                </div>
                {data.effectiveAdminMenus.length === 0 ? (
                  <span className={styles.muted}>无后台模块权限（仅可使用前台创作工作台）</span>
                ) : (
                  <div className={styles.badgeRow}>
                    {data.effectiveAdminMenus.map((m) => (
                      <span key={m.id} className={styles.badgeAccent}>{m.label}</span>
                    ))}
                  </div>
                )}
              </div>

              {/* Effective Frontend Creative Features */}
              <div className={styles.groupBox}>
                <div className={styles.groupBoxHeader}>
                  <strong>
                    前台创作功能 ({data.effectiveFeatures.mode === "default" ? "全量开放" : `白名单 ${data.effectiveFeatures.allowed.length} 项`})
                  </strong>
                  <button type="button" className={`${styles.btnGhost} ${styles.btnSm}`} onClick={() => setShowAllFeatures((v) => !v)}>
                    {showAllFeatures ? "收起" : "展开明细"}
                  </button>
                </div>
                {showAllFeatures && (
                  <div className={styles.badgeRow}>
                    {allowedFeatureObjs.map((f) => (
                      <span key={f.id} className={styles.badge}>{f.label}</span>
                    ))}
                    {allowedFeatureObjs.length === 0 && <span className={styles.muted}>无可用前台创作功能</span>}
                  </div>
                )}
              </div>

              {/* Extra Data Scopes */}
              {data.extraScopes.length > 0 && (
                <div className={styles.groupBox}>
                  <div className={styles.groupBoxHeader}>
                    <strong>额外协作数据授权 ({data.extraScopes.length})</strong>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {data.extraScopes.map((s) => (
                      <div key={s.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <span>
                          <span className={styles.badgeBlue} style={{ marginRight: 6 }}>{s.scopeType === "DEPT" ? "部门" : "人员"}</span>
                          {s.targetLabel}
                          <span className={styles.muted}> · {s.roleInScope}</span>
                        </span>
                        <span className={s.expired ? styles.badgeDanger : styles.muted}>
                          {s.expired ? "已过期" : s.effectiveTo ? `至 ${s.effectiveTo}` : "长期"}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Subordinates */}
              {data.subordinates.length > 0 && (
                <div className={styles.groupBox}>
                  <div className={styles.groupBoxHeader}>
                    <strong>名下汇报下属 ({data.subordinates.length})</strong>
                  </div>
                  <div className={styles.badgeRow}>
                    {data.subordinates.slice(0, 30).map((s) => (
                      <span key={s.email} className={s.direct ? styles.badgeBlue : styles.badge}>
                        {s.flowerName}{s.direct ? " · 直属" : ""}
                      </span>
                    ))}
                    {data.subordinates.length > 30 && (
                      <span className={styles.muted}>等共 {data.subordinates.length} 人</span>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className={styles.modalFooter}>
          <span className={styles.muted} style={{ marginRight: "auto", display: "inline-flex", alignItems: "center", gap: 5 }}>
            <ShieldCheck size={14} />只读视图，不切换登录态
          </span>
          {data?.canManage && (
            onConfigure ? (
              <button
                type="button"
                className={styles.btnPrimary}
                onClick={() => {
                  const target = data.subject.email;
                  onClose();
                  onConfigure(target);
                }}
              >
                <SlidersHorizontal size={14} />配置可见范围
              </button>
            ) : (
              <Link
                className={styles.btnPrimary}
                href={`/admin/org/permissions?configure=${encodeURIComponent(data.subject.email)}`}
                onClick={onClose}
              >
                <SlidersHorizontal size={14} />配置可见范围
              </Link>
            )
          )}
          <button type="button" className={styles.btn} onClick={onClose}>关闭</button>
        </div>
      </aside>
    </div>
  );
}
