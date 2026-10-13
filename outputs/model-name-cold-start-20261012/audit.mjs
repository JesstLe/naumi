import { chromium } from '../../node_modules/@playwright/test/index.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
const base='http://120.27.162.85';
const out=path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1'));
await mkdir(out,{recursive:true});
const version=await (await fetch(base+'/api/version')).json();
const config=await (await fetch(base+'/api/config')).json();
const text=await (await fetch(base+'/api/text-models')).json();
const catalogs={};
for(const f of ['canvas.image','canvas.assistant','canvas.text-generate','canvas.expand','canvas.text-edit','canvas.annotate','canvas.ocr']) catalogs[f]=await (await fetch(base+'/api/models?feature='+f)).json();
const user={name:'Cold start audit',email:'cold-start-audit@example.test',plan:'starter',creditsTotal:100,creditsUsed:0,joinedAt:new Date().toISOString(),renewsAt:new Date().toISOString(),invoices:[],canHigh:true};
const art={id:'cold-start-audit-root',title:'只读复现项目',category:'main',createdAt:new Date().toISOString(),status:'completed',image:base+'/demos/suite-demo/suppl-src.png',origin:'canvas',source:'canvas-add',groupId:'cold-start-audit-root',width:1024,height:1024,canvasWidth:320,canvasHeight:320,canvasX:120,canvasY:120,ratio:'1:1',resolution:'1K'};
const features=Object.fromEntries(['image.generate','canvas.image','canvas.expand','canvas.text-edit','canvas.annotate','canvas.text-generate','canvas.assistant','canvas.ocr','tool.cutout'].map(f=>[f,{label:f,enabled:true,unit:'image',prices:{low:{'1K':0},medium:{'1K':0},high:{'1K':0}}}]));
const browser=await chromium.launch({channel:'msedge',headless:true});
const results=[];
try {
 for(const scenario of ['cold-delayed','saved-id-delayed','catalog-failure']){
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  await context.addCookies([{name:'naumi_locale',value:'zh',url:base}]);
  await context.addInitScript(({user,saved})=>{localStorage.setItem('naumi:last-email',user.email);localStorage.setItem('naumi:user:'+user.email,JSON.stringify(user));localStorage.setItem('nv:canvas:last','tree:cold-start-audit-root');if(saved)localStorage.setItem('naumi:text-model','gpt6Astra');},{user,saved:scenario==='saved-id-delayed'});
  const page=await context.newPage();
  let release;const gate=new Promise(r=>release=r);const requests=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,900));});
  await page.route('**/api/**',async route=>{
   const req=route.request(),url=new URL(req.url()),p=url.pathname;requests.push({method:req.method(),path:p,feature:url.searchParams.get('feature')});
   if(p==='/api/models'){await gate;if(scenario==='catalog-failure')return route.fulfill({status:503,json:{error:'audit catalog unavailable'}});const f=url.searchParams.get('feature');return route.fulfill({json:catalogs[f]||{managed:true,feature:f,models:[],version:108}});}
   if(p==='/api/config')return route.fulfill({json:{...config,authMode:'mock',multiUser:true}});
   if(p==='/api/auth/session')return route.fulfill({json:{user}});
   if(p==='/api/account')return route.fulfill({json:{persisted:true,user,artworks:[art],suiteGroups:[]}});
   if(p==='/api/projects')return route.fulfill({json:{names:{'tree:cold-start-audit-root':'只读复现项目'}}});
   if(p==='/api/text-models')return route.fulfill({json:text});
   if(p==='/api/version')return route.fulfill({json:version});
   if(p==='/api/billing/catalog')return route.fulfill({json:{version:8,features,products:[],thresholds:{highQualityPaidFen:0,agentConfirmCredits:100},effective:{metering:true,commerce:false,recharge:false}}});
   return route.fulfill({json:req.method()==='GET'?{ok:true,items:[],tasks:[],sessions:[],workflows:[],names:{},nodes:[],settings:{},records:[],artworks:[],persisted:true}:{ok:false,error:'read-only audit blocked write'}});
  });
  await page.goto(base+'/canvas',{waitUntil:'domcontentloaded'});
  await page.waitForTimeout(2000);
  const buttons=await page.locator('button').evaluateAll(bs=>bs.map(b=>({text:b.textContent?.trim(),label:b.getAttribute('aria-label'),title:b.title})).filter(b=>/助手|Agent|助理|对话/.test([b.text,b.label,b.title].join(' '))));
  const toggle=page.getByTestId('canvas-agent-toggle');
  try{await toggle.waitFor({state:'visible',timeout:8000});if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();}catch(e){console.log(JSON.stringify({url:page.url(),body:(await page.locator('body').innerText()).slice(0,6500),requests,errors}));await page.screenshot({path:path.join(out,'diagnostic.png')});throw e;}
  const node=page.locator('.react-flow__node').first();if(await node.count())await node.click();
  await page.waitForTimeout(250);
  const before=await page.locator('[data-testid="canvas-assistant-model"]').innerText({timeout:1000}).catch(()=>null);
  const imageBefore=await page.locator('[data-testid="canvas-generation-model"]').innerText({timeout:1000}).catch(()=>null);
  await page.screenshot({path:path.join(out,scenario+'-before.png')});
  release();await page.waitForTimeout(1400);
  const after=await page.locator('[data-testid="canvas-assistant-model"]').innerText({timeout:1000}).catch(()=>null);
  const imageAfter=await page.locator('[data-testid="canvas-generation-model"]').innerText({timeout:1000}).catch(()=>null);
  await page.screenshot({path:path.join(out,scenario+'-after.png')});
  results.push({scenario,before,after,imageBefore,imageAfter,buttons,errors,requests,body:before===null?(await page.locator('body').innerText()).slice(-4500):undefined});
  await context.close();
 }
 await writeFile(path.join(out,'result.json'),JSON.stringify({version,modelVersion:catalogs['canvas.assistant'].version,billingVersion:8,model:catalogs['canvas.assistant'].models.map(({id,label})=>({id,label})),results,scope:'Production frontend assets with read-only catalog responses; account/session fixtures and all application API calls intercepted. No real generation or mutation.'},null,2));
 console.log(JSON.stringify(results.map(({scenario,before,after,imageBefore,imageAfter,errors,buttons,body})=>({scenario,before,after,imageBefore,imageAfter,errors,buttons,body})),null,2));
}finally{await browser.close();}
