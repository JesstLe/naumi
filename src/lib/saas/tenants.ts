import {assertAccountCanJoinEnterprise} from "../accounts/creation-policy-store";
import {ensureTenantSchema} from "@/lib/saas/tenant-schema";
export {ensureTenantSchema};
import {withTransaction} from "@/platform/db/transaction";
import {checkReadClientSocket,withOwnedReportClient} from '@/platform/db/owned-read-client';
import 'server-only';
import {createHash,randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {z} from 'zod';
import {requireAdmin,resolveUserEmail} from '@/lib/admin-auth';
import {dbEnabled,getPool} from "@/platform/db/pool";
import {validateHierarchy} from "@/lib/enterprise/server";


import { TeamError } from "@/lib/teams/errors";
import {teamJson} from '@/lib/teams/access';
import {ALL_FEATURE_IDS} from '@/lib/feature-access/catalog';
import type {TeamActor} from '@/lib/teams/grants';
import {createTenantSchema,updateTenantSchema,tenantMemberSchema,type TenantDetailProjection,type TenantFilters,type TenantList,type TenantMemberPageQuery,type TenantSummary} from './tenant-contracts';
import {readOverviewActivity,type TenantDateWindow} from './overview-activity';
import {readPlatformMembers,readPlatformSupervisors} from './platform-member-directory';
import {readTenantPageActivity} from './tenant-activity';



export async function tenantAuthorize(request:Request) {
  if (!await requireAdmin(request) || process.env.FLEET_PORTAL_ONLY==='1' || process.env.NAUMI_AUTH_LOGIN_ONLY==='1') return teamJson({error:'需要平台管理权限',code:'PLATFORM_ACCESS_REQUIRED'},403);
  if (!dbEnabled) return teamJson({error:'数据库未配置',code:'DATABASE_UNAVAILABLE'},503);
  return {email:await resolveUserEmail(request)||'local-admin',admin:true,consoleAdmin:true} satisfies TeamActor;
}
export function tenantFailure(error:unknown) {
  if(error instanceof TeamError)return teamJson({error:error.message,code:`TENANT_${error.status}`},error.status);
  return teamJson({error:'服务暂不可用，请使用原操作编号核对结果',code:'TENANT_UNAVAILABLE',uncertain:true},503);
}
async function transaction<T>(run:(tx:PoolClient)=>Promise<T>) {
  await ensureTenantSchema();
  return withTransaction(getPool(),async tx=>{await tx.query("SET LOCAL statement_timeout='20s'");return run(tx);});
}
async function tenantRead<T>(run:(tx:PoolClient)=>Promise<T>,signal?:AbortSignal,statementTimeout:'5s'|'20s'='5s') {
  signal?.throwIfAborted();
  await ensureTenantSchema();
  return withOwnedReportClient(getPool(),async tx=>{
    await tx.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await tx.query(`SET LOCAL statement_timeout='${statementTimeout}'; SET LOCAL lock_timeout='1s'`+(signal?checkReadClientSocket:''));
    const result=await run(tx);await tx.query('COMMIT');return result;
  },signal);
}
const projection=`SELECT t.id,t.name,t.owner_email,u.name AS owner_name,t.authorized_until,t.enabled,t.version,t.created_at,t.updated_at,
  COALESCE(s.enabled,true) AS enterprise_enabled,e.entitlement_name,e.seat_limit,COALESCE(e.feature_policy,'{}') AS feature_policy,
  CASE WHEN NOT t.enabled OR NOT COALESCE(s.enabled,true) THEN 'suspended'
    WHEN t.authorized_until IS NOT NULL AND t.authorized_until<=now() THEN 'expired' ELSE 'active' END AS status,
  (CASE WHEN NOT u.banned AND (u.account_expires_at IS NULL OR u.account_expires_at>now()) THEN 1 ELSE 0 END+
    (SELECT count(*) FROM app_enterprise_members m JOIN app_users mu ON mu.email=m.email
      WHERE m.enterprise_id=t.id AND m.membership_status='active' AND (m.membership_expires_at IS NULL OR m.membership_expires_at>now())
        AND NOT mu.banned AND (mu.account_expires_at IS NULL OR mu.account_expires_at>now())))::int AS active_members
  FROM app_account_teams t JOIN app_users u ON u.email=t.owner_email
  JOIN app_enterprise_settings s ON s.team_id=t.id LEFT JOIN app_tenant_entitlements e ON e.tenant_id=t.id`;
const iso=(value:Date|string|null):string|null=>value===null?null:new Date(value).toISOString();
function summary(r:Record<string,any>):TenantSummary {
  return {tenantId:r.id,name:r.name,owner:{email:r.owner_email,name:r.owner_name},status:r.status,
    entitlementName:r.entitlement_name??null,validUntil:iso(r.authorized_until),seatLimit:r.seat_limit??null,
    featurePolicy:r.feature_policy,version:r.version,activeMembers:r.active_members,
    createdAt:iso(r.created_at)!,updatedAt:iso(r.updated_at)!,creationCount:null,lastActivityAt:null};
}
const presentTablesByPool = new WeakMap<object, Set<string>>();
async function tablePresent(tx: PoolClient, name: string) {
  const pool = getPool();
  const cached = presentTablesByPool.get(pool);
  if (cached?.has(name)) return true;
  const present = !!(await tx.query("SELECT to_regclass($1) IS NOT NULL AS present", [name])).rows[0].present;
  if (present) {
    if (cached) cached.add(name);
    else presentTablesByPool.set(pool, new Set([name]));
  }
  return present;
}
async function creationTable(tx:PoolClient) {return tablePresent(tx, 'app_creation_records');}
async function attachTenantActivity(tx:PoolClient,items:TenantSummary[],dates:TenantDateWindow,creationExists?:boolean) {
  if(!items.length||!(creationExists??await creationTable(tx)))return;
  const activity=await readTenantPageActivity(tx,items.map(t=>t.tenantId),dates);
  for(const tenant of items){const row=activity.get(tenant.tenantId);tenant.creationCount=row?.n??0;tenant.lastActivityAt=iso(row?.last??null);}
}
export function tenantDates(filters:Pick<TenantFilters,'from'|'to'>) {
  const day=86400000,today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  const to=filters.to||today,from=filters.from||new Date(Date.parse(to)-6*day).toISOString().slice(0,10);
  if(from>to||Date.parse(to)-Date.parse(from)>366*day)throw new TeamError('日期范围须在一年内',400);
  return {from,to,start:new Date(`${from}T00:00:00+08:00`).toISOString(),end:new Date(Date.parse(`${to}T00:00:00+08:00`)+day).toISOString()};
}
async function tenantList(tx:PoolClient,filters:TenantFilters,dates:TenantDateWindow,creationExists?:boolean):Promise<TenantList> {
    const hasQuery = filters.q.length > 0;
    const q = hasQuery ? `%${filters.q.replace(/[\\%_]/g,'\\$&')}%` : '';
    const baseWhere = `${hasQuery ? '(t.name ILIKE $1 OR t.owner_email ILIKE $1 OR u.name ILIKE $1)' : '$1::text=$1::text'} AND ($2::text IS NULL
      OR ($2='suspended' AND (NOT t.enabled OR NOT COALESCE(s.enabled,true)))
      OR ($2='expired' AND t.enabled AND COALESCE(s.enabled,true) AND t.authorized_until IS NOT NULL AND t.authorized_until<=now())
      OR ($2='active' AND t.enabled AND COALESCE(s.enabled,true) AND (t.authorized_until IS NULL OR t.authorized_until>now()))
      OR ($2='expiring' AND t.enabled AND COALESCE(s.enabled,true) AND t.authorized_until>now() AND t.authorized_until<=now()+interval '7 days'))`;
    const params=[q,filters.status||null];
    const total=Number((await tx.query(`SELECT count(*)::int n FROM app_account_teams t JOIN app_users u ON u.email=t.owner_email JOIN app_enterprise_settings s ON s.team_id=t.id WHERE ${baseWhere}`,params)).rows[0].n);
    const order=filters.sort==='name'?'lower(t.name),t.id':'t.created_at DESC,t.id';
    const offset=(filters.page-1)*filters.size;
    const rows=offset>=total?[]:(await tx.query(`WITH paged AS MATERIALIZED (
      SELECT t.id FROM app_account_teams t JOIN app_users u ON u.email=t.owner_email JOIN app_enterprise_settings s ON s.team_id=t.id
      WHERE ${baseWhere} ORDER BY ${order} LIMIT $3 OFFSET $4
    ) ${projection} JOIN paged p ON p.id=t.id ORDER BY ${order}`,[...params,filters.size,offset])).rows;
    const items=rows.map(summary);await attachTenantActivity(tx,items,dates,creationExists);
    return {items,total,page:filters.page,size:filters.size,appliedFilters:filters,generatedAt:new Date().toISOString(),scope:'platform',availability:'available'};
}
export async function listTenants(filters:TenantFilters,signal?:AbortSignal):Promise<TenantList> {
  const dates=tenantDates(filters);
  return tenantRead(tx=>tenantList(tx,filters,dates),signal);
}
export async function tenantDetail(id:string,projectionKind:Exclude<TenantDetailProjection,'supervisors'>='full',signal?:AbortSignal,memberPage?:TenantMemberPageQuery) {
  return tenantRead(async tx=>{
    const row=(await tx.query(`${projection} WHERE t.id=$1`,[id])).rows[0];
    if(!row)throw new TeamError('租户不存在',404);
    const full=projectionKind==='full',readMembers=full||projectionKind==='members';
    const directory=readMembers?await readPlatformMembers(tx,id,full?undefined:memberPage):{members:[],roles:[]};
    const audit=full||projectionKind==='audit'?(await tx.query(`SELECT command_id AS id,actor,action,changes,created_at FROM app_tenant_commands WHERE tenant_id=$1
      UNION ALL SELECT id,actor,action,changes,created_at FROM app_enterprise_audit WHERE enterprise_id=$1
      ORDER BY created_at DESC,id DESC LIMIT 100`,[id])).rows.map(row=>({...row,reason:row.changes?.reason??row.changes?.after?.reason??null})):[];
    const tenant=summary(row);
    let consumedCredits:number|null=null;
    const recorded=full&&await creationTable(tx);
    if(recorded)await attachTenantActivity(tx,[tenant],tenantDates({}),true);
    if(recorded&&await tablePresent(tx,'app_creation_links')){
      const money=(await tx.query(`SELECT sum(b.charged_credits)::int AS n FROM app_billing_operations b
        WHERE b.state='settled' AND EXISTS(SELECT 1 FROM app_creation_links l JOIN app_creation_records c ON c.id=l.creation_id
          WHERE c.tenant_id=$1 AND c.scope_kind='tenant' AND l.target_type='billing' AND l.target_id=b.id AND c.payer_account_id=b.email)`,[id])).rows[0];
      consumedCredits=money.n??null;
    }
    return {tenant,...directory,audit,usage:{confirmedCreations:tenant.creationCount,consumedCredits},generatedAt:new Date().toISOString()};
  },signal);
}
export async function tenantSupervisorOptions(id:string,query:TenantMemberPageQuery,signal?:AbortSignal) {
  return tenantRead(async tx=>{
    if(!(await tx.query('SELECT 1 FROM app_enterprise_settings WHERE team_id=$1',[id])).rowCount)throw new TeamError('租户不存在',404);
    return readPlatformSupervisors(tx,id,query);
  },signal);
}
export async function tenantCommandResult(actor:TeamActor,commandId:string,signal?:AbortSignal) {
  return tenantRead(async tx=>{
    const row=(await tx.query('SELECT result FROM app_tenant_commands WHERE command_id=$1 AND actor=$2',[commandId,actor.email])).rows[0];
    if(!row)throw new TeamError('操作结果尚未记录，请使用原操作编号重试',404);
    return {...row.result,replayed:true};
  },signal);
}
/** Tenant creation only needs the exact existing team and its activation bit. */
export async function tenantOwnerLookup(email:string,signal?:AbortSignal){
  return tenantRead(async tx=>{
    const row=(await tx.query<{id:string;name:string;enterprise_id:string|null}>(`SELECT t.id,t.name,s.team_id AS enterprise_id
      FROM app_account_teams t LEFT JOIN app_enterprise_settings s ON s.team_id=t.id WHERE t.owner_email=$1`,[email])).rows[0];
    return {email,team:row?{id:row.id,name:row.name}:null,activeTenant:row?.enterprise_id??null};
  },signal);
}
async function replay(tx:PoolClient,actor:TeamActor,id:string,fingerprint:string) {
  const old=(await tx.query('SELECT actor,fingerprint,result FROM app_tenant_commands WHERE command_id=$1',[id])).rows[0];
  if(!old)return null;
  if(old.actor!==actor.email||old.fingerprint!==fingerprint)throw new TeamError('操作编号已用于其他请求',409);
  return {...old.result,replayed:true};
}
export async function createTenant(actor:TeamActor,command:z.infer<typeof createTenantSchema>) {
  if(!actor.admin)throw new TeamError('需要平台管理权限');
  const fingerprint=createHash('sha256').update(JSON.stringify(command)).digest('hex');
  return transaction(async tx=>{
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('naumi-team-management'))");
    const oldResult=await replay(tx,actor,command.commandId,fingerprint);if(oldResult)return oldResult;
    if(command.validUntil&&Date.parse(command.validUntil)<=Date.now())throw new TeamError('新授权期限须晚于当前时间',400);
    const owner=(await tx.query('SELECT email,banned,account_expires_at FROM app_users WHERE email=$1 FOR SHARE',[command.ownerEmail])).rows[0];
    if(!owner||owner.banned||owner.account_expires_at&&new Date(owner.account_expires_at).getTime()<=Date.now())throw new TeamError('负责人须为有效的已有账号',400);
    if((await tx.query('SELECT 1 FROM app_account_team_members WHERE email=$1',[command.ownerEmail])).rowCount)throw new TeamError('负责人已有旧团队子账号身份，请先解除原归属',409);
    if((await tx.query('SELECT 1 FROM app_enterprise_members WHERE email=$1',[command.ownerEmail])).rowCount)throw new TeamError('负责人已有企业成员身份，请先明确解除原归属',409);
    const existing=(await tx.query('SELECT id,name FROM app_account_teams WHERE owner_email=$1 FOR UPDATE',[command.ownerEmail])).rows[0];
    if(existing&&command.reuseTeamId!==existing.id)throw new TeamError(`负责人已有团队，请明确选择复用：${existing.id}`,409);
    if(!existing&&command.reuseTeamId)throw new TeamError('所选团队与负责人不匹配',409);
    const tenantId=existing?.id||randomUUID();
    if(existing&&(await tx.query('SELECT 1 FROM app_enterprise_settings WHERE team_id=$1',[tenantId])).rowCount)throw new TeamError('该团队已开通企业，请进入租户详情维护',409);
    const legacy=(await tx.query('SELECT email FROM app_account_team_members WHERE team_id=$1',[tenantId])).rows;
    if(legacy.length)throw new TeamError('既有团队包含成员，请先使用企业初始化流程确认组织关系',409);
    if(existing)await tx.query('UPDATE app_account_teams SET name=$2,authorized_until=$3,enabled=true,version=version+1,updated_at=now() WHERE id=$1',[tenantId,command.name,command.validUntil]);
    else {await assertAccountCanJoinEnterprise(tx,command.ownerEmail);await tx.query('INSERT INTO app_account_teams(id,name,owner_email,authorized_until) VALUES($1,$2,$3,$4)',[tenantId,command.name,command.ownerEmail,command.validUntil]);}
    await tx.query('INSERT INTO app_enterprise_settings(team_id) VALUES($1)',[tenantId]);
    await tx.query(`INSERT INTO app_team_access_grants(email,scope,expires_at,created_by,updated_by) VALUES($1,'owned',$2,$3,$3)
      ON CONFLICT(email) DO UPDATE SET expires_at=excluded.expires_at,enabled=true,revoked_at=NULL,starts_at=now(),version=app_team_access_grants.version+1,updated_by=excluded.updated_by,updated_at=now()`,[command.ownerEmail,command.validUntil,actor.email]);
    await tx.query('INSERT INTO app_tenant_entitlements(tenant_id,entitlement_name,seat_limit,feature_policy,updated_by) VALUES($1,$2,$3,$4::jsonb,$5)',[tenantId,command.entitlementName,command.seatLimit,JSON.stringify(command.featurePolicy),actor.email]);
    const version=(await tx.query('SELECT version FROM app_account_teams WHERE id=$1',[tenantId])).rows[0].version;
    const result={ok:true,tenantId,replayed:false,version};
    await tx.query("INSERT INTO app_tenant_commands(command_id,tenant_id,actor,fingerprint,action,result,changes) VALUES($1,$2,$3,$4,'create',$5::jsonb,$6::jsonb)",[command.commandId,tenantId,actor.email,fingerprint,JSON.stringify(result),JSON.stringify({before:null,after:command})]);
    return result;
  });
}
export async function updateTenant(actor:TeamActor,id:string,command:z.infer<typeof updateTenantSchema>) {
  if(!actor.admin)throw new TeamError('需要平台管理权限');
  const fingerprint=createHash('sha256').update(JSON.stringify({id,...command})).digest('hex');
  return transaction(async tx=>{
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('naumi-team-management'))");
    const oldResult=await replay(tx,actor,command.commandId,fingerprint);if(oldResult)return oldResult;
    await tx.query('SELECT id FROM app_account_teams WHERE id=$1 FOR UPDATE',[id]);
    const before=(await tx.query(`${projection} WHERE t.id=$1`,[id])).rows[0];if(!before)throw new TeamError('租户不存在',404);
    if(before.version!==command.expectedVersion)throw new TeamError('租户资料已更新，请刷新后重试',409);
    // Existing extension keys are opaque migration facts: keep their exact
    // values, while only the canonical catalog can introduce/change features.
    const knownKeys=new Set(ALL_FEATURE_IDS),previousPolicy=before.feature_policy||{};
    for(const key of new Set([...Object.keys(previousPolicy),...Object.keys(command.featurePolicy)]))if(!knownKeys.has(key)&&(!Object.hasOwn(previousPolicy,key)||!Object.hasOwn(command.featurePolicy,key)||command.featurePolicy[key]!==previousPolicy[key]))throw new TeamError('既有扩展权益不可新增、修改或删除',400);
    if(command.seatLimit!==null&&command.seatLimit<before.active_members)throw new TeamError(`席位不能少于当前有效人数 ${before.active_members}`,409);
    if(command.status==='active'&&command.validUntil&&Date.parse(command.validUntil)<=Date.now())throw new TeamError('恢复前须更新授权期限',409);
    await tx.query('UPDATE app_account_teams SET name=$2,authorized_until=$3,enabled=$4,version=version+1,updated_at=clock_timestamp() WHERE id=$1',[id,command.name,command.validUntil,command.status==='active']);
    await tx.query('UPDATE app_enterprise_settings SET enabled=$2 WHERE team_id=$1',[id,command.status==='active']);
    await tx.query(`INSERT INTO app_tenant_entitlements(tenant_id,entitlement_name,seat_limit,feature_policy,updated_by) VALUES($1,$2,$3,$4::jsonb,$5)
      ON CONFLICT(tenant_id) DO UPDATE SET entitlement_name=excluded.entitlement_name,seat_limit=excluded.seat_limit,feature_policy=excluded.feature_policy,updated_by=excluded.updated_by,updated_at=clock_timestamp()`,[id,command.entitlementName,command.seatLimit,JSON.stringify(command.featurePolicy),actor.email]);
    await tx.query(`UPDATE app_team_access_grants SET expires_at=$2,version=version+1,updated_by=$3,updated_at=clock_timestamp() WHERE email=$1`,[before.owner_email,command.validUntil,actor.email]);
    const result={ok:true,tenantId:id,version:before.version+1,replayed:false};
    await tx.query("INSERT INTO app_tenant_commands(command_id,tenant_id,actor,fingerprint,action,result,changes) VALUES($1,$2,$3,$4,'update',$5::jsonb,$6::jsonb)",[command.commandId,id,actor.email,fingerprint,JSON.stringify(result),JSON.stringify({before:summary(before),after:command,reason:command.reason})]);
    return result;
  });
}
export async function mutateTenantMember(actor:TeamActor,id:string,command:z.infer<typeof tenantMemberSchema>) {
  if(!actor.admin)throw new TeamError('需要平台管理权限');
  const fingerprint=createHash('sha256').update(JSON.stringify({id,...command})).digest('hex');
  return transaction(async tx=>{
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('naumi-team-management'))");
    const replayed=await replay(tx,actor,command.commandId,fingerprint);if(replayed)return replayed;
    const team=(await tx.query('SELECT * FROM app_account_teams WHERE id=$1 FOR UPDATE',[id])).rows[0];
    if(!team||(await tx.query('SELECT 1 FROM app_enterprise_settings WHERE team_id=$1',[id])).rowCount===0)throw new TeamError('租户不存在',404);
    if(command.email===team.owner_email)throw new TeamError('不能通过成员操作修改最后所有者身份',409);
    const old=(await tx.query('SELECT * FROM app_enterprise_members WHERE email=$1 FOR UPDATE',[command.email])).rows[0];
    if(old&&old.enterprise_id!==id)throw new TeamError('账号已有其他企业身份；本版本不自动迁移归属',409);
    if((old?.version??null)!==command.expectedVersion)throw new TeamError('成员身份已更新，请刷新后重试',409);
    if(command.action==='remove'){
      if(!old)throw new TeamError('成员不存在',404);
      await tx.query("UPDATE app_enterprise_members SET membership_status='suspended',left_at=clock_timestamp(),version=version+1 WHERE enterprise_id=$1 AND email=$2",[id,command.email]);
    }else{
      if(old?.membership_status==='active')throw new TeamError('成员已在企业，请使用组织和岗位编辑',409);
      const user=(await tx.query('SELECT email,banned,account_expires_at FROM app_users WHERE email=$1 FOR SHARE',[command.email])).rows[0];
      if(!user||user.banned||user.account_expires_at&&new Date(user.account_expires_at).getTime()<=Date.now())throw new TeamError('只能加入有效的已有账号',400);
      if((await tx.query('SELECT 1 FROM app_account_teams WHERE owner_email=$1',[command.email])).rowCount)throw new TeamError('企业所有者不能同时作为成员',409);
      const legacy=(await tx.query('SELECT team_id FROM app_account_team_members WHERE email=$1',[command.email])).rows[0];
      if(legacy&&legacy.team_id!==id)throw new TeamError('账号存在旧团队身份，须先明确处理原归属',409);
      const entitlement=(await tx.query('SELECT seat_limit FROM app_tenant_entitlements WHERE tenant_id=$1',[id])).rows[0];
      const current=(await tx.query(`${projection} WHERE t.id=$1`,[id])).rows[0];
      if(entitlement?.seat_limit!==null&&entitlement?.seat_limit!==undefined&&current.active_members>=entitlement.seat_limit)throw new TeamError('企业有效成员已达席位上限',409);
      if(command.employment==='permanent'&&command.expiresAt!==null)throw new TeamError('正式员工企业身份有效期须为永久',400);
      if(command.employment==='intern'&&(!command.expiresAt||Date.parse(command.expiresAt)<=Date.now()||team.authorized_until&&Date.parse(command.expiresAt)>new Date(team.authorized_until).getTime()))throw new TeamError('实习生须设置企业授权范围内的未来有效期',400);
      const nodes=(await tx.query('SELECT email,supervisor_email,role_id,employment,version FROM app_enterprise_members WHERE enterprise_id=$1',[id])).rows;
      const roles=(await tx.query('SELECT id,name,level,manage_members,view_records,version FROM app_enterprise_roles WHERE enterprise_id=$1',[id])).rows;
      const next={email:command.email,supervisor_email:command.supervisorEmail,role_id:command.roleId,employment:command.employment,version:(old?.version??-1)+1};
      validateHierarchy(team.owner_email,[...nodes.filter(n=>n.email!==command.email),next],roles);
      await assertAccountCanJoinEnterprise(tx,command.email);
      await tx.query(`INSERT INTO app_enterprise_members(enterprise_id,email,supervisor_email,role_id,employment,membership_expires_at)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(enterprise_id,email) DO UPDATE SET supervisor_email=excluded.supervisor_email,
        role_id=excluded.role_id,employment=excluded.employment,membership_expires_at=excluded.membership_expires_at,
        membership_status='active',left_at=NULL,version=app_enterprise_members.version+1`,[id,command.email,command.supervisorEmail,command.roleId,command.employment,command.expiresAt]);
    }
    const result={ok:true,tenantId:id,email:command.email,replayed:false,version:(old?.version??-1)+1};
    const after=(await tx.query('SELECT email,supervisor_email,role_id,employment,membership_status,membership_expires_at,version FROM app_enterprise_members WHERE enterprise_id=$1 AND email=$2',[id,command.email])).rows[0];
    await tx.query('INSERT INTO app_tenant_commands(command_id,tenant_id,actor,fingerprint,action,result,changes) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)',[command.commandId,id,actor.email,fingerprint,'member-'+command.action,JSON.stringify(result),JSON.stringify({before:old??null,after,reason:command.reason})]);
    return result;
  });
}
async function platformMetrics(tx:PoolClient,dates:TenantDateWindow,present:boolean) {
  const totals=(await tx.query(`SELECT count(*)::int total,
    count(*) FILTER(WHERE COALESCE(t.enabled,true) AND COALESCE(s.enabled,true)
      AND t.authorized_until>now() AND t.authorized_until<=now()+interval '7 days')::int expiring
    FROM app_account_teams t JOIN app_users owner ON owner.email=t.owner_email JOIN app_enterprise_settings s ON s.team_id=t.id`)).rows[0];
  const activity=present?await readOverviewActivity(tx,dates):null;
  return {metrics:{tenants:totals.total,expiring:totals.expiring,activeTenants:activity?.active??null,creations:activity?.creations??null,
    needsReview:activity?.review??null,failed:activity?.failed??null},trend:activity?.trend??null};
}
export async function saasOverviewMetrics(filters:Pick<TenantFilters,'from'|'to'>,signal?:AbortSignal) {
  const dates=tenantDates(filters);
  return tenantRead(async tx=>({...await platformMetrics(tx,dates,await creationTable(tx)),generatedAt:new Date().toISOString()}),signal,'20s');
}
export async function saasOverview(filters:TenantFilters,signal?:AbortSignal) {
  const dates=tenantDates(filters);
  return tenantRead(async tx=>{
    const present=await creationTable(tx),tenants=await tenantList(tx,{...filters,size:10},dates,present);
    return {...await platformMetrics(tx,dates,present),tenants,generatedAt:new Date().toISOString()};
  },signal,'20s');
}
