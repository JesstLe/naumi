"use client";
import { useEffect, useRef, useState } from "react";
import type { BiRow } from "@/lib/bi/contracts";
import styles from "./artwork-media.module.css";

const MAX_PREVIEW_CONCURRENCY = 4;
let activePreviews = 0;
const previewQueue: Array<() => void> = [];

function schedulePreviewSlot(signal: AbortSignal, run: () => Promise<void>) {
  const launch = () => {
    if (signal.aborted) {
      drainPreviewQueue();
      return;
    }
    activePreviews++;
    void run().finally(() => {
      activePreviews--;
      drainPreviewQueue();
    });
  };
  if (activePreviews < MAX_PREVIEW_CONCURRENCY) {
    launch();
    return () => {};
  }
  previewQueue.push(launch);
  return () => {
    const idx = previewQueue.indexOf(launch);
    if (idx !== -1) previewQueue.splice(idx, 1);
  };
}

function drainPreviewQueue() {
  while (activePreviews < MAX_PREVIEW_CONCURRENCY && previewQueue.length) {
    const next = previewQueue.shift()!;
    next();
  }
}

function Picture({ src, label, detail, onOpen }: { src: string; label: string; detail: boolean; onOpen?: () => void }) {
  const figure = useRef<HTMLElement>(null);
  const [preview, setPreview] = useState<{ source: string; url?: string; failed?: boolean } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = "", started = false;
    let observer: IntersectionObserver | undefined;
    let cancelQueued: (() => void) | undefined;
    const load = () => {
      if (started || controller.signal.aborted) return;
      started = true;
      observer?.disconnect();
      // Private BI previews stay out of the shared persistent image cache and share a bounded concurrency queue.
      cancelQueued = schedulePreviewSlot(controller.signal, () =>
        fetch(src, { cache: "no-store", signal: controller.signal }).then(response => {
          if (!response.ok) throw new Error("Preview unavailable");
          return response.blob();
        }).then(blob => {
          if (controller.signal.aborted) return;
          objectUrl = URL.createObjectURL(blob);
          setPreview({ source: src, url: objectUrl });
        }).catch(() => {
          if (!controller.signal.aborted) setPreview({ source: src, failed: true });
        }),
      );
    };
    if (figure.current && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) load(); }, { rootMargin: "160px" });
      observer.observe(figure.current);
    } else load();
    return () => { observer?.disconnect(); cancelQueued?.(); controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [src]);
  const current = preview?.source === src ? preview : null;
  const image = current?.failed ? <span className={styles.unavailable}>图片暂不可读</span> : current?.url ?
    // eslint-disable-next-line @next/next/no-img-element
    <img src={current.url} alt={label} decoding="async" onError={() => setPreview(value => value?.source === src ? { source: src, failed: true } : value)} /> : null;
  return <figure className={styles.figure} ref={figure} aria-busy={!current}>
    {detail ? <a className={styles.image} href={`${src}&full=1`} target="_blank" rel="noreferrer">{image}</a> :
      <button type="button" className={styles.image} onClick={onOpen} aria-label={`查看${label}`}>{image}</button>}
    <figcaption>{label}</figcaption>
  </figure>;
}
export function ArtworkMedia({ row, detail = false, onOpen }: { row: BiRow; detail?: boolean; onOpen?: () => void }) {
  const count = Math.max(0, Number(row.input_count) || 0), shown = detail ? count : Math.min(count, 2);
  const base = `/api/admin/bi/media?id=${encodeURIComponent(String(row.id))}`;
  const uploaded = row.operation_label === "上传图片";
  const resultLabel = uploaded ? "上传原图" : ["图生图", "文生图"].includes(String(row.generation_mode)) ? "生成图" : "作品图片";
  return <div className={`${styles.root} ${detail ? styles.detail : ""}`}>
    <div className={styles.pictures}>
      {Array.from({ length: shown }, (_, i) => <Picture key={`${row.id}-input-${i}`} src={`${base}&slot=input&index=${i}`}
        label={count > 1 ? `原图 ${i + 1}` : "原图"} detail={detail} onOpen={onOpen} />)}
      {count > shown && <button type="button" className={styles.more} onClick={onOpen}>+{count - shown} 张原图</button>}
      {row.has_image ? <Picture key={`${row.id}-result`} src={base} label={resultLabel} detail={detail} onOpen={onOpen} /> : <span>无结果图片</span>}
    </div>
    {!uploaded && <span className={styles.mode}>{String(row.generation_mode || "类型待核验")}
      {row.input_status === "原图未留存" || row.input_status === "部分原图缺失" ? ` · ${row.input_status}` : ""}</span>}
    {detail && <div className={styles.prompt}><strong>提示词 / 操作内容</strong><p>{String(row.prompt_display || row.prompt || "未保存提示词")}</p></div>}
  </div>;
}
