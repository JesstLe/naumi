import "server-only";
import {createHmac,timingSafeEqual} from "crypto";
import {getPool} from "@/platform/db/pool";
import {ensureSchema} from "@/lib/persistence/schema";
import {settingsSecret} from "@/lib/settings-secret";
import {
  USER_COOKIE,
  USER_TTL_MS,
  signUserSession,
  verifyUserSession,
  readSessionCookie,
  nativeUserEmail,
} from "@/lib/native-session-token";

// Compatibility exports; production mode and billing callers use their owners.
export {MULTI_USER_SETTING,multiUserEnabled} from "./accounts/mode";
export {CREDITS_METERING_SETTING,creditsMeteringOn} from "./billing/metering";
export {USER_COOKIE,USER_TTL_MS,signUserSession,verifyUserSession,nativeUserEmail};


// ---------------------------------------------------------------------------
// 原生多用户账号系统(Pro 多用户模式)。
// 不依赖 Supabase/GoTrue:用户邮箱+密码存应用自带 Postgres(app_users.password_hash),
// 登录后签发 HMAC 签名的会话 cookie(nv_user,内含邮箱)。让 Pro 自托管的预构建镜像
// 直接就能开"访客注册→买积分→生图"的多用户付费站,和官方站体验一致。
// 仅在「无 Supabase + 已激活 Pro + 站长后台打开多用户开关」时启用。
// ---------------------------------------------------------------------------

function secret(): string {
  return settingsSecret();
}

// 密码重置令牌:"<emailB64url>.<exp>.<hmacHex>",30 分钟有效。用邮件发给用户点开重设密码。
export const RESET_TTL_MS = 30 * 60 * 1000;

export function signResetToken(email: string, now: number): string {
  const exp = now + RESET_TTL_MS;
  const eb = Buffer.from(email).toString("base64url");
  const mac = createHmac("sha256", secret())
    .update(`reset:${eb}.${exp}`)
    .digest("hex");
  return `${eb}.${exp}.${mac}`;
}

export function verifyResetToken(value: string, now: number): string | null {
  try {
    const parts = value.split(".");
    if (parts.length !== 3) return null;
    const [eb, expStr, mac] = parts;
    if (!/^[a-f0-9]{64}$/.test(mac)) return null;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp < now) return null;
    const expected = createHmac("sha256", secret())
      .update(`reset:${eb}.${expStr}`)
      .digest("hex");
    const a = Buffer.from(mac, "hex");
    const b = Buffer.from(expected, "hex");
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return Buffer.from(eb, "base64url").toString();
  } catch {
    return null;
  }
}

const activeNativeEmailByRequest = new WeakMap<Request, Promise<string | null>>();

/** Database enforcement keeps existing cookies from bypassing bans/password resets.
 * Memoized strictly per Request instance (never across requests) so middleware,
 * billing, BI and route handlers do not query app_users multiple times for one HTTP call. */
export function activeNativeUserEmail(request: Request): Promise<string | null> {
  const existing = activeNativeEmailByRequest.get(request);
  if (existing) return existing;
  const email = nativeUserEmail(request);
  if (!email) return Promise.resolve(null);
  const issuedAt = Number(readSessionCookie(request, USER_COOKIE)?.split(".")[1]) - USER_TTL_MS;
  const pending = activeNativeAccountEmail(email, issuedAt);
  activeNativeEmailByRequest.set(request, pending);
  void pending.catch(() => {
    if (activeNativeEmailByRequest.get(request) === pending) activeNativeEmailByRequest.delete(request);
  });
  return pending;
}

/** Account eligibility for an already-authenticated in-process actor; not a login endpoint. */
export async function activeNativeAccountEmail(email:string,issuedAt=Date.now()):Promise<string|null>{
  await ensureSchema();
  const { rows } = await getPool().query("SELECT banned,auth_revoked_before,account_expires_at FROM app_users WHERE email=$1", [email]);
  const user = rows[0];
  if (!user || user.banned || (user.account_expires_at && new Date(user.account_expires_at).getTime() <= Date.now())) return null;
  if (user.auth_revoked_before && issuedAt <= new Date(user.auth_revoked_before).getTime()) return null;
  return email;
}
