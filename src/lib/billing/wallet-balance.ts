import type {PoolClient} from "pg";
import {BillingError} from "./types";
import {debitTx} from "./repository";
import "server-only";
import {getPool} from "@/platform/db/pool";
import {withTransaction as withBillingTransaction} from "@/platform/db/transaction";
import {ensureSchema} from "@/lib/persistence/schema";

// Live principal/expiry projection. Reservation and settlement remain in service/repository.
// Keep the user-first lock and read principal only after acquiring it.

/** SQL fragment for live principal. The argument is an internal SQL reference. */
export function liveWalletPrincipalSql(emailRef:'$1'|'u.email') {
  return `SELECT COALESCE(SUM(remaining),0)::int FROM app_credit_batches
    WHERE email=${emailRef} AND expires_at>now() AND remaining>0`;
}

/** 过期处理:已过期(expires_at<=now)且未记过期流水的批次,记一条「积分过期」
 *  流水(delta=-remaining)并标记 expired。单条 SQL 原子完成,可重复调用(expired
 *  守护 + led-exp-<id> 主键防重)。remaining 不清零(留作记录),余额靠 expires_at 过滤。 */
export async function expireDueBatches(emailRaw: string): Promise<void> {
  await getPool().query(
    `WITH upd AS (
       UPDATE app_credit_batches
          SET expired = true
        WHERE email = $1 AND expires_at <= now() AND remaining > 0 AND expired = false
        RETURNING id, remaining
     )
     INSERT INTO app_ledger (id, email, delta, reason, kind, created_at)
     SELECT 'led-exp-' || id, $1, -remaining, '积分过期', 'expire', now()
       FROM upd
     ON CONFLICT (id) DO NOTHING`,
    [emailRaw.toLowerCase()]
  );
}

/** 跑过期 → 算余额 → 把 credits_total 同步成该余额(后台列表直读)。返回余额。 */
export async function refreshBalance(emailRaw: string): Promise<number> {
  const email = emailRaw.toLowerCase();
  // Fast read path: take FOR SHARE on app_users so reads still wait for any
  // concurrent wallet writer (FOR UPDATE) without blocking other readers or
  // writing dead tuples when credits_total already matches live principal.
  const fastBalance = await withBillingTransaction(getPool(), async tx => {
    const { rows: userRows } = await tx.query<{ stored: number }>(
      "SELECT credits_total::int AS stored FROM app_users WHERE email=$1 FOR SHARE",
      [email]
    );
    if (!userRows[0]) return null;
    // Statement 2 takes a fresh READ COMMITTED snapshot strictly AFTER FOR SHARE unblocks.
    const { rows: [state] } = await tx.query<{ live: number; has_due_expiry: boolean }>(
      `SELECT (${liveWalletPrincipalSql('$1')}) AS live,
              EXISTS (
                SELECT 1 FROM app_credit_batches
                 WHERE email = $1 AND expires_at <= now() AND remaining > 0 AND expired = false
              ) AS has_due_expiry`,
      [email]
    );
    if (!state.has_due_expiry && Number(userRows[0].stored) === Number(state.live)) {
      return Number(state.live);
    }
    return null;
  });
  if (fastBalance !== null) return fastBalance;
  await expireDueBatches(email);
  return withBillingTransaction(getPool(),async tx=>{
    // Read principal after the wallet lock has been acquired. A value read before
    // waiting can otherwise overwrite a settlement that committed while waiting.
    await tx.query("SELECT email FROM app_users WHERE email=$1 FOR UPDATE",[email]);
    const {rows}=await tx.query(`UPDATE app_users SET credits_total=(${liveWalletPrincipalSql('$1')})
      WHERE email=$1 RETURNING credits_total`,[email]);
    return Number(rows[0]?.credits_total??0);
  });
}

/** 用户端积分概览:余额 + 最近一笔将到期的批次(给账户页头部用)。 */
export async function getCreditOverview(
  emailRaw: string
): Promise<{ balance: number; nextExpiry: { amount: number; at: string } | null }> {
  await ensureSchema();
  const email = emailRaw.toLowerCase();
  const balance = await refreshBalance(email);
  const { rows } = await getPool().query(
    `SELECT remaining, expires_at FROM app_credit_batches
      WHERE email = $1 AND expires_at > now() AND remaining > 0
      ORDER BY expires_at ASC LIMIT 1`,
    [email]
  );
  const next = rows[0]
    ? { amount: rows[0].remaining as number, at: new Date(rows[0].expires_at).toISOString() }
    : null;
  return { balance, nextExpiry: next };
}

/** 事务内按 FIFO(先到期先扣)从活批次扣 n 本金。返回实际扣到的数(正常 = n)。 */
export async function deductPrincipalFIFO(
  client: PoolClient,
  email: string,
  n: number
): Promise<number> {
  if (n <= 0) return 0;
  // Match the transactional billing wallet: lock the owner before any credit
  // batch. Mixing the legacy FIFO path with user-first settlement otherwise
  // forms a user/batch lock cycle under concurrent completion.
  await client.query("SELECT email FROM app_users WHERE email=$1 FOR UPDATE",[email]);
  try {
    await debitTx(client,email,n,"expires-first");
  } catch(error) {
    if(error instanceof BillingError&&error.code==="INSUFFICIENT_CREDITS")
      throw new BillingError("INSUFFICIENT_CREDITS","可用积分不足或已到期",402);
    throw error;
  }
  return n;
}
