"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Search,
  Upload,
  Plus,
  Star,
  FolderOpen,
  Library,
  X,
  ArrowUpRight,
  RotateCcw,
  ImagePlus,
  SlidersHorizontal,
} from "lucide-react";
import { useAuth } from "@/lib/auth-context";
import { currentWorkspace } from "@/lib/saas/workspace-client";
import { authHeader } from "@/lib/supabase";
import type {
  SharedAsset,
  SharedCollection,
  LibrarySnapshot,
  AdoptionReceipt,
  SharedAssetUpdate,
} from "@/lib/shared-assets/contracts";
import { useAssetClient, jsonBody } from "./client";
import { browserRandomUUID } from "@/lib/browser-crypto";
import styles from "./shared-assets.module.css";
export type LibraryTarget = {
  projectKey?: string;
  x: number;
  y: number;
  sourceIds?: string[];
  onAdopt: (
    receipt: AdoptionReceipt,
    mode: "insert" | "reference",
  ) => Promise<void>;
  canReference?: boolean;
  referenceNodeId?: string;
};
function PrivateImage({
  url,
  client,
  title,
}: {
  url: string;
  client: ReturnType<typeof useAssetClient>;
  title: string;
}) {
  const [src, setSrc] = useState(""),
    [failed, setFailed] = useState(false),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true,
      object = "";
    setSrc("");
    setFailed(false);
    if (url)
      void client
        .request(url.replace("/api/shared-assets", ""))
        .then(async (response) => {
          if (!response.ok) throw Error();
          return response.blob();
        })
        .then((blob) => {
          if (live && client.current()) {
            object = URL.createObjectURL(blob);
            setSrc(object);
          }
        })
        .catch((e) => {
          if (live && e.name !== "AbortError") setFailed(true);
        });
    return () => {
      live = false;
      if (object) URL.revokeObjectURL(object);
    };
  }, [url, client, retry]);
  return src ? (
    // Authorized browser-owned blob: never send the private source through an optimizer.
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={title} />
  ) : (
    <div className={styles.emptyImage}>
      {failed ? (
        <button
          onClick={(e) => {
            e.stopPropagation();
            setRetry((v) => v + 1);
          }}
        >
          重试预览
        </button>
      ) : (
        <ImagePlus size={24} />
      )}
    </div>
  );
}
export function SharedAssetLibrary({
  target,
  onClose,
  publishSourceIds,
}: {
  target?: LibraryTarget;
  onClose?: () => void;
  publishSourceIds?: string[];
}) {
  const { user, ready } = useAuth(),
    account = user?.email || "",
    [enterprises, setEnterprises] = useState<{ id: string; name: string }[]>(
      [],
    ),
    [enterprise, setEnterprise] = useState(""),
    [bootstrapError, setBootstrapError] = useState("");
  useEffect(() => {
    let current = true;
    setEnterprises([]);
    setEnterprise("");
    setBootstrapError("");
    if (!ready || !account) return;
    void authHeader()
      .then((headers) =>
        fetch("/api/collaboration/bootstrap", { headers, cache: "no-store" }),
      )
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw Error(d.error || "企业信息读取失败");
        if (current) {
          setEnterprises(d.enterprises);
          const preferred =
            new URLSearchParams(window.location.search).get("workspace") ||
            currentWorkspace();
          setEnterprise(
            d.enterprises.some((v: { id: string }) => v.id === preferred)
              ? preferred
              : d.enterpriseId || d.enterprises[0]?.id || "",
          );
        }
      })
      .catch((e) => {
        if (current) setBootstrapError(e.message);
      });
    return () => {
      current = false;
    };
  }, [ready, account]);
  return (
    <section
      className={styles.library}
      data-testid="shared-asset-library"
      data-canvas-hotkeys-blocked="true"
    >
      <header className={styles.header}>
        <div className={styles.heading}>
          <Library size={22} />
          <h1>企业素材库</h1>
        </div>
        <div className={styles.headerActions}>
          {enterprises.length > 0 && (
            <select
              aria-label="当前企业"
              value={enterprise}
              onChange={(e) => setEnterprise(e.target.value)}
            >
              {enterprises.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          )}
          {!target && (
            <Link href="/canvas">
              返回画布 <ArrowUpRight size={14} />
            </Link>
          )}
          {onClose && (
            <button type="button" aria-label="关闭素材库" onClick={onClose}>
              <X size={20} />
            </button>
          )}
        </div>
      </header>
      {enterprise && account ? (
        <LibraryBody
          key={JSON.stringify([account, enterprise, target?.projectKey])}
          account={account}
          enterprise={enterprise}
          target={target}
          publishSourceIds={publishSourceIds}
        />
      ) : (
        <div className={styles.empty}>
          <Library size={36} />
          <p>
            {bootstrapError ||
              (!ready
                ? "正在读取企业…"
                : account
                  ? "当前账号尚未加入可用企业"
                  : "请先登录")}
          </p>
        </div>
      )}
    </section>
  );
}
function LibraryBody({
  account,
  enterprise,
  target,
  publishSourceIds,
}: {
  account: string;
  enterprise: string;
  target?: LibraryTarget;
  publishSourceIds?: string[];
}) {
  const client = useAssetClient(account, enterprise),
    [data, setData] = useState<LibrarySnapshot | null>(null),
    [q, setQ] = useState(""),
    [collection, setCollection] = useState(""),
    [filter, setFilter] = useState("all"),
    [status, setStatus] = useState("active"),
    [type, setType] = useState("all"),
    [page, setPage] = useState(1),
    [revision, setRevision] = useState(0),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [selected, setSelected] = useState<SharedAsset[]>([]),
    [detail, setDetail] = useState<SharedAsset | null>(null),
    [message, setMessage] = useState("");
  const [collectionEditor, setCollectionEditor] = useState<
      SharedCollection | "new" | null
    >(null),
    [publisher, setPublisher] = useState<{
      asset?: SharedAsset;
      sources?: string[];
    } | null>(publishSourceIds?.length ? { sources: publishSourceIds } : null),
    [pending, setPending] = useState<(() => Promise<void>) | null>(null),
    flight = useRef(false);
  useEffect(() => {
    let current = true;
    setLoading(true);
    setData(null);
    setSelected([]);
    const timer = setTimeout(() => {
      void client
        .json<LibrarySnapshot>(
          "?" +
            new URLSearchParams({
              q,
              collection,
              filter,
              status,
              type,
              page: String(page),
            }),
        )
        .then((d) => {
          if (current) {
            setData(d);
            setError("");
          }
        })
        .catch((e) => {
          if (current && e.name !== "AbortError") setError(e.message);
        })
        .finally(() => {
          if (current) setLoading(false);
        });
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [client, q, collection, filter, status, type, page, revision]);
  const [updates, setUpdates] = useState<SharedAssetUpdate[]>([]);
  useEffect(() => {
    let live = true;
    setUpdates([]);
    if (target?.projectKey)
      void client
        .json<SharedAssetUpdate[]>(
          "/updates?projectKey=" + encodeURIComponent(target.projectKey),
        )
        .then((v) => {
          if (live) setUpdates(v);
        })
        .catch((e) => {
          if (live && e.name !== "AbortError") setError(e.message);
        });
    return () => {
      live = false;
    };
  }, [client, target?.projectKey, revision]);
  const refresh = () => setRevision((v) => v + 1);
  const run = async (work: () => Promise<void>, retry = false) => {
    if (flight.current || !client.current() || (pending && !retry)) return;
    flight.current = true;
    setBusy(true);
    setError("");
    try {
      await work();
      if (client.current()) {
        setPending(null);
      }
    } catch (e) {
      if (client.current()) {
        setError(e instanceof Error ? e.message : "操作未完成");
        if (
          !(e as { status?: number })?.status ||
          (e as { status?: number }).status! >= 500
        )
          setPending(() => work);
        else setPending(null);
      }
    } finally {
      flight.current = false;
      if (client.current()) setBusy(false);
    }
  };
  const download = async (asset: SharedAsset) => {
    if (!asset.downloadUrl) return;
    const response = await client.request(
      asset.downloadUrl.replace("/api/shared-assets", ""),
    );
    if (!response.ok) throw Error("下载失败，请重试");
    const blob = await response.blob(),
      href = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = href;
    a.download = asset.title;
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  };
  type StoredAdoption = {
    payload: {
      operationId: string;
      versions: string[];
      projectKey?: string;
      x: number;
      y: number;
      update?: {
        nodeId: string;
        expectedImage: string;
        expectedRevision: number;
      };
    };
    mode: "insert" | "reference";
    referenceNodeId?: string;
    newCanvas?: boolean;
  };
  const storageKey =
    "naumi:shared-assets:adopt:" +
    JSON.stringify([account, enterprise, target?.projectKey || "new"]);
  const [recovery, setRecovery] = useState<StoredAdoption | null>(null),
    [recoveryError, setRecoveryError] = useState("");
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (raw) {
        const saved = JSON.parse(raw);
        if (
          !saved.payload?.operationId ||
          !Array.isArray(saved.payload.versions) ||
          !["insert", "reference"].includes(saved.mode)
        )
          throw Error();
        setRecovery(saved);
      }
    } catch {
      setRecoveryError("取用恢复记录读取失败，请保留本页并检查浏览器存储");
    }
  }, [storageKey]);
  const performAdoption = async (saved: StoredAdoption) => {
    if (
      saved.mode === "reference" &&
      saved.referenceNodeId !== target?.referenceNodeId
    )
      throw Error("请先选回原来的图片节点，再继续这次参考取用");
    let receipt: AdoptionReceipt;
    try {
      receipt = await client.json<AdoptionReceipt>(
        "/adopt",
        jsonBody(saved.payload),
      );
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status && status < 500) {
        sessionStorage.removeItem(storageKey);
        setRecovery(null);
      }
      throw e;
    }
    if (!client.current()) return;
    if (target && !saved.newCanvas) await target.onAdopt(receipt, saved.mode);
    // The Canvas callback can close/unmount this drawer. Clear only this original
    // receipt even after that intentional unmount; never erase a newer operation.
    const stored = JSON.parse(sessionStorage.getItem(storageKey) || "null");
    if (stored?.payload?.operationId === saved.payload.operationId)
      sessionStorage.removeItem(storageKey);
    if (!client.current()) return;
    setRecovery(null);
    setMessage("已添加到画布");
    setSelected([]);
    refresh();
    if (!target || saved.newCanvas)
      window.location.assign(
        "/canvas?project=" +
          encodeURIComponent(receipt.projectKey) +
          "&workspace=" +
          encodeURIComponent(enterprise),
      );
  };
  const adopt = (
    items: SharedAsset[],
    mode: "insert" | "reference",
    version?: string,
    newCanvas = false,
  ) => {
    if (recovery || recoveryError || pending || flight.current) return;
    const saved: StoredAdoption = {
      payload: {
        operationId: browserRandomUUID(),
        versions: version ? [version] : items.map((a) => a.versionId),
        projectKey: newCanvas ? undefined : target?.projectKey,
        x: target?.x ?? 100,
        y: target?.y ?? 100,
      },
      mode,
      newCanvas: newCanvas || !target?.projectKey,
      referenceNodeId:
        mode === "reference" ? target?.referenceNodeId : undefined,
    };
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(saved));
      setRecovery(saved);
    } catch {
      setError("本机操作恢复记录未保存，请检查存储空间后重试");
      return;
    }
    void run(() => performAdoption(saved));
  };
  const updateCopy = (item: SharedAssetUpdate) => {
    if (recovery || recoveryError || pending || flight.current) return;
    const saved: StoredAdoption = {
      payload: {
        operationId: browserRandomUUID(),
        versions: [item.latestVersionId],
        projectKey: target?.projectKey,
        x: 0,
        y: 0,
        update: {
          nodeId: item.nodeId,
          expectedImage: item.expectedImage,
          expectedRevision: item.expectedRevision,
        },
      },
      mode: "insert",
    };
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(saved));
      setRecovery(saved);
    } catch {
      setError("本机恢复记录未保存");
      return;
    }
    void run(() => performAdoption(saved));
  };
  const mutationBlocked = busy || !!pending || !!recovery || !!recoveryError;
  return (
    <>
      <div className={styles.layout}>
        <aside className={styles.sidebar}>
          <button
            className={!collection && filter === "all" ? styles.active : ""}
            onClick={() => {
              setCollection("");
              setFilter("all");
              setPage(1);
            }}
          >
            <Library size={17} />
            全部素材
          </button>
          <button
            className={filter === "favorites" ? styles.active : ""}
            onClick={() => {
              setFilter("favorites");
              setPage(1);
            }}
          >
            <Star size={17} />
            收藏
          </button>
          <button
            className={filter === "recent" ? styles.active : ""}
            onClick={() => {
              setFilter("recent");
              setPage(1);
            }}
          >
            <RotateCcw size={17} />
            最近使用
          </button>
          <div className={styles.sectionTitle}>
            <span>素材集</span>
            <button
              disabled={mutationBlocked}
              aria-label="新建素材集"
              onClick={() => setCollectionEditor("new")}
            >
              <Plus size={16} />
            </button>
          </div>
          {data?.collections.map((c) => (
            <div key={c.id} className={styles.collectionRow}>
              <button
                className={collection === c.id ? styles.active : ""}
                onClick={() => {
                  setCollection(c.id);
                  setFilter("all");
                  setPage(1);
                }}
              >
                <FolderOpen size={16} />
                <span>{c.name}</span>
              </button>
              {c.canManage && (
                <button
                  disabled={mutationBlocked}
                  aria-label={"管理" + c.name}
                  onClick={() => setCollectionEditor(c)}
                >
                  <SlidersHorizontal size={14} />
                </button>
              )}
            </div>
          ))}
        </aside>
        <main className={styles.main}>
          <div className={styles.toolbar}>
            <div className={styles.search}>
              <Search size={18} />
              <input
                aria-label="搜索企业素材"
                value={q}
                placeholder="搜索素材"
                onChange={(e) => {
                  setQ(e.target.value);
                  setPage(1);
                }}
              />
            </div>
            <select
              aria-label="素材类型"
              value={type}
              onChange={(e) => {
                setType(e.target.value);
                setPage(1);
              }}
            >
              <option value="all">全部类型</option>
              <option value="image">图片</option>
              <option value="recipe">文字配方</option>
            </select>
            <select
              aria-label="素材状态"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
            >
              <option value="active">可用素材</option>
              <option value="archived">已撤下</option>
            </select>
            <button
              className={styles.primary}
              disabled={mutationBlocked || !data?.collections.length}
              onClick={() => setPublisher({})}
            >
              <Upload size={16} />
              上传
            </button>
            {target?.sourceIds?.length && (
              <button
                disabled={mutationBlocked || !data?.collections.length}
                onClick={() => setPublisher({ sources: target.sourceIds })}
              >
                所选作品入库
              </button>
            )}
          </div>
          {error && (
            <div className={styles.error} role="alert">
              <span>{error}</span>
              <button
                disabled={busy}
                onClick={() => (pending ? void run(pending, true) : refresh())}
              >
                重试{pending ? "原操作" : ""}
              </button>
            </div>
          )}
          {message && (
            <div role="status" className={styles.message}>
              {message}
            </div>
          )}
          {recovery && !pending && (
            <div className={styles.error} role="status">
              <span>有一次取用待确认</span>
              <button
                disabled={busy}
                onClick={() => void run(() => performAdoption(recovery), true)}
              >
                继续原取用
              </button>
            </div>
          )}
          {recoveryError && (
            <div className={styles.error} role="alert">
              {recoveryError}
            </div>
          )}
          {updates
            .filter((v) => v.nodeId === target?.referenceNodeId)
            .map((v) => (
              <div key={v.nodeId} className={styles.updateNotice}>
                <span>{v.title} · 可更新</span>
                <button
                  disabled={mutationBlocked}
                  onClick={() => updateCopy(v)}
                >
                  更新所选图片
                </button>
              </div>
            ))}
          {loading ? (
            <div className={styles.empty}>正在读取素材…</div>
          ) : !data?.items.length ? (
            <div className={styles.empty}>
              <FolderOpen size={42} />
              <h2>{error ? "读取未完成" : "暂无素材"}</h2>
              {!error && (
                <button
                  onClick={() =>
                    data?.collections.length
                      ? setPublisher({})
                      : setCollectionEditor("new")
                  }
                >
                  {data?.collections.length ? "上传图片" : "新建素材集"}
                </button>
              )}
            </div>
          ) : (
            <>
              <div className={styles.grid}>
                {data.items.map((asset) => (
                  <article
                    key={asset.id}
                    className={styles.card}
                    data-testid="shared-asset-card"
                  >
                    <div
                      className={styles.image}
                      onClick={() => setDetail(asset)}
                    >
                      {asset.previewUrl ? (
                        <PrivateImage
                          url={asset.previewUrl}
                          client={client}
                          title={asset.title}
                        />
                      ) : (
                        <div className={styles.recipePreview}>
                          {asset.recipe?.prompt}
                        </div>
                      )}
                      <label className={styles.check}>
                        <input
                          type="checkbox"
                          aria-label={"选择" + asset.title}
                          checked={selected.some((a) => a.id === asset.id)}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) =>
                            setSelected((values) =>
                              e.target.checked
                                ? [...values, asset]
                                : values.filter((v) => v.id !== asset.id),
                            )
                          }
                        />
                      </label>
                      <button
                        disabled={mutationBlocked}
                        className={styles.favorite}
                        aria-label={asset.favorite ? "取消收藏" : "收藏素材"}
                        onClick={(e) => {
                          e.stopPropagation();
                          void run(async () => {
                            await client.json(
                              "/" + asset.id + "/favorite",
                              jsonBody({ enabled: !asset.favorite }, "PUT"),
                            );
                            refresh();
                          });
                        }}
                      >
                        <Star
                          size={17}
                          fill={asset.favorite ? "#f59e0b" : "none"}
                        />
                      </button>
                    </div>
                    <div className={styles.cardBody}>
                      <button
                        className={styles.cardTitle}
                        onClick={() => setDetail(asset)}
                      >
                        {asset.title}
                      </button>
                      <span>
                        {asset.kind === "recipe"
                          ? "文字配方"
                          : `${asset.width} × ${asset.height}`}
                      </span>
                    </div>
                  </article>
                ))}
              </div>
              <footer className={styles.pagination}>
                <span>{data.total} 项</span>
                <button
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                >
                  上一页
                </button>
                <span>{page}</span>
                <button
                  disabled={page * 24 >= data.total}
                  onClick={() => setPage((p) => p + 1)}
                >
                  下一页
                </button>
              </footer>
            </>
          )}
          {selected.length > 0 && status === "active" && (
            <div className={styles.selection}>
              <span>已选 {selected.length} 项</span>
              <button
                className={styles.primary}
                disabled={mutationBlocked}
                onClick={() => adopt(selected, "insert")}
              >
                添加到{target ? "当前" : "新"}画布
              </button>
              {target?.canReference &&
                selected.every((a) => a.kind === "image") && (
                  <button
                    disabled={mutationBlocked}
                    onClick={() => adopt(selected, "reference")}
                  >
                    用作参考
                  </button>
                )}
              {target?.projectKey && (
                <button
                  disabled={mutationBlocked}
                  onClick={() => adopt(selected, "insert", undefined, true)}
                >
                  新建企业画布
                </button>
              )}
              <button onClick={() => setSelected([])}>取消</button>
            </div>
          )}
        </main>
      </div>
      {(collectionEditor || publisher || detail) && error && (
        <div className={styles.modalError} role="alert">
          <span>{error}</span>
          {pending && (
            <button disabled={busy} onClick={() => void run(pending, true)}>
              重试原操作
            </button>
          )}
        </div>
      )}
      {collectionEditor && (
        <CollectionEditor
          value={collectionEditor}
          snapshot={data}
          onClose={() => setCollectionEditor(null)}
          onSave={(payload, id) =>
            void run(async () => {
              await client.json(
                "/collections" + (id ? "/" + id : ""),
                jsonBody(payload, id ? "PATCH" : "POST"),
              );
              setCollectionEditor(null);
              refresh();
            })
          }
          busy={mutationBlocked}
        />
      )}
      {publisher && data && (
        <Publisher
          collection={collection || data.collections[0]?.id}
          collections={data.collections}
          value={publisher}
          busy={mutationBlocked}
          onClose={() => setPublisher(null)}
          onPublish={(jobs) =>
            void run(async () => {
              for (const job of jobs) {
                const form = new FormData();
                form.set("data", JSON.stringify(job.data));
                if (job.file) form.set("file", job.file);
                await client.json("", { method: "POST", body: form });
              }
              setPublisher(null);
              refresh();
            })
          }
        />
      )}
      {detail && (
        <AssetDetail
          key={detail.id}
          initial={detail}
          client={client}
          busy={mutationBlocked}
          onClose={() => setDetail(null)}
          onAdopt={(version) => adopt([detail], "insert", version)}
          onDownload={(asset) => void run(() => download(asset))}
          onVersion={() => {
            setPublisher({ asset: detail });
            setDetail(null);
          }}
          onChange={(input) => {
            const operationId = browserRandomUUID();
            void run(async () => {
              await client.json(
                "/" + detail.id,
                jsonBody({ ...input, operationId }, "PATCH"),
              );
              setDetail(null);
              refresh();
            });
          }}
        />
      )}
    </>
  );
}
function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className={styles.modal}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={styles.dialog}
      >
        <header>
          <h2>{title}</h2>
          <button aria-label="关闭弹窗" onClick={onClose}>
            <X size={19} />
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}
function CollectionEditor({
  value,
  snapshot,
  onClose,
  onSave,
  busy,
}: {
  value: SharedCollection | "new";
  snapshot: LibrarySnapshot | null;
  onClose: () => void;
  onSave: (data: unknown, id?: string) => void;
  busy: boolean;
}) {
  const item = value === "new" ? null : value,
    [name, setName] = useState(item?.name || ""),
    [groups, setGroups] = useState(item?.groups || []),
    [scope, setScope] = useState(item?.groups.length ? "groups" : "all"),
    [managers, setManagers] = useState(item?.managers.join(", ") || "");
  return (
    <Dialog title={item ? "管理素材集" : "新建素材集"} onClose={onClose}>
      <label>
        名称
        <input
          aria-label="素材集名称"
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label>
        共享范围
        <select
          aria-label="共享范围"
          value={scope}
          onChange={(e) => setScope(e.target.value)}
        >
          <option value="all">全企业</option>
          <option value="groups">指定组</option>
        </select>
      </label>
      {scope === "groups" && (
        <div className={styles.groupChoices}>
          {snapshot?.groups.map((g) => (
            <label key={g.id}>
              <input
                type="checkbox"
                checked={groups.includes(g.id)}
                onChange={(e) =>
                  setGroups((v) =>
                    e.target.checked
                      ? [...v, g.id]
                      : v.filter((id) => id !== g.id),
                  )
                }
              />
              {g.name}
            </label>
          ))}
        </div>
      )}
      <label>
        维护者账号
        <input
          aria-label="素材集维护者"
          placeholder="多个账号以逗号分隔"
          value={managers}
          onChange={(e) => setManagers(e.target.value)}
        />
      </label>
      <footer>
        <button onClick={onClose}>取消</button>
        <button
          className={styles.primary}
          disabled={
            !name.trim() || busy || (scope === "groups" && !groups.length)
          }
          onClick={() =>
            onSave(
              {
                operationId: browserRandomUUID(),
                name,
                groups: scope === "all" ? [] : groups,
                managers: managers
                  .split(",")
                  .map((v) => v.trim().toLowerCase())
                  .filter(Boolean),
                ...(item ? { expectedVersion: item.version } : {}),
              },
              item?.id,
            )
          }
        >
          保存
        </button>
      </footer>
    </Dialog>
  );
}
function Publisher({
  collection,
  collections,
  value,
  busy,
  onClose,
  onPublish,
}: {
  collection: string;
  collections: SharedCollection[];
  value: { asset?: SharedAsset; sources?: string[] };
  busy: boolean;
  onClose: () => void;
  onPublish: (jobs: { data: unknown; file?: File }[]) => void;
}) {
  const [id, setId] = useState(collection),
    [title, setTitle] = useState(value.asset?.title || ""),
    [files, setFiles] = useState<File[]>([]),
    [tags, setTags] = useState(value.asset?.tags.join(", ") || ""),
    [recipe, setRecipe] = useState(false),
    [prompt, setPrompt] = useState(value.asset?.recipe?.prompt || "");
  const sources = value.sources || [];
  return (
    <Dialog
      title={
        value.asset ? "发布新版本" : sources.length ? "作品入库" : "上传素材"
      }
      onClose={onClose}
    >
      <label>
        素材集
        <select
          aria-label="入库素材集"
          value={id}
          disabled={!!value.asset}
          onChange={(e) => setId(e.target.value)}
        >
          {collections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
              {c.groups.length ? " · 指定组" : " · 全企业"}
            </option>
          ))}
        </select>
      </label>
      <label>
        名称
        <input
          aria-label="素材名称"
          value={title}
          maxLength={100}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      {!sources.length && (
        <label className={styles.fileInput}>
          图片
          <input
            aria-label="上传素材图片"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/avif"
            multiple={!value.asset}
            onChange={(e) => {
              const f = Array.from(e.target.files || []);
              setFiles(f);
              if (!title) setTitle(f[0]?.name.replace(/\.[^.]+$/, "") || "");
            }}
          />
          {files.length > 0 && <span>{files.length} 张</span>}
        </label>
      )}
      <label>
        标签
        <input
          aria-label="素材标签"
          value={tags}
          onChange={(e) => setTags(e.target.value)}
          placeholder="以逗号分隔"
        />
      </label>
      <label className={styles.checkbox}>
        <input
          type="checkbox"
          checked={recipe}
          onChange={(e) => setRecipe(e.target.checked)}
        />
        同时保存配方
      </label>
      {recipe && (
        <label>
          提示词
          <textarea
            aria-label="素材配方"
            value={prompt}
            maxLength={12000}
            placeholder={
              sources.length
                ? "留空时使用已保存的图片提示词"
                : "填写可复用的提示词"
            }
            onChange={(e) => setPrompt(e.target.value)}
          />
        </label>
      )}
      <footer>
        <button disabled={busy} onClick={onClose}>
          取消
        </button>
        <button
          className={styles.primary}
          disabled={
            busy ||
            !id ||
            !title.trim() ||
            (!sources.length && !files.length && (!recipe || !prompt.trim()))
          }
          onClick={() => {
            const inputs = sources.length
              ? sources.map((sourceId) => ({ sourceId }))
              : files.length
                ? files.map((file) => ({ file }))
                : [{}];
            onPublish(
              inputs.map((entry, index) => ({
                file: "file" in entry ? entry.file : undefined,
                data: {
                  operationId: browserRandomUUID(),
                  collectionId: id,
                  title: inputs.length > 1 ? `${title} ${index + 1}` : title,
                  tags: tags
                    .split(",")
                    .map((v) => v.trim())
                    .filter(Boolean),
                  includeRecipe: recipe,
                  ...(recipe && prompt.trim() ? { recipe: { prompt } } : {}),
                  ...("sourceId" in entry ? { sourceId: entry.sourceId } : {}),
                  ...(value.asset
                    ? {
                        assetId: value.asset.id,
                        expectedVersion: value.asset.version,
                      }
                    : {}),
                },
              })),
            );
          }}
        >
          {busy ? "正在入库…" : "入库"}
        </button>
      </footer>
    </Dialog>
  );
}
function AssetDetail({
  initial,
  client,
  busy,
  onClose,
  onAdopt,
  onDownload,
  onVersion,
  onChange,
}: {
  initial: SharedAsset;
  client: ReturnType<typeof useAssetClient>;
  busy: boolean;
  onClose: () => void;
  onAdopt: (id: string) => void;
  onDownload: (asset: SharedAsset) => void;
  onVersion: () => void;
  onChange: (input: {
    action: "archive" | "restore" | "metadata";
    expectedVersion: number;
    title?: string;
    tags?: string[];
  }) => void;
}) {
  const [asset, setAsset] = useState(initial),
    [version, setVersion] = useState(initial.versionId),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [retry, setRetry] = useState(0),
    [editing, setEditing] = useState(false),
    [title, setTitle] = useState(initial.title),
    [tags, setTags] = useState(initial.tags.join(", "));
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    void client
      .json<SharedAsset>("/" + initial.id + "?versionId=" + version)
      .then((value) => {
        if (live) {
          setAsset(value);
          setTitle(value.title);
          setTags(value.tags.join(", "));
        }
      })
      .catch((e) => {
        if (live && e.name !== "AbortError") setError(e.message);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [client, initial.id, version, retry]);
  return (
    <Dialog title={asset.title} onClose={onClose}>
      {error && (
        <div className={styles.error} role="alert">
          {error}
          <button onClick={() => setRetry((v) => v + 1)}>重试读取</button>
        </div>
      )}
      {loading ? (
        <div className={styles.emptyImage}>正在读取版本…</div>
      ) : (
        !error && (
          <>
            {asset.previewUrl && (
              <div className={styles.detailImage}>
                <PrivateImage
                  url={asset.previewUrl}
                  client={client}
                  title={asset.title}
                />
              </div>
            )}
            <div className={styles.details}>
              <span>
                {asset.kind === "image"
                  ? `${asset.width} × ${asset.height}`
                  : "文字配方"}
              </span>
              <span>贡献者 {asset.creator}</span>
              <span>{asset.tags.join(" · ")}</span>
            </div>
            {asset.recipe && (
              <pre className={styles.prompt}>{asset.recipe.prompt}</pre>
            )}
          </>
        )
      )}
      <label>
        版本
        <select
          aria-label="素材版本"
          value={version}
          disabled={loading}
          onChange={(e) => setVersion(e.target.value)}
        >
          {(
            asset.versions || [
              { id: initial.versionId, revision: initial.revision },
            ]
          ).map((v) => (
            <option key={v.id} value={v.id}>
              版本 {v.revision}
            </option>
          ))}
        </select>
      </label>
      {editing && (
        <>
          <label>
            名称
            <input
              aria-label="修改素材名称"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={100}
            />
          </label>
          <label>
            标签
            <input
              aria-label="修改素材标签"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
            />
          </label>
        </>
      )}
      <footer>
        {asset.canManage && (
          <>
            <button
              disabled={busy || loading || !!error}
              onClick={() =>
                onChange({
                  action: asset.status === "active" ? "archive" : "restore",
                  expectedVersion: asset.version,
                })
              }
            >
              {asset.status === "active" ? "撤下" : "恢复"}
            </button>
            <button
              disabled={busy || loading || !!error}
              onClick={() =>
                editing
                  ? onChange({
                      action: "metadata",
                      expectedVersion: asset.version,
                      title,
                      tags: tags
                        .split(",")
                        .map((v) => v.trim())
                        .filter(Boolean),
                    })
                  : setEditing(true)
              }
            >
              {editing ? "保存信息" : "编辑信息"}
            </button>
            <button disabled={busy || loading || !!error} onClick={onVersion}>
              发布新版
            </button>
          </>
        )}
        {asset.downloadUrl && (
          <button
            disabled={busy || loading || !!error}
            onClick={() => onDownload(asset)}
          >
            下载原图
          </button>
        )}
        {asset.status === "active" && (
          <button
            className={styles.primary}
            disabled={busy || loading || !!error}
            onClick={() => onAdopt(version)}
          >
            添加到画布
          </button>
        )}
      </footer>
    </Dialog>
  );
}
