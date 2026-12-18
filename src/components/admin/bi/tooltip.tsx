"use client";
import { useEffect, useState } from "react";
import styles from "./dashboard.module.css";
export function BiTooltip() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(
    null,
  );
  useEffect(() => {
    let anchor: HTMLElement | null = null;
    let frame = 0;
    let pendingPoint: { x: number; y: number } | null = null;
    const cancelFrame = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      pendingPoint = null;
    };
    const show = (next: HTMLElement | null, x?: number, y?: number) => {
      anchor = next;
      if (!anchor) {
        cancelFrame();
        setTip((prev) => (prev ? null : prev));
        return;
      }
      const rect = x === undefined || y === undefined ? anchor.getBoundingClientRect() : null;
      const text = anchor.dataset.biTip || "";
      const nx = Math.max(8, Math.min((x ?? rect!.left) + 12, innerWidth - 320));
      const ny = Math.max(8, Math.min((y ?? rect!.top) + 18, innerHeight - 245));
      setTip((prev) => (prev && prev.text === text && prev.x === nx && prev.y === ny ? prev : { text, x: nx, y: ny }));
    };
    const over = (e: PointerEvent) => {
      const next = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-bi-tip]") : null;
      if (next !== anchor) show(next, e.clientX, e.clientY);
    };
    const move = (e: PointerEvent) => {
      if (!anchor) return;
      pendingPoint = { x: e.clientX, y: e.clientY };
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!anchor || !pendingPoint) return;
        const { x, y } = pendingPoint;
        pendingPoint = null;
        show(anchor, x, y);
      });
    };
    const out = (e: PointerEvent) => {
      if (!anchor) return;
      const related = e.relatedTarget instanceof Element ? e.relatedTarget.closest<HTMLElement>("[data-bi-tip]") : null;
      if (!related) show(null);
    };
    const focus = (e: FocusEvent) => {
      const next = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-bi-tip]") : null;
      show(next);
    };
    const hide = () => show(null);
    const scroll = () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.matches("[data-bi-tip]"))
        show(active);
      else hide();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
    };
    document.addEventListener("pointerover", over, { passive: true });
    document.addEventListener("pointermove", move, { passive: true });
    document.addEventListener("pointerout", out, { passive: true });
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", hide);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("blur", hide);
    return () => {
      cancelFrame();
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerout", out);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("blur", hide);
    };
  }, []);
  return tip ? (
    <div
      role="tooltip"
      className={styles.tooltip}
      style={{ left: tip.x, top: tip.y }}
    >
      {tip.text}
    </div>
  ) : null;
}
