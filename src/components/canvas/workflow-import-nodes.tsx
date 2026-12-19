"use client";
import { CanvasImage } from "./canvas-image";
import { memo, useEffect, useState } from "react";
import type { NodeProps } from "@xyflow/react";
import { ImagePlus, Loader2, Play, RefreshCw, Upload } from "lucide-react";
import type { PresetWorkflowGroupSummary } from "@/lib/canvas/operation-workflows";

export const WorkflowDecorationNode = memo(function WorkflowDecorationNode({ data, selected }: NodeProps) {
  const [original,setOriginal]=useState(false);
  useEffect(()=>setOriginal(false),[data.image]);
  return <div className={`h-full w-full ${selected ? "outline outline-2 outline-indigo-400" : ""}`} data-testid="workflow-decoration" style={{ opacity: Number(data.opacity ?? 1) }}>
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <CanvasImage source={String(data.image)} forceOriginal={!!selected||original} hasDimensions={Number(data.intrinsicWidth)>0&&Number(data.intrinsicHeight)>0} onError={event=>{if(event.currentTarget.dataset.mediaVariant!=='original')setOriginal(true);}} alt="" draggable={false} className="h-full w-full" style={{ transform: `rotate(${Number(data.rotation || 0)}deg) scaleX(${data.flipX ? -1 : 1})` }} />
    {Boolean(data.missingAsset) && <button type="button" data-testid="workflow-missing-asset" className="nodrag nopan absolute inset-0 flex items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 text-xs text-slate-500"
      disabled={Boolean(data.readOnly)} onClick={event=>{event.stopPropagation();(data.onFill as ((id:string)=>void)|undefined)?.(String(data.id));}}><ImagePlus className="h-4 w-4" />待补图片</button>}
  </div>;
});

export const WorkflowGroupNode = memo(function WorkflowGroupNode({ data }: NodeProps) {
  const presetSummary = data.presetSummary as PresetWorkflowGroupSummary | undefined;
  const presetBusy = Boolean(data.presetBusy);
  const readOnly = Boolean(data.readOnly);
  const canGenerate = data.canGenerate !== false;
  const onSelect = data.onSelect as ((ids: string[]) => void) | undefined;
  const onFillInput = data.onFillInput as ((id: string) => void) | undefined;
  const onRunAll = data.onRunAll as (() => void) | undefined;

  if (!presetSummary) {
    return <div data-testid="workflow-group" className="pointer-events-none h-full w-full rounded-lg border border-dashed border-slate-300/80">
      <button type="button" className="nodrag nopan pointer-events-auto absolute -top-7 left-0 rounded-md bg-white px-2 py-1 text-xs font-medium text-slate-600 shadow-sm hover:bg-slate-50"
        onClick={event => { event.stopPropagation(); onSelect?.(data.members as string[]); }} title="选择分组">{String(data.title)}</button>
    </div>;
  }

  const totalInputs = presetSummary.inputIds.length;
  const readyInputs = presetSummary.readyInputIds.length;
  const missingInputs = presetSummary.missingInputIds;
  const allReady = totalInputs > 0 && missingInputs.length === 0;
  const stepCount = presetSummary.stepIds.length;

  return (
    <div data-testid="workflow-group" data-preset-workflow={presetSummary.presetId} className="pointer-events-none h-full w-full rounded-2xl border border-dashed border-[#168eb3]/45 bg-[#168eb3]/[0.025]">
      <div className="nodrag nopan pointer-events-auto absolute -top-11 left-0 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/90 bg-white/95 px-2.5 py-1.5 text-xs text-slate-700 shadow-sm backdrop-blur">
        <button
          type="button"
          className="rounded-md px-1.5 py-0.5 font-semibold text-slate-900 hover:bg-slate-100"
          onClick={event => { event.stopPropagation(); onSelect?.(data.members as string[]); }}
          title="选中整个工作流"
        >
          {String(data.title)}
        </button>
        <span className="h-3.5 w-px bg-slate-200" aria-hidden="true" />
        {!allReady ? (
          <>
            <span className="text-[11px] text-amber-700" data-testid="workflow-preset-status">
              待上传初始图（{readyInputs}/{totalInputs}）
            </span>
            {!readOnly && missingInputs[0] && (
              <button
                type="button"
                data-testid="workflow-preset-upload"
                onClick={event => { event.stopPropagation(); onFillInput?.(missingInputs[0]); }}
                className="inline-flex items-center gap-1 rounded-lg bg-[#168eb3] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#137c9d]"
              >
                <Upload className="h-3.5 w-3.5" />上传初始图片
              </button>
            )}
          </>
        ) : (
          <>
            <span className="text-[11px] text-emerald-700" data-testid="workflow-preset-status">
              初始图已就绪
            </span>
            {!readOnly && totalInputs === 1 && (
              <button
                type="button"
                data-testid="workflow-preset-replace-primary"
                disabled={presetBusy}
                onClick={event => { event.stopPropagation(); onFillInput?.(presetSummary.inputIds[0]); }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-45"
              >
                <RefreshCw className="h-3 w-3" />替换初始图
              </button>
            )}
            {!readOnly && stepCount > 0 && (
              <button
                type="button"
                data-testid="workflow-preset-run-all"
                title={!canGenerate ? "当前账号未开通生图权限" : undefined}
                disabled={presetBusy || !canGenerate}
                onClick={event => { event.stopPropagation(); onRunAll?.(); }}
                className="inline-flex items-center gap-1 rounded-lg bg-[#168eb3] px-3 py-1 text-[11px] font-semibold text-white hover:bg-[#137c9d] disabled:opacity-50"
              >
                {presetBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                {presetBusy ? "生成中…" : !canGenerate ? "未开通生图权限" : `一键生成全部（${stepCount} 张）`}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
});
