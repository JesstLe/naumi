import 'server-only';
import {getPool} from '@/platform/db/pool';
import {withOwnedReportClient} from '@/platform/db/owned-read-client';
import {reportAccountReadable,ReportAccountHidden} from '@/lib/accounts/report-visibility';
import {readManagedWallet} from '@/lib/billing/managed-wallet';
import {ensureBiSchema} from './schema';

export async function readBiUserWallet(email:string,page:number,signal:AbortSignal){
  await ensureBiSchema();
  return withOwnedReportClient(getPool(),async tx=>{
    await tx.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await tx.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='1s'");
    if(!await reportAccountReadable(email,tx))throw new ReportAccountHidden();
    const wallet=await readManagedWallet(tx,email,page);await tx.query('COMMIT');return wallet;
  },signal);
}
