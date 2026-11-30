import 'server-only';
import {z} from 'zod';
import type {PoolClient} from 'pg';
import {accountIdentifierSchema} from '@/lib/account-identity-schema';
import {BillingError} from './types';
import type {ManagedWallet} from './credit-management';

export const walletQuerySchema=z.object({email:accountIdentifierSchema,page:z.coerce.number().int().min(1).max(100000).default(1)});
const PAGE_SIZE=20;
/** Caller authorizes the account before entering this bounded, read-only projection. */
export async function readManagedWallet(tx:Pick<PoolClient,'query'>,email:string,page:number):Promise<ManagedWallet>{
  const user=(await tx.query(`SELECT u.email,u.name,u.management_version,u.credits_used,
    (SELECT coalesce(sum(remaining),0) FROM app_credit_batches b WHERE b.email=u.email AND remaining>0 AND expires_at>now()) AS principal
    FROM app_users u WHERE u.email=$1`,[email])).rows[0];
  if(!user)throw new BillingError('OPERATION_CONFLICT','账号不存在',404);
  const entries=(await tx.query(`SELECT id,delta,kind,reason,created_at,expires_at FROM app_ledger WHERE email=$1
    ORDER BY created_at DESC,id DESC LIMIT $2 OFFSET $3`,[email,PAGE_SIZE+1,(page-1)*PAGE_SIZE])).rows;
  const principal=Number(user.principal),reserved=Number(user.credits_used);
  return {email:user.email,name:user.name,principal,reserved,available:Math.max(0,principal-reserved),managementVersion:user.management_version,
    page,hasMore:entries.length>PAGE_SIZE,ledger:entries.slice(0,PAGE_SIZE).map(r=>({id:r.id,delta:Number(r.delta),kind:r.kind,reason:r.reason,
      createdAt:new Date(r.created_at).toISOString(),expiresAt:r.expires_at?new Date(r.expires_at).toISOString():null}))};
}
