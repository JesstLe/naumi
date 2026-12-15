import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { settingsSecret } from "@/lib/settings-secret";

export const MEDIA_TICKET_TTL_MS = 60_000;

export type MediaTicket = {
  /** Authorized lowercase account email (must match nativeUserEmail on serve). */
  a: string;
  /** Canonical requested media key (must match /media/<key> path on serve). */
  k: string;
  /** Requested variant ("thumbnail" | "preview") when present. */
  v?: string;
  /** Resolved storage key after representation lookup. */
  r: string;
  /** Registered content type when known. */
  ct?: string;
  /** Whether the resolved asset was remote_ready when issued. */
  rr: boolean;
  /** Expiry timestamp in epoch milliseconds. */
  e: number;
};

export function signMediaTicket(input: Omit<MediaTicket, "e">, now = Date.now(), ttlMs = MEDIA_TICKET_TTL_MS): string {
  const payload: MediaTicket = {
    a: input.a.trim().toLowerCase(),
    k: input.k,
    ...(input.v ? { v: input.v } : {}),
    r: input.r,
    ...(input.ct ? { ct: input.ct } : {}),
    rr: Boolean(input.rr),
    e: now + ttlMs,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const mac = createHmac("sha256", settingsSecret())
    .update(`media-ticket:v1:${body}`)
    .digest("hex");
  return `${body}.${mac}`;
}

export function verifyMediaTicket(token: string, expectedAccount: string, expectedKey: string, expectedVariant: string | null, now = Date.now()): MediaTicket | null {
  try {
    const dot = token.indexOf(".");
    if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;
    const body = token.slice(0, dot);
    const mac = token.slice(dot + 1);
    if (!/^[a-f0-9]{64}$/.test(mac)) return null;
    const expected = createHmac("sha256", settingsSecret())
      .update(`media-ticket:v1:${body}`)
      .digest("hex");
    const a = Buffer.from(mac, "hex");
    const b = Buffer.from(expected, "hex");
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Partial<MediaTicket>;
    if (
      typeof parsed.a !== "string" ||
      typeof parsed.k !== "string" ||
      typeof parsed.r !== "string" ||
      typeof parsed.rr !== "boolean" ||
      typeof parsed.e !== "number" ||
      !Number.isFinite(parsed.e) ||
      parsed.e <= now
    ) {
      return null;
    }
    if (parsed.v !== undefined && typeof parsed.v !== "string") return null;
    if (parsed.ct !== undefined && typeof parsed.ct !== "string") return null;
    if (parsed.a !== expectedAccount.trim().toLowerCase()) return null;
    if (parsed.k !== expectedKey) return null;
    if ((parsed.v || null) !== (expectedVariant || null)) return null;
    return parsed as MediaTicket;
  } catch {
    return null;
  }
}
