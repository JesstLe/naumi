"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { browserRandomUUID } from "@/lib/browser-crypto";
import { canvasDocumentFetch, type CanvasDocumentScope } from "@/lib/canvas/document-scope";
import { operationWorkflowById } from "@/lib/canvas/operation-workflows";
import type { OperationWorkflowCreateResult } from "@/lib/canvas/operation-workflow-create";

type LaunchAttempt = {
  operationId: string;
  sent: boolean;
  receipt?: OperationWorkflowCreateResult;
  flight?: Promise<void>;
};

type Options = {
  presetId: string | null;
  scope: CanvasDocumentScope;
  ready: boolean;
  canLaunch: boolean;
  onCommitted: (result: OperationWorkflowCreateResult, scope: CanvasDocumentScope) => void;
  onInvalidPreset?: (presetId: string) => void;
};

/**
 * Owns the one-shot instantiation of `/canvas?workflow=<presetId>` into a real
 * persisted canvas project. Retains operationId across network retries and
 * replaces the URL with `?project=<key>` upon commit so page refreshes never
 * duplicate the workflow.
 */
export function useOperationWorkflowLaunch(options: Options) {
  const [phase, setPhase] = useState<"idle" | "creating" | "error">("idle");
  const [error, setError] = useState("");
  const attemptsRef = useRef(new Map<string, LaunchAttempt>());
  const completedRef = useRef(new Set<string>());
  const latestRef = useRef(options);
  latestRef.current = options;

  const replaceUrlWithProject = useCallback((projectKey: string) => {
    try {
      const sp = new URLSearchParams(window.location.search);
      sp.delete("workflow");
      sp.set("project", projectKey);
      const qs = sp.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
    } catch {
      /* ignore */
    }
  }, []);

  const clearWorkflowParam = useCallback(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      if (!sp.has("workflow")) return;
      sp.delete("workflow");
      const qs = sp.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
    } catch {
      /* ignore */
    }
  }, []);

  const launch = useCallback(async () => {
    const current = latestRef.current;
    const presetId = current.presetId?.trim() || "";
    if (!presetId || !current.ready || !current.canLaunch) return;

    const preset = operationWorkflowById(presetId);
    if (!preset) {
      clearWorkflowParam();
      current.onInvalidPreset?.(presetId);
      return;
    }

    const key = JSON.stringify([current.scope.account, current.scope.workspace, preset.id]);
    if (completedRef.current.has(key)) return;

    let attempt = attemptsRef.current.get(key);
    if (!attempt) {
      attempt = { operationId: browserRandomUUID(), sent: false };
      attemptsRef.current.set(key, attempt);
    }
    if (attempt.flight) return attempt.flight;

    const saved = attempt;
    const scope = { ...current.scope, project: null };
    setPhase("creating");
    setError("");

    const run = (async () => {
      try {
        if (!saved.receipt && saved.sent) {
          const response = await canvasDocumentFetch(
            scope,
            `/api/canvas/operation-workflows?operationId=${encodeURIComponent(saved.operationId)}`,
            { cache: "no-store", signal: AbortSignal.timeout(20_000) }
          );
          const data = (await response.json().catch(() => ({}))) as {
            result?: OperationWorkflowCreateResult;
            error?: string;
          };
          if (response.ok && data.result) {
            saved.receipt = data.result;
          } else if (response.status !== 404) {
            throw new Error(data.error || "预设工作流结果待核实，请点击重试");
          }
        }

        if (!saved.receipt) {
          saved.sent = true;
          const response = await canvasDocumentFetch(scope, "/api/canvas/operation-workflows", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              operationId: saved.operationId,
              presetId: preset.id,
            }),
            signal: AbortSignal.timeout(30_000),
          });
          const data = (await response.json().catch(() => ({}))) as {
            result?: OperationWorkflowCreateResult;
            error?: string;
          };
          if (!response.ok || !data.result) {
            if ([400, 401, 403, 404].includes(response.status)) saved.sent = false;
            throw new Error(data.error || "预设工作流创建失败，请重试");
          }
          saved.receipt = data.result;
        }

        if (!scope.documentCurrent()) return;
        completedRef.current.add(key);
        attemptsRef.current.delete(key);
        replaceUrlWithProject(saved.receipt.projectKey);
        latestRef.current.onCommitted(saved.receipt, scope);
        setPhase("idle");
        setError("");
      } catch (err) {
        if (!scope.documentCurrent()) return;
        setPhase("error");
        setError(err instanceof Error ? err.message : "预设工作流创建失败，请重试");
      } finally {
        saved.flight = undefined;
      }
    })();

    saved.flight = run;
    return run;
  }, [clearWorkflowParam, replaceUrlWithProject]);

  useEffect(() => {
    setPhase("idle");
    setError("");
  }, [options.presetId, options.scope.account, options.scope.workspace, options.canLaunch]);

  useEffect(() => {
    if (!options.presetId || !options.ready || !options.canLaunch) return;
    void launch();
  }, [options.presetId, options.ready, options.canLaunch, options.scope.account, options.scope.workspace, launch]);

  return {
    launching: phase === "creating",
    error: phase === "error" ? error : "",
    retry: () => {
      void launch();
    },
    dismiss: () => {
      clearWorkflowParam();
      setPhase("idle");
      setError("");
    },
  };
}
