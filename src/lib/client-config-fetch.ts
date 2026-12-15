"use client";

import { currentFeatureCatalogScope } from "@/lib/model-config/feature-client";

type ConfigCacheEntry = {
  key: string;
  at: number;
  promise: Promise<Record<string, any>>;
};

const COALESCE_WINDOW_MS = 2000;
let active: ConfigCacheEntry | null = null;

function headerKey(headers?: Record<string, string>): string {
  const scope = currentFeatureCatalogScope();
  if (!headers) return `scope=${scope}`;
  const h = Object.entries(headers)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k.toLowerCase()}=${v}`)
    .join("&");
  return `scope=${scope}|${h}`;
}

export function invalidatePublicConfigCache(): void {
  active = null;
}

/**
 * Coalesces simultaneous /api/config requests on initial page hydration
 * (AuthProvider + ImageQualityProvider) into a single network round-trip.
 * Scoped by currentFeatureCatalogScope() and explicitly invalidated on identity
 * transitions so native-cookie login/logout/switch can never read a stale account's config.
 * Pass `{ force: true }` on explicit refresh events (e.g. MODEL_CATALOG_REFRESH).
 */
export function fetchPublicConfig(options?: {
  headers?: Record<string, string>;
  force?: boolean;
}): Promise<Record<string, any>> {
  const key = headerKey(options?.headers);
  const now = Date.now();
  if (!options?.force && active && active.key === key && now - active.at < COALESCE_WINDOW_MS) {
    return active.promise;
  }
  const promise = fetch("/api/config", {
    cache: "no-store",
    ...(options?.headers ? { headers: options.headers } : {}),
  }).then(async (res) => {
    if (!res.ok) throw new Error("配置暂不可用");
    return (await res.json()) as Record<string, any>;
  });
  const entry: ConfigCacheEntry = { key, at: now, promise };
  active = entry;
  void promise.catch(() => {
    if (active === entry) active = null;
  });
  return promise;
}
