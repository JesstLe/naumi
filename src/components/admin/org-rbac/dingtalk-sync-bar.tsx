"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, Settings2, X } from "lucide-react";
import type { DingTalkConfigPublic, DingTalkPreviewDiff, DingTalkSyncRun } from "@/lib/org-rbac/contracts";
import { formatShortTime, orgApi } from "./api";
import styles from "./org-rbac.module.css";

type SyncStatusResponse = {
  running: boolean;
  latestRun: DingTalkSyncRun | null;
  latestApplyRun?: DingTalkSyncRun | null;
  latestPreviewRun?: DingTalkSyncRun | null;
};

type Props = {
  canTrigger: boolean;
  canConfigure: boolean;
  onSyncCompleted?: () => void;
  compact?: boolean;
};

export function DingTalkSyncControls({ canTrigger, canConfigure, onSyncCompleted, compact = false }: Props) {
  const [status, setStatus] = useState<SyncStatusResponse | null>(null);
  const [busyMode, setBusyMode] = useState<"preview" | "apply" | null>(null);
  const [error, setError] = useState("");
  const [previewRun, setPreviewRun] = useState<DingTalkSyncRun | null>(null);
  const [previewTab, setPreviewTab] = useState<"bind" | "create" | "conflict" | "disable">("bind");
  const [configOpen, setConfigOpen] = useState(false);
  const [config, setConfig] = useState<DingTalkConfigPublic | null>(null);
  const [configSecret, setConfigSecret] = useState("");
  const [configSaving, setConfigSaving] = useState(false);
  const [configError, setConfigError] = useState("");
  const wasRunningRef = useRef(false);

  const pollStatus = useCallback(async () => {
    if (!canTrigger && !canConfigure) return;
    try {
      const data = await orgApi<SyncStatusResponse>("/api/admin/org-rbac/dingtalk/sync");
      setStatus(data);
      if (wasRunningRef.current && !data.running) {
        wasRunningRef.current = false;
        setBusyMode(null);
        if (data.latestRun?.mode === "preview" && data.latestRun.status === "success" && data.latestRun.previewDiff) {
          setPreviewRun(data.latestRun);
        }
        if (data.latestRun?.mode === "apply" && data.latestRun.status === "success") {
          onSyncCompleted?.();
        }
      }
      if (data.running) wasRunningRef.current = true;
    } catch {
      /* passive poll keeps previous state */
    }
  }, [canTrigger, canConfigure, onSyncCompleted]);

  useEffect(() => {
    void pollStatus();
  }, [pollStatus]);

  useEffect(() => {
    if (!status?.running) return;
    const timer = window.setInterval(() => {
      void pollStatus();
    }, 1200);
    return () => window.clearInterval(timer);
  }, [status?.running, pollStatus]);

  async function startSync(mode: "preview" | "apply") {
    if (busyMode || status?.running) return;
    setError("");
    setBusyMode(mode);
    try {
      const res = await orgApi<{ alreadyRunning: boolean; run: DingTalkSyncRun }>("/api/admin/org-rbac/dingtalk/sync", {
        method: "POST",
        body: JSON.stringify({ mode, async: true }),
      });
      wasRunningRef.current = res.run.status === "running";
      setStatus({ running: res.run.status === "running", latestRun: res.run });
      if (res.run.status !== "running") {
        setBusyMode(null);
        if (mode === "preview" && res.run.previewDiff) setPreviewRun(res.run);
        if (mode === "apply" && res.run.status === "success") onSyncCompleted?.();
      }
    } catch (e) {
      setBusyMode(null);
      setError(e instanceof Error ? e.message : "触发钉钉同步失败");
    }
  }

  async function openConfig() {
    setConfigError("");
    setConfigSecret("");
    setConfigOpen(true);
    try {
      const cfg = await orgApi<DingTalkConfigPublic>("/api/admin/org-rbac/dingtalk/config");
      setConfig(cfg);
    } catch (e) {
      setConfigError(e instanceof Error ? e.message : "读取钉钉配置失败");
    }
  }

  async function saveConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!config) return;
    setConfigSaving(true);
    setConfigError("");
    try {
      const res = await orgApi<{ ok: boolean; config: DingTalkConfigPublic }>("/api/admin/org-rbac/dingtalk/config", {
        method: "PUT",
        body: JSON.stringify({
          enabled: config.enabled,
          autoSyncEnabled: config.autoSyncEnabled,
          offboardingEnabled: config.offboardingEnabled,
          appKey: config.appKey,
          appSecret: configSecret.trim() || undefined,
          apiBase: config.apiBase,
          oapiBase: config.oapiBase,
          rootDeptId: config.rootDeptId,
          rootDeptName: config.rootDeptName,
          hrmFlowerFieldCode: config.hrmFlowerFieldCode,
        }),
      });
      setConfig(res.config);
      setConfigOpen(false);
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : "保存配置失败");
    } finally {
      setConfigSaving(false);
    }
  }

  const latest = status?.latestRun ?? null;
  const isRunning = Boolean(status?.running);
  const diff: DingTalkPreviewDiff | null = previewRun?.previewDiff ?? null;

  return (
    <>
      <div className={styles.actions}>
        {canTrigger && !compact && (
          <button
            type="button"
            className={styles.btn}
            disabled={isRunning || busyMode !== null}
            onClick={() => void startSync("preview")}
          >
            {busyMode === "preview" ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            同步预览
          </button>
        )}
        {canTrigger && (
          <button
            type="button"
            className={styles.btnPrimary}
            disabled={isRunning || busyMode !== null}
            onClick={() => void startSync("apply")}
          >
            {isRunning || busyMode === "apply" ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            {isRunning ? `同步中 ${latest?.percent ?? 0}%` : "立即同步钉钉"}
          </button>
        )}
        {canConfigure && !compact && (
          <button type="button" className={styles.btn} onClick={() => void openConfig()}>
            <Settings2 size={14} />
            钉钉配置
          </button>
        )}
      </div>

      {error && (
        <div className={styles.bannerDanger} role="alert" style={{ width: "100%" }}>
          <span>{error}</span>
          <button type="button" className={styles.iconBtn} aria-label="关闭错误提示" onClick={() => setError("")}>
            <X size={14} />
          </button>
        </div>
      )}

      {latest && (isRunning || latest.status === "failed" || (!compact && latest.summary)) && (
        <div
          className={
            latest.status === "failed"
              ? styles.bannerDanger
              : isRunning
                ? styles.banner
                : styles.bannerSuccess
          }
          style={{ width: "100%" }}
        >
          <div style={{ flex: 1, minWidth: 220 }}>
            <div className={styles.badgeRow}>
              {isRunning ? (
                <Loader2 size={15} className="animate-spin" />
              ) : latest.status === "failed" ? (
                <AlertTriangle size={15} />
              ) : (
                <CheckCircle2 size={15} />
              )}
              <strong>
                {latest.mode === "preview" ? "钉钉同步预览" : "钉钉组织同步"}
                {isRunning ? ` · ${latest.stageLabel}` : latest.status === "failed" ? " · 失败" : " · 已完成"}
              </strong>
              <span className={styles.muted}>
                {latest.triggerSource === "scheduled" ? "自动巡检" : "手动触发"} · {formatShortTime(latest.finishedAt || latest.startedAt)}
              </span>
            </div>
            {isRunning && (
              <div className={styles.progressTrack} role="progressbar" aria-valuenow={latest.percent} aria-valuemin={0} aria-valuemax={100}>
                <div className={styles.progressFill} style={{ width: `${Math.max(4, latest.percent)}%` }} />
              </div>
            )}
            {latest.status === "failed" && latest.error && (
              <div style={{ marginTop: 4 }}>{latest.error}</div>
            )}
            {!isRunning && latest.status === "success" && latest.summary && (
              <div className={styles.badgeRow} style={{ marginTop: 6 }}>
                <span className={styles.badge}>部门 {latest.summary.syncedDepts}</span>
                <span className={styles.badge}>在职 {latest.summary.fetchedUsers}</span>
                <span className={styles.badgeSuccess}>匹配已有 {latest.summary.matchedExisting}</span>
                {latest.summary.newlyCreatedPending > 0 && (
                  <span className={styles.badgeWarn}>待审新人 {latest.summary.newlyCreatedPending}</span>
                )}
                {latest.summary.conflictsCount > 0 && (
                  <span className={styles.badgeDanger}>待人工核对 {latest.summary.conflictsCount}</span>
                )}
                <span className={styles.badgeBlue}>花名 {latest.summary.syncedFlowerNames} · 汇报线 {latest.summary.syncedManagers}</span>
                {latest.summary.disabledOffboarded > 0 && (
                  <span className={styles.badgeWarn}>离职停用 {latest.summary.disabledOffboarded}</span>
                )}
                {latest.summary.offboardingAbortedReason && (
                  <span className={styles.badgeWarn}>{latest.summary.offboardingAbortedReason}</span>
                )}
                <span className={styles.muted}>耗时 {(latest.summary.costMs / 1000).toFixed(1)}s</span>
              </div>
            )}
          </div>
          {!isRunning && latest.mode === "preview" && latest.previewDiff && (
            <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => setPreviewRun(latest)}>
              查看预览差异
            </button>
          )}
        </div>
      )}

      {/* Dry-run Preview Diff Modal */}
      {previewRun && diff && (
        <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) setPreviewRun(null); }}>
          <div className={`${styles.modal} ${styles.modalWide}`} role="dialog" aria-modal="true" aria-label="钉钉同步预览差异">
            <div className={styles.modalHeader}>
              <h3>钉钉同步预览（Dry-Run，未写入数据库）</h3>
              <button type="button" className={styles.iconBtn} aria-label="关闭" onClick={() => setPreviewRun(null)}>
                <X size={16} />
              </button>
            </div>
            <div className={styles.modalBody}>
              <div className={styles.statCards}>
                <div className={styles.statCard}>
                  <span>匹配已有账号</span>
                  <strong>{diff.willBindExisting.length}</strong>
                </div>
                <div className={styles.statCard}>
                  <span>新增待审账号</span>
                  <strong>{diff.willCreatePending.length}</strong>
                </div>
                <div className={styles.statCard}>
                  <span>冲突需人工核对</span>
                  <strong>{diff.conflicts.length}</strong>
                </div>
                <div className={styles.statCard}>
                  <span>将停用离职账号</span>
                  <strong>{diff.willDisableOffboarded.length}</strong>
                </div>
              </div>

              {diff.offboardingAbortedReason && (
                <div className={styles.bannerWarn}>
                  <span>{diff.offboardingAbortedReason}（白名单豁免账号：{diff.whitelistProtectedCount} 个）</span>
                </div>
              )}

              <div className={styles.tabs}>
                <button type="button" className={`${styles.tabBtn} ${previewTab === "bind" ? styles.tabBtnActive : ""}`} onClick={() => setPreviewTab("bind")}>
                  匹配已有 ({diff.willBindExisting.length})
                </button>
                <button type="button" className={`${styles.tabBtn} ${previewTab === "create" ? styles.tabBtnActive : ""}`} onClick={() => setPreviewTab("create")}>
                  新增待审 ({diff.willCreatePending.length})
                </button>
                <button type="button" className={`${styles.tabBtn} ${previewTab === "conflict" ? styles.tabBtnActive : ""}`} onClick={() => setPreviewTab("conflict")}>
                  冲突核对 ({diff.conflicts.length})
                </button>
                <button type="button" className={`${styles.tabBtn} ${previewTab === "disable" ? styles.tabBtnActive : ""}`} onClick={() => setPreviewTab("disable")}>
                  离职停用 ({diff.willDisableOffboarded.length})
                </button>
              </div>

              <div className={styles.tableWrap}>
                {previewTab === "bind" && (
                  <table className={styles.table}>
                    <thead><tr><th>钉钉花名 / 姓名</th><th>部门</th><th>绑定目标账号</th><th>匹配依据</th></tr></thead>
                    <tbody>
                      {diff.willBindExisting.slice(0, 80).map((r) => (
                        <tr key={r.dingUserId}>
                          <td><strong>{r.flowerName || r.nickName}</strong> <span className={styles.muted}>{r.nickName}</span></td>
                          <td>{r.deptName || "—"}</td>
                          <td>{r.matchedEmail}</td>
                          <td><span className={styles.badgeSuccess}>{r.matchReason}</span></td>
                        </tr>
                      ))}
                      {diff.willBindExisting.length === 0 && <tr><td colSpan={4} className={styles.muted}>无匹配项</td></tr>}
                    </tbody>
                  </table>
                )}
                {previewTab === "create" && (
                  <table className={styles.table}>
                    <thead><tr><th>花名 / 姓名</th><th>部门 / 岗位</th><th>拟创建账号（默认待审停用）</th></tr></thead>
                    <tbody>
                      {diff.willCreatePending.slice(0, 80).map((r) => (
                        <tr key={r.dingUserId}>
                          <td><strong>{r.flowerName || r.nickName}</strong> <span className={styles.muted}>{r.nickName}</span></td>
                          <td>{r.deptName} {r.jobTitle && `· ${r.jobTitle}`}</td>
                          <td>{r.proposedEmail}</td>
                        </tr>
                      ))}
                      {diff.willCreatePending.length === 0 && <tr><td colSpan={3} className={styles.muted}>无新增待审人员</td></tr>}
                    </tbody>
                  </table>
                )}
                {previewTab === "conflict" && (
                  <table className={styles.table}>
                    <thead><tr><th>钉钉花名 / 姓名</th><th>部门</th><th>冲突原因</th><th>候选账号</th></tr></thead>
                    <tbody>
                      {diff.conflicts.map((r) => (
                        <tr key={r.dingUserId}>
                          <td><strong>{r.flowerName || r.nickName}</strong></td>
                          <td>{r.deptName}</td>
                          <td><span className={styles.badgeDanger}>{r.reason}</span></td>
                          <td>{r.candidates.join("、")}</td>
                        </tr>
                      ))}
                      {diff.conflicts.length === 0 && <tr><td colSpan={4} className={styles.muted}>无匹配冲突</td></tr>}
                    </tbody>
                  </table>
                )}
                {previewTab === "disable" && (
                  <table className={styles.table}>
                    <thead><tr><th>员工</th><th>账号</th><th>部门</th><th>钉钉 ID</th></tr></thead>
                    <tbody>
                      {diff.willDisableOffboarded.map((r) => (
                        <tr key={r.email}>
                          <td><strong>{r.name}</strong></td>
                          <td>{r.email}</td>
                          <td>{r.deptName || "—"}</td>
                          <td className={styles.muted}>{r.dingUserId}</td>
                        </tr>
                      ))}
                      {diff.willDisableOffboarded.length === 0 && <tr><td colSpan={4} className={styles.muted}>无离职停用项</td></tr>}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
            <div className={styles.modalFooter}>
              <button type="button" className={styles.btn} onClick={() => setPreviewRun(null)}>取消</button>
              <button
                type="button"
                className={styles.btnPrimary}
                onClick={() => {
                  setPreviewRun(null);
                  void startSync("apply");
                }}
              >
                确认执行同步
              </button>
            </div>
          </div>
        </div>
      )}

      {/* DingTalk Config Modal (SuperAdmin only) */}
      {configOpen && (
        <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) setConfigOpen(false); }}>
          <form className={styles.modal} role="dialog" aria-modal="true" aria-label="钉钉组织同步配置" onSubmit={(e) => void saveConfig(e)}>
            <div className={styles.modalHeader}>
              <h3>钉钉组织同步配置</h3>
              <button type="button" className={styles.iconBtn} aria-label="关闭" onClick={() => setConfigOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div className={styles.modalBody}>
              {configError && <div className={styles.bannerDanger} role="alert">{configError}</div>}
              {!config ? (
                <div className={styles.empty}><Loader2 size={18} className="animate-spin" /><span>加载配置中…</span></div>
              ) : (
                <div className={styles.formGrid}>
                  <label className={`${styles.checkItem} ${config.enabled ? styles.checkItemChecked : ""}`}>
                    <input type="checkbox" checked={config.enabled} onChange={(e) => setConfig({ ...config, enabled: e.target.checked })} />
                    启用钉钉同步
                  </label>
                  <label className={`${styles.checkItem} ${config.autoSyncEnabled ? styles.checkItemChecked : ""}`}>
                    <input type="checkbox" checked={config.autoSyncEnabled} onChange={(e) => setConfig({ ...config, autoSyncEnabled: e.target.checked })} />
                    每 2 小时自动同步
                  </label>
                  <label className={`${styles.checkItem} ${styles.fieldFull} ${config.offboardingEnabled ? styles.checkItemChecked : ""}`}>
                    <input type="checkbox" checked={config.offboardingEnabled} onChange={(e) => setConfig({ ...config, offboardingEnabled: e.target.checked })} />
                    启用离职自动停用（自动撤销旧会话，含 &gt;20% 骤降熔断保护）
                  </label>

                  <div className={styles.field}>
                    <label htmlFor="dt-app-key">AppKey / ClientId</label>
                    <input id="dt-app-key" className={styles.input} value={config.appKey} onChange={(e) => setConfig({ ...config, appKey: e.target.value })} placeholder="dingxxxxxxxx" />
                  </div>
                  <div className={styles.field}>
                    <label htmlFor="dt-app-secret">AppSecret（加密落库）</label>
                    <input
                      id="dt-app-secret"
                      type="password"
                      className={styles.input}
                      value={configSecret}
                      onChange={(e) => setConfigSecret(e.target.value)}
                      placeholder={config.hasAppSecret ? "已配置，留空保持不变" : "输入 AppSecret"}
                    />
                  </div>

                  <div className={styles.field}>
                    <label htmlFor="dt-root-dept">根部门 ID</label>
                    <input id="dt-root-dept" className={styles.input} value={config.rootDeptId} onChange={(e) => setConfig({ ...config, rootDeptId: e.target.value })} />
                  </div>
                  <div className={styles.field}>
                    <label htmlFor="dt-root-name">根部门名称（可选）</label>
                    <input id="dt-root-name" className={styles.input} value={config.rootDeptName} onChange={(e) => setConfig({ ...config, rootDeptName: e.target.value })} placeholder="如：云仓运营中心" />
                  </div>

                  <div className={`${styles.field} ${styles.fieldFull}`}>
                    <label htmlFor="dt-flower-field">智能人事花名字段编码</label>
                    <input id="dt-flower-field" className={styles.input} value={config.hrmFlowerFieldCode} onChange={(e) => setConfig({ ...config, hrmFlowerFieldCode: e.target.value })} />
                  </div>
                </div>
              )}
            </div>
            <div className={styles.modalFooter}>
              <button type="button" className={styles.btn} onClick={() => setConfigOpen(false)}>取消</button>
              <button type="submit" className={styles.btnPrimary} disabled={!config || configSaving}>
                {configSaving && <Loader2 size={14} className="animate-spin" />}
                保存配置
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
