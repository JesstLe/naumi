import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import type {Pool} from 'pg';

/** Shared cases for the existing platform and dedicated-enterprise real-PG suites. */
export async function verifyManagedCreditCases({pool,email,get,post,command,auditTable,ledgerPrefix}:{pool:Pool;email:string;get:(page?:number)=>Promise<Response>;post:(body:unknown)=>Promise<Response>;command:(action:string,fields:Record<string,unknown>)=>Promise<Record<string,unknown>>;auditTable:'app_bi_management_log'|'app_enterprise_audit';ledgerPrefix:string}){
  const wallet=async()=>{const r=await get();assert.equal(r.status,200,await r.clone().text());return r.json();};
  const untouched=async()=>{
    const row=(await pool.query('SELECT * FROM app_users WHERE email=$1',[email])).rows[0];
    for(const k of ['credits_total','credits_used','management_version'])delete row[k];
    return createHash('sha256').update(JSON.stringify(row)).digest('hex');
  };
  const beforeHash=await untouched(),initialReserved=Number((await pool.query('SELECT credits_used FROM app_users WHERE email=$1',[email])).rows[0].credits_used);
  const missingReserved=await command('set-balance',{targetBalance:0,expectedPrincipal:0,expectedReserved:0});
  assert.equal((await post({...missingReserved,expectedReserved:undefined})).status,400);
  const current=await wallet();
  await pool.query("INSERT INTO app_credit_batches(id,email,amount,remaining,source,expires_at) VALUES($1,$2,999,999,'admin',now()-interval '1 day')",['managed-expired-'+randomUUID(),email]);
  assert.equal((await wallet()).principal,current.principal,'expired batches must not fund the balance');
  const setCommand=async(target:number)=>{
    const w=await wallet();return command('set-balance',{targetBalance:target,expectedPrincipal:w.principal,expectedReserved:w.reserved,months:12});
  };
  const applied=await setCommand(99999);
  assert.equal((await post(applied)).status,200);assert.equal((await wallet()).available,99999);
  const replay=await Promise.all(Array.from({length:4},()=>post(applied)));
  assert.ok(replay.every(r=>r.status===200));
  assert.equal(Number((await pool.query('SELECT count(*) n FROM app_ledger WHERE id=$1',[ledgerPrefix+applied.id])).rows[0].n),1);
  assert.equal(Number((await pool.query(`SELECT count(*) n FROM ${auditTable} WHERE id=$1`,[applied.id])).rows[0].n),1);
  assert.equal((await post({...applied,targetBalance:1})).status,409);
  assert.equal((await post({...await setCommand(1),targetBalance:-1})).status,400);
  assert.equal((await post({...await setCommand(1),targetBalance:1.5})).status,400);
  const stale=await setCommand(500);
  // A real consumption/expiry can change balance without changing management_version.
  await pool.query("INSERT INTO app_credit_batches(id,email,amount,remaining,source,expires_at) VALUES($1,$2,3,3,'admin',now()+interval '1 year')",['managed-drift-'+randomUUID(),email]);
  assert.equal((await post(stale)).status,409);assert.equal((await wallet()).available,100002);
  // Add an in-flight reservation; zeroing may debit only spendable principal.
  await pool.query('UPDATE app_users SET credits_used=credits_used+7 WHERE email=$1',[email]);
  const zero=await setCommand(0);assert.equal((await post(zero)).status,200);
  const cleared=await wallet();assert.equal(cleared.available,0);assert.equal(cleared.reserved,initialReserved+7);assert.equal(cleared.principal,initialReserved+7);
  const noOp=await setCommand(0);assert.equal((await post(noOp)).status,200);
  assert.equal(Number((await pool.query('SELECT count(*) n FROM app_ledger WHERE id=$1',[ledgerPrefix+noOp.id])).rows[0].n),0);
  const add=await command('adjust',{delta:45,months:12});assert.equal((await post(add)).status,200);assert.equal((await wallet()).available,45);
  const subtract=await command('adjust',{delta:-5});assert.equal((await post(subtract)).status,200);assert.equal((await wallet()).available,40);
  const tooMuch=await command('adjust',{delta:-41});assert.equal((await post(tooMuch)).status,402);assert.equal((await wallet()).available,40);
  const raceA=await setCommand(100),raceB={...raceA,id:randomUUID(),targetBalance:200};
  const raced=await Promise.all([post(raceA),post(raceB)]);assert.deepEqual(raced.map(r=>r.status).sort(),[200,409]);
  // A late audit failure must roll back batches, ledger, mirrors and version.
  const fail=await setCommand(250),before=await wallet();
  await pool.query(`CREATE FUNCTION managed_credit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id='${fail.id}' THEN RAISE EXCEPTION 'managed-credit-audit-fixture'; END IF; RETURN NEW; END $$`);
  await pool.query(`CREATE TRIGGER managed_credit_fail BEFORE INSERT ON ${auditTable} FOR EACH ROW EXECUTE FUNCTION managed_credit_fail()`);
  try{assert.equal((await post(fail)).status,500);assert.deepEqual(await wallet(),before);}
  finally{await pool.query(`DROP TRIGGER managed_credit_fail ON ${auditTable}`);await pool.query('DROP FUNCTION managed_credit_fail()');}
  assert.equal((await post(fail)).status,200);assert.equal((await wallet()).available,250);
  // An expired underfunded reservation is not silently treated as spendable zero.
  await pool.query('UPDATE app_users SET credits_used=credits_total+9 WHERE email=$1',[email]);
  const underfunded=await setCommand(0);assert.equal((await post(underfunded)).status,200);
  const repaired=await wallet();assert.equal(repaired.available,0);assert.equal(repaired.principal,repaired.reserved);
  const audit=(await pool.query(`SELECT changes FROM ${auditTable} WHERE id=$1`,[underfunded.id])).rows[0].changes;
  assert.equal(audit.availableAfter,0);
  // Bounded stable pages; no massive unpaginated account ledger response.
  const marker='managed-page-'+randomUUID();
  await pool.query("INSERT INTO app_ledger(id,email,delta,reason,kind) SELECT $1||i,$2,0,'分页回归','grant' FROM generate_series(1,25) i",[marker,email]);
  const first=await wallet(),second=await (await get(2)).json();assert.equal(first.ledger.length,20);assert.equal(first.hasMore,true);assert.equal(second.page,2);assert.ok(second.ledger.length>0);
  assert.ok(first.ledger.every((r:{id:string})=>!second.ledger.some((s:{id:string})=>s.id===r.id)));
  assert.equal(await untouched(),beforeHash);
  await pool.query('UPDATE app_users SET credits_used=$2 WHERE email=$1',[email,initialReserved]);
  console.log(`MANAGED_CREDITS_${auditTable}=PASS SET_ZERO_AND_99999=1 DRIFT_CAS=1 RESERVED=1 REPLAY=1 RACE=1 AUDIT_ROLLBACK=1 PAGINATION=1 UNRELATED_FIELDS=1`);
}
