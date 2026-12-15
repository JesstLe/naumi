import "server-only";
import { createHmac, timingSafeEqual } from "crypto";
import { settingsSecret } from "@/lib/settings-secret";

export const USER_COOKIE = "nv_user";
export const USER_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// 会话令牌:"<emailB64url>.<exp>.<hmacHex>"。无状态:签名 + 过期时间自证。
export function signUserSession(email: string, now: number): string {
  const exp = now + USER_TTL_MS;
  const eb = Buffer.from(email).toString("base64url");
  const mac = createHmac("sha256", settingsSecret())
    .update(`user:${eb}.${exp}`)
    .digest("hex");
  return `${eb}.${exp}.${mac}`;
}

export function verifyUserSession(value: string, now: number): string | null {
  try {
    const parts = value.split(".");
    if (parts.length !== 3) return null;
    const [eb, expStr, mac] = parts;
    if (!/^[a-f0-9]{64}$/.test(mac)) return null;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp < now) return null;
    const expected = createHmac("sha256", settingsSecret())
      .update(`user:${eb}.${expStr}`)
      .digest("hex");
    const a = Buffer.from(mac, "hex");
    const b = Buffer.from(expected, "hex");
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return Buffer.from(eb, "base64url").toString();
  } catch {
    return null;
  }
}

export function readSessionCookie(request: Request, name: string): string | null {
  const raw = request.headers.get("cookie") || "";
  for (const part of raw.split(/; */)) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {
      try { return decodeURIComponent(part.slice(eq + 1)); } catch { return null; }
    }
  }
  return null;
}

/** 从请求 cookie 解析已登录的原生用户邮箱;会话有效则返回,否则 null。 */
export function nativeUserEmail(request: Request): string | null {
  const tok = readSessionCookie(request, USER_COOKIE);
  if (!tok) return null;
  return verifyUserSession(tok, Date.now());
}
