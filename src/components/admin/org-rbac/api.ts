"use client";
import { authHeader } from "@/lib/supabase";

export async function orgApi<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    ...(await authHeader()),
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (init?.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  const response = await fetch(url, { ...init, cache: "no-store", headers });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message = (data && typeof data.error === "string" && data.error) || `请求失败 (${response.status})`;
    throw Object.assign(new Error(message), { status: response.status, code: data?.code });
  }
  return data as T;
}

export function generateStrongPassword(length = 14): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%";
  const bytes = new Uint8Array(length);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = "Na9!";
  for (let i = 0; i < length - 4; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

export function formatShortTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
