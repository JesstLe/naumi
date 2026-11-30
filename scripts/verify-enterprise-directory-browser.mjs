import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {readFileSync,mkdirSync} from 'node:fs';
import path from 'node:path';
const creditsBaseline=process.argv.includes('--credits-baseline');
const creditsOut='output/admin-account-credits-20261130';mkdirSync(creditsOut,{recursive:true});

const baseline=process.argv.includes('--baseline'),a={id:'sample-a',name:'企业 A',owner_email:'owner@example.test',owner:true,authorized_until:null},
 b={...a,id:'sample-b',name:'企业 B'};
const members=(count,prefix)=>Array.from({length:count},(_,i)=>({email:`${prefix}-${i+1}@example.test`,name:`${prefix} ${i+1}`,
 supervisor_email:i===0?`${prefix}-${count}@example.test`:a.owner_email,position:i>=count-3?'包装设计':'电商设计-美工',
 role_id:null,role_name:'成员',level:999,employment:'permanent',version:1,management_version:1,banned:false,
 membership_status:'active',membership_expires_at:null,available:18,consumed:4,artworks:2,legacy_metrics_state:'recorded',account_role:'user',canManage:true}));
const data=new Map([[a.id,{enterprise:a,members:members(1801,'甲')}],[b.id,{enterprise:b,members:members(4,'乙')}]]);
const snapshots=id=>({...data.get(id),roles:[],actor:{owner:true,manageMembers:true,viewRecords:true,canManageIdentity:id===a.id,level:0,scopeLabel:'本企业'},
 ownerAvailable:null,entitlement:{name:null,seatLimit:null,featurePolicy:{}}});
const asset=await build({stdin:{contents:`
 import React from 'react';import {createRoot} from 'react-dom/client';
 import {EnterpriseConsole} from '@/components/enterprise/enterprise-console';
 import {BiDashboard} from '@/components/admin/bi/dashboard';
 const query=new URLSearchParams(location.search);
 createRoot(document.getElementById('root')).render(query.has('platform')?<BiDashboard initialSection='users' embedded/>:<EnterpriseConsole initialQuery={{view:query.get('view')||'members',tenantId:query.get('tenantId')||undefined}} identityAuthorityEnabled={query.has('identityAuthority')}/>);
 `,loader:'tsx',resolveDir:process.cwd()},bundle:true,write:false,jsx:'automatic',platform:'browser',format:'iife',
 define:{'process.env.NODE_ENV':'"development"','process.env':'{}'},
 outfile:'output/enterprise-directory-browser/app.js',plugins:[{name:'isolated-enterprise-fixture',setup(plugin){
  if(creditsBaseline)plugin.onLoad({filter:/src[\\/]components[\\/](?:enterprise[\\/](?:enterprise-console|enterprise-member-directory)|admin[\\/]bi[\\/](?:dashboard|user-manager))\.tsx$/},args=>({contents:readFileSync(path.join(creditsOut,'baseline',path.relative(process.cwd(),args.path)),'utf8'),loader:'tsx',resolveDir:path.dirname(args.path)}));
  plugin.onResolve({filter:/^next\/navigation$/},args=>({path:args.path,namespace:'navigation-fixture'}));
  plugin.onLoad({filter:/.*/,namespace:'navigation-fixture'},()=>({contents:`export const useRouter=()=>({replace:url=>history.replaceState({},'',url),push:url=>history.pushState({},'',url)}),useSearchParams=()=>new URLSearchParams(location.search),usePathname=()=>location.pathname;`}));
  plugin.onResolve({filter:/^(?:@\/lib\/(?:site-control\/client|auth-context|supabase)|@\/components\/(?:admin\/bi\/user-usage|saas\/(?:tenant-usage-panel|creation-browser))|\.\/(?:enterprise-health|enterprise-artworks|enterprise-history-usage|enterprise-saas-overview|identity-manager))$/},
   args=>({path:args.path,namespace:'fixture'}));
  plugin.onLoad({filter:/.*/,namespace:'fixture'},args=>({resolveDir:process.cwd(),contents:args.path.endsWith('/client')?`
   export function useSiteProfile(){return new URLSearchParams(location.search).has('dedicated')?{mode:'enterprise',policy:{brand:'测试'}}:{mode:'shared'}}
   `:args.path.endsWith('/auth-context')?`export function useAuth(){return {ready:true,user:{email:'owner@example.test',name:'Fixture'}}}`:
   args.path.endsWith('/supabase')?`export async function authHeader(){return {}}`:`
   import {createElement} from 'react';
   export const UserUsage=()=>null,TenantUsagePanel=()=>null,CreationBrowser=()=>null,EnterpriseHealthPanel=()=>null,
    EnterpriseArtworks=()=>null,EnterpriseHistoryUsage=()=>null,EnterpriseSaasOverview=()=>null,EnterpriseEntitlement=()=>null,
    IdentityManager=({enterpriseId})=>createElement('div',{'data-testid':'identity-manager-fixture'},enterpriseId);`}));
 }}]});
const reads=[],tags=new Map([[a.id,'"fixture-alpha"'],[b.id,'"fixture-beta"']]);
let hold=false,held,aborts=0,denied=false,plain=baseline,zeroBodies=0;
const creditPosts=[],creditIds=new Set();let creditAvailable=18,creditVersion=1,creditPage=1,dropCreditResponse=false,denyCreditRetry=false;
const creditWallet=email=>({email,name:'积分测试成员',principal:creditAvailable+7,reserved:7,available:creditAvailable,managementVersion:creditVersion,memberVersion:1,page:creditPage,hasMore:creditPage===1,actor:'owner@example.test',ledger:[{id:'ledger-page-'+creditPage,delta:creditPage===1?18:-2,kind:'grant',reason:creditPage===1?'管理员调整积分':'历史消费',createdAt:'2026-11-30T03:00:00Z',expiresAt:null}]});

const send=(res,value,status=200,headers={})=>{if(!res.destroyed)res.writeHead(status,{'content-type':'application/json','cache-control':'private, no-store',...headers}).end(value===null?'':JSON.stringify(value));};
const server=createServer((req,res)=>{
 const url=new URL(req.url,'http://fixture'),id=url.searchParams.get('enterpriseId');
 if(['/api/enterprise/members','/api/admin/bi/users'].includes(url.pathname)){
  if(req.method==='GET'){creditPage=Number(url.searchParams.get('page')||1);return send(res,creditWallet(url.searchParams.get('email')));}
  let raw='';req.on('data',b=>raw+=b);req.on('end',()=>{const command=JSON.parse(raw);creditPosts.push(command);
   if(denyCreditRetry){denyCreditRetry=false;return send(res,{error:'请重新登录'},401);}
   if(!creditIds.has(command.id)){creditAvailable=command.action==='set-balance'?command.targetBalance:creditAvailable+command.delta;creditVersion++;creditIds.add(command.id);}
   if(dropCreditResponse){dropCreditResponse=false;return res.writeHead(200,{'content-type':'application/json'}).end('{');}return send(res,{ok:true});
  });return;
 }
 if(url.pathname==='/api/admin/bi')return send(res,{section:'users',rows:[{email:'fixture-member@example.test',name:'积分测试成员',available:creditAvailable,reserved:7,role:'user',management_version:creditVersion}],total:1,page:1,size:30,generatedAt:new Date().toISOString(),query:{from:'2026-11-01',to:'2026-11-30'}});
 if(url.pathname==='/api/enterprise'){
  if(!id)return send(res,{enterprises:[a,b]});
  const tag=req.headers['if-none-match']||null;reads.push({id,tag});
  if(id===a.id&&hold){held=res;res.once('close',()=>{if(!res.writableFinished)aborts++;});return;}
  if(id===b.id&&denied)return send(res,{error:'企业权限已撤销'},403);
  const current=tags.get(id);
  if(!plain&&tag===current){zeroBodies++;return send(res,null,304,{etag:current});}
  return send(res,snapshots(id),200,plain?{}:{etag:'W/'+current});
 }
 if(url.pathname==='/api/enterprise/saas-overview')return send(res,{activities:[]});
 const file=asset.outputFiles.find(f=>f.path.replaceAll('\\','/').endsWith(url.pathname)&&url.pathname!=='/');
 if(file){res.writeHead(200,{'content-type':url.pathname.endsWith('.css')?'text/css':'text/javascript'}).end(file.contents);return;}
 res.writeHead(200,{'content-type':'text/html; charset=utf-8'}).end('<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>');
});
async function until(check,message){const end=Date.now()+6000;while(!await check()){assert.ok(Date.now()<end,message);await delay(25);}}
let browser;
try{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({channel:process.platform==='win32'?'msedge':undefined,headless:true});
 const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(10000);
 await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 const rows=page.locator('table tbody tr'),refresh=page.getByRole('button',{name:'刷新数据'});
 await page.goto(origin+'/enterprise');
 try{await rows.first().waitFor();}catch(error){
  console.error(JSON.stringify({files:asset.outputFiles.map(f=>f.path),reads,errors,body:(await page.locator('body').innerText()).slice(0,400)}));
  throw error;
 }
 const refreshResponse=()=>{
  const received=page.waitForResponse(r=>new URL(r.url()).searchParams.has('enterpriseId'));
  return Promise.all([received,refresh.click()]).then(([r])=>r);
 };
 assert.equal(await rows.count(),baseline?1801:50);
 if(baseline){
  assert.equal((await refreshResponse()).status(),200);assert.equal(reads.at(-1).tag,null);
  console.log('ENTERPRISE_DIRECTORY_BROWSER_BASELINE=PASS RENDERED_ROWS=1801 DUPLICATE_RESPONSE=200');
 }else{
  assert.match(await rows.first().innerText(),/甲 1801/);
  await page.getByLabel('搜索成员').fill('甲 1801');assert.equal(await rows.count(),1);
  assert.match(await rows.first().innerText(),/甲 1801/);await page.getByLabel('搜索成员').fill('');assert.equal(await rows.count(),50);
  await page.getByRole('button',{name:'下一页'}).click();assert.match(await rows.first().innerText(),/甲 51/);
  assert.equal((await refreshResponse()).status(),304);assert.equal(zeroBodies,1);assert.equal(reads.at(-1).tag,tags.get(a.id));
  assert.match(await rows.first().innerText(),/甲 51/);
  hold=true;const clicking=refresh.click();await until(()=>held,'held tenant request did not start');await clicking;
  await page.getByLabel('当前企业').selectOption(b.id);await until(()=>aborts===1,'tenant switch did not cancel previous request');
  await page.getByRole('button',{name:'组织与成员'}).click();await rows.first().waitFor();
  assert.match(await rows.first().innerText(),/乙 1/);assert.equal(reads.find(r=>r.id===b.id).tag,null);
  denied=true;assert.equal((await refreshResponse()).status(),403);
  await page.getByRole('alert').filter({hasText:'企业权限已撤销'}).waitFor();assert.equal(await rows.count(),0);
  denied=false;const retry=page.waitForResponse(r=>new URL(r.url()).searchParams.has('enterpriseId'));
  await page.getByRole('button',{name:'重试',exact:true}).click();assert.equal((await retry).status(),200);
  assert.equal(reads.at(-1).tag,null);await rows.first().waitFor();
  // An old server can still return full untagged snapshots. Dedicated filters
  // operate on all members and restart paging rather than filtering one page.
  hold=false;plain=true;await page.goto(origin+'/enterprise?dedicated=1');await rows.first().waitFor();
  await page.getByRole('button',{name:'下一页'}).click();await page.getByLabel('岗位筛选').selectOption('包装设计');
  assert.equal(await rows.count(),3);assert.match(await rows.first().innerText(),/甲 1799/);
  await rows.first().getByRole('button',{name:'账号与积分'}).click();
  await page.getByLabel('成员账号操作').selectOption('adjust');
  assert.equal(await page.getByLabel('积分增减').getAttribute('min'),'-18');
  assert.equal((await refreshResponse()).status(),200);assert.equal(reads.at(-1).tag,null);
  const identityNav=page.getByRole('button',{name:'组织与权限',exact:true});
  await page.goto(origin+'/enterprise?view=identity');
  await page.waitForURL(url=>url.searchParams.get('view')==='overview');
  assert.equal(await identityNav.count(),0);
  await page.goto(origin+'/enterprise?view=identity&identityAuthority=1');
  await identityNav.waitFor();
  const identityContent=page.getByTestId('identity-manager-fixture');
  await identityContent.waitFor();
  assert.equal(await identityContent.textContent(),a.id);
  await page.goto(origin+'/enterprise?view=identity&identityAuthority=1&tenantId='+b.id);
  await page.waitForURL(url=>url.searchParams.get('view')==='overview');
  assert.equal(await identityNav.count(),0);
  await page.goto(origin+'/enterprise?dedicated=1');await rows.first().waitFor();
  if(creditsBaseline){
   assert.equal(await rows.first().getByRole('button',{name:'积分',exact:true}).count(),0);
   await rows.first().getByRole('button',{name:'账号与积分'}).click();
   await page.screenshot({path:creditsOut+'/BASELINE_DESKTOP.png',fullPage:true});
   console.log('CREDIT_ENTRY_BASELINE=REPRODUCED HIDDEN_IN_ACCOUNT_ACTION=1');
  }else{
   const enterCredits=async()=>{await rows.first().getByRole('button',{name:'积分',exact:true}).click();await page.getByRole('region',{name:'积分管理',exact:true}).getByText('可用积分',{exact:true}).waitFor();};
   await enterCredits();let panel=page.getByRole('region',{name:'积分管理',exact:true});
   await panel.getByRole('button',{name:'下一页'}).click();await panel.getByText('历史消费',{exact:true}).waitFor();
   await panel.getByRole('button',{name:'上一页'}).click();await panel.getByText('管理员调整积分',{exact:true}).waitFor();
   await panel.screenshot({path:creditsOut+'/MODIFIED_DESKTOP.png'});
   await panel.getByLabel('增加数量').fill('12');await panel.getByLabel('调整原因').fill('用户授权补充积分');
   await panel.getByRole('button',{name:'确认调整内容',exact:true}).click();
   await panel.getByRole('button',{name:'返回修改',exact:true}).click();assert.equal(creditPosts.length,0);
   await panel.getByRole('button',{name:'确认调整内容',exact:true}).click();dropCreditResponse=true;
   await panel.getByRole('button',{name:'确认调整',exact:true}).click();await panel.getByRole('button',{name:'重试同一操作',exact:true}).waitFor();
   assert.equal(await page.getByRole('button',{name:'关闭账号编辑'}).isDisabled(),true);
   assert.equal(await panel.getByRole('button',{name:'返回修改',exact:true}).isDisabled(),true);
   const original=creditPosts.at(-1);denyCreditRetry=true;await panel.getByRole('button',{name:'重试同一操作',exact:true}).click();await panel.getByRole('alert').filter({hasText:'请重新登录'}).waitFor();assert.equal(await panel.getByRole('button',{name:'返回修改',exact:true}).isDisabled(),true);
   page.once('dialog',dialog=>dialog.accept());await page.reload();await rows.first().waitFor();await enterCredits();panel=page.getByRole('region',{name:'积分管理',exact:true});
   await panel.getByRole('button',{name:'重试同一操作',exact:true}).click();await until(()=>creditPosts.length===3,'same operation retry missing');assert.ok(creditPosts.every(command=>JSON.stringify(command)===JSON.stringify(original)));assert.equal(creditAvailable,30);
   await page.getByText('成员积分已更新',{exact:true}).waitFor();await enterCredits();panel=page.getByRole('region',{name:'积分管理',exact:true});
   await panel.getByRole('button',{name:'扣减积分',exact:true}).click();await panel.getByLabel('扣减数量').fill('5');await panel.getByLabel('调整原因').fill('用户授权扣减积分');
   assert.equal(await panel.getByLabel('新增积分有效期（月）').count(),0);
   await panel.getByRole('button',{name:'确认调整内容',exact:true}).click();await panel.getByRole('button',{name:'确认调整',exact:true}).click();await until(()=>creditAvailable===25,'deduction missing');
   await page.getByText('成员积分已更新',{exact:true}).waitFor();await enterCredits();panel=page.getByRole('region',{name:'积分管理',exact:true});
   await panel.getByRole('button',{name:'设定余额',exact:true}).click();await panel.getByLabel('目标可用积分').fill('0');await panel.getByLabel('调整原因').fill('用户授权清零可用积分');
   await panel.getByRole('button',{name:'确认调整内容',exact:true}).click();await panel.getByRole('button',{name:'确认调整',exact:true}).click();await until(()=>creditAvailable===0,'zero target missing');
   assert.equal(creditPosts.at(-1).action,'set-balance');assert.equal(creditPosts.at(-1).expectedPrincipal,32);assert.equal(creditPosts.at(-1).expectedReserved,7);
   await page.setViewportSize({width:390,height:844});await page.goto(origin+'/enterprise?dedicated=1');await rows.first().waitFor();await enterCredits();panel=page.getByRole('region',{name:'积分管理',exact:true});
   await panel.getByRole('button',{name:'设定余额',exact:true}).click();await panel.getByLabel('目标可用积分').fill('99999');await panel.getByLabel('调整原因').fill('按授权设定目标余额');
   await panel.scrollIntoViewIfNeeded();await panel.screenshot({path:creditsOut+'/MODIFIED_MOBILE.png'});
   const bounds=await panel.boundingBox();assert.ok(bounds.x>=0&&bounds.x+bounds.width<=390,'credit panel clipped on mobile');
   await panel.getByRole('button',{name:'确认调整内容',exact:true}).click();await panel.getByRole('button',{name:'确认调整',exact:true}).click();await until(()=>creditAvailable===99999,'target balance missing');
   await page.setViewportSize({width:1280,height:900});await page.goto(origin+'/admin/center?platform=1');
   await page.getByRole('button',{name:'积分管理',exact:true}).first().click();panel=page.getByRole('region',{name:'积分管理',exact:true});await panel.getByText('可用积分',{exact:true}).waitFor();
   await panel.getByLabel('增加数量').fill('1');await panel.getByLabel('调整原因').fill('平台账号增加积分');await panel.getByRole('button',{name:'确认调整内容',exact:true}).click();
   await page.screenshot({path:creditsOut+'/MODIFIED_PLATFORM.png',fullPage:true});await panel.getByRole('button',{name:'确认调整',exact:true}).click();await until(()=>creditAvailable===100000,'platform adjustment missing');
   console.log('CREDIT_MANAGEMENT_BROWSER=PASS ACTUAL_REACT=1 ENTERPRISE_AND_PLATFORM_ENTRY=1 ADD_DEDUCT_SET_ZERO_99999=1 PAGINATION=1 CANCEL=1 NETWORK_LOSS_AUTH_FAILURE_REFRESH_SAME_ID=1 MOBILE390=1 PROVIDER=FIXTURE');
  }
  assert.deepEqual(errors,[]);
  console.log('ENTERPRISE_DIRECTORY_BROWSER=PASS RENDERED_ROWS=50 NOT_MODIFIED=1 TENANT_ABORT=1 REVOKED_CLEARS=1 FILTER_SCOPE=1 LEGACY_SERVER=1 ACTUAL_REACT=1 IDENTITY_ACCESS=PASS');
 }
}catch(error){console.error(JSON.stringify({creditPosts,creditAvailable,errors:'see page',body:(await browser?.contexts()[0]?.pages()[0]?.locator('body').innerText())?.slice(0,2200)}));throw error;}finally{
 await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
