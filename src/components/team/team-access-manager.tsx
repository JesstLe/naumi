"use client";
import Link from "next/link";
import { useCallback,useEffect,useRef,useState } from "react";
import { CalendarClock, History, RefreshCw, ShieldCheck, X } from "lucide-react";
import type { TeamAccessRow,TeamAccessList,TeamAccessEvent,TeamAccessStatus } from "@/lib/teams/contracts";
import styles from "./team-access-manager.module.css";
const names:Record<TeamAccessStatus,string>={ungranted:"未授权",scheduled:"待生效",active:"已生效",paused:"已暂停",expired:"已到期",revoked:"已撤销"};
const events:Record<string,string>={grant:"开放 / 调整 / 续期",pause:"暂停",resume:"恢复",revoke:"撤销",migration:"原有授权迁入"};
const identity=(email:string)=>email.replace(/@username\.naumi\.local$/,"");
const date=(v?:string|null)=>v?new Date(v).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false}):"永久";
const inputDate=(v?:string|null)=>{const d=v?new Date(v):new Date();return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);};
async function json<T>(url:string,init?:RequestInit):Promise<T>{const r=await fetch(url,{cache:"no-store",...init});const body=await r.json();if(!r.ok)throw new Error(body.error||"读取失败");return body;}
export function TeamAccessManager(){
 const [data,setData]=useState<TeamAccessList>({rows:[],total:0,page:1,size:20}),[search,setSearch]=useState(""),[query,setQuery]=useState(""),[page,setPage]=useState(1);
 const [loading,setLoading]=useState(true),[loaded,setLoaded]=useState(false),[pending,setPending]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [editor,setEditor]=useState<TeamAccessRow|null>(null),[scope,setScope]=useState<"owned"|"all">("owned"),[start,setStart]=useState(""),[end,setEnd]=useState(""),[permanent,setPermanent]=useState(false);
 const [auditTarget,setAuditTarget]=useState<TeamAccessRow|null>(null),[auditPage,setAuditPage]=useState(1),[audit,setAudit]=useState<{rows:TeamAccessEvent[];total:number}|null>(null);
 const seq=useRef(0),abortRef=useRef<AbortController|null>(null),command=useRef<{payload:string;id:string}|null>(null);
 const load=useCallback(async(silent=false)=>{
  abortRef.current?.abort();
  const controller=new AbortController();abortRef.current=controller;
  const n=++seq.current;if(!silent){setLoading(true);setError("");}
  try{
   const out=await json<TeamAccessList>(`/api/admin/team-access?${new URLSearchParams({search:query,page:String(page)})}`,{signal:controller.signal});
   if(n===seq.current&&!controller.signal.aborted){setData(out);setLoaded(true);setError("");}
  }catch(e){
   if(n===seq.current&&!controller.signal.aborted){setError((e as Error).message);if(!silent){setData({rows:[],total:0,page,size:20});setEditor(null);setAudit(null);setAuditTarget(null);}}
  }finally{if(n===seq.current&&!controller.signal.aborted)setLoading(false);}
 },[query,page]);
 useEffect(()=>{
  void load();
  const timer=setInterval(()=>{if(document.visibilityState==="visible")void load(true);},30_000);
  return()=>{++seq.current;abortRef.current?.abort();clearInterval(timer);};
 },[load]);
 useEffect(()=>{if(!auditTarget)return;const controller=new AbortController();setAudit(null);json<{rows:TeamAccessEvent[];total:number}>(`/api/admin/team-access?${new URLSearchParams({email:auditTarget.email,page:String(auditPage)})}`,{signal:controller.signal}).then(r=>{if(!controller.signal.aborted)setAudit(r);}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});return()=>controller.abort();},[auditTarget,auditPage]);
 async function mutate(body:Record<string,unknown>){if(pending)return;const payload=JSON.stringify(body);if(command.current?.payload!==payload)command.current={payload,id:crypto.randomUUID()};setPending(true);setError("");setNotice("");try{await json("/api/admin/team-access",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...body,id:command.current.id})});command.current=null;setEditor(null);setNotice("已保存");if(auditTarget)setAuditTarget({...auditTarget});await load();}catch(e){setError((e as Error).message);}finally{setPending(false);}}
 function open(row:TeamAccessRow){setEditor(row);setScope(row.scope|| (row.role==="admin"?"all":"owned"));setStart(inputDate(row.starts_at));setEnd(inputDate(row.expires_at||new Date(Date.now()+15*86400000).toISOString()));setPermanent(!!row.scope&&!row.expires_at);setError("");command.current=null;}
 const body=(row:TeamAccessRow)=>({email:row.email,expectedVersion:row.version??null});
 const action=(row:TeamAccessRow,name:"pause"|"resume"|"revoke")=>{if(window.confirm(`${events[name]} ${identity(row.email)} 的团队入口？`))void mutate({...body(row),action:name});};
 return <main className={styles.page} data-testid="team-access-manager">
  <header><h1><ShieldCheck size={25}/>团队入口授权</h1><button disabled={loading||pending} onClick={()=>void load()}><RefreshCw size={16}/>刷新</button></header>
  <form className={styles.search} onSubmit={e=>{e.preventDefault();setPage(1);setQuery(search.trim());}}><input aria-label="搜索账号" placeholder="账号或姓名" value={search} onChange={e=>setSearch(e.target.value)}/><button>查询</button></form>
  {error&&<p role="alert" className={styles.error}>{error}</p>}{notice&&<p role="status" className={styles.notice}>{notice}</p>}
  {loading&&!loaded?<div className={styles.empty}>加载中…</div>:<section className={styles.table}><table><thead><tr><th>账号</th><th>入口状态</th><th>管理范围</th><th>生效时间</th><th>截止时间</th><th>操作</th></tr></thead><tbody>{data.rows.map(row=><tr key={row.email}><td><strong>{row.name||identity(row.email)}</strong><small>{identity(row.email)}</small>{row.banned&&<small>账号已停用</small>}{row.account_expires_at&&new Date(row.account_expires_at).getTime()<=Date.now()&&<small>账号已到期</small>}{row.member_team_id&&<small>子账号</small>}</td><td><span className={`${styles.badge} ${row.status==="active"?styles.active:""}`}>{names[row.status]}</span></td><td>{row.scope==="all"?"全部团队":row.scope?"本人团队":"—"}{row.team_name&&<small>{row.team_name}</small>}</td><td>{row.starts_at?date(row.starts_at):"—"}</td><td>{row.scope?date(row.expires_at):"—"}</td><td><div className={styles.actions}><button disabled={pending||!!row.member_team_id||row.banned} onClick={()=>open(row)}><CalendarClock size={14}/>{row.status==="ungranted"?"开放入口":row.status==="revoked"?"重新授权":row.status==="expired"?"续期":"调整期限"}</button>{row.scope&&!row.revoked_at&&<button disabled={pending} onClick={()=>action(row,row.enabled?"pause":"resume")}>{row.enabled?"暂停":"恢复"}</button>}{row.scope&&!row.revoked_at&&<button disabled={pending} onClick={()=>action(row,"revoke")}>撤销</button>}<button onClick={()=>{setAuditTarget(row);setAuditPage(1);}}><History size={14}/>记录</button>{row.team_id&&<Link href={`/admin/teams?teamId=${row.team_id}`}>团队</Link>}</div></td></tr>)}</tbody></table>{!data.rows.length&&<div className={styles.empty}>暂无账号</div>}</section>}
  <div className={styles.pager}><span>共{data.total}个账号</span><button disabled={page===1||loading} onClick={()=>setPage(p=>p-1)}>上一页</button><span>{page}</span><button disabled={page*20>=data.total||loading} onClick={()=>setPage(p=>p+1)}>下一页</button></div>
  {editor&&<div className={styles.overlay}><section className={styles.dialog} role="dialog" aria-modal="true" aria-label="团队入口授权设置"><header><h2>{identity(editor.email)}</h2><button disabled={pending} aria-label="关闭授权设置" onClick={()=>setEditor(null)}><X size={18}/></button></header><form onSubmit={e=>{e.preventDefault();void mutate({...body(editor),action:"grant",scope,startsAt:new Date(start).toISOString(),expiresAt:permanent?null:new Date(end).toISOString()});}}>
   <label>管理范围<select value={scope} onChange={e=>setScope(e.target.value as "owned"|"all")}><option value="owned">本人团队</option>{editor.role==="admin"&&<option value="all">全部团队</option>}</select></label>
   <label>生效时间<input type="datetime-local" required value={start} onChange={e=>setStart(e.target.value)}/></label>
   <div className={styles.actions}>{[15,30,90].map(days=><button type="button" key={days} onClick={()=>{setPermanent(false);setEnd(inputDate(new Date(Math.max(Date.now(),new Date(start).getTime())+days*86400000).toISOString()));}}>{days}天</button>)}<button type="button" aria-pressed={permanent} onClick={()=>setPermanent(!permanent)}>永久</button></div>
   {!permanent&&<label>截止时间<input type="datetime-local" required min={start} value={end} onChange={e=>setEnd(e.target.value)}/></label>}
   {error&&<p role="alert" className={styles.error}>{error}</p>}<div className={styles.footer}><button type="button" disabled={pending} onClick={()=>setEditor(null)}>取消</button><button className={styles.primary} disabled={pending}>保存授权</button></div>
  </form></section></div>}
  {auditTarget&&<div className={styles.overlay}><section className={`${styles.dialog} ${styles.history}`} role="dialog" aria-modal="true" aria-label="团队入口操作记录"><header><h2>{identity(auditTarget.email)} · 操作记录</h2><button aria-label="关闭操作记录" onClick={()=>setAuditTarget(null)}><X size={18}/></button></header>{!audit?<div className={styles.empty}>加载中…</div>:<>{audit.rows.map(event=><article key={event.id}><strong>{events[event.action]||event.action}</strong><small>{date(event.created_at)} · {identity(event.actor)}</small><p>{event.changes.after?.scope==="all"?"全部团队":"本人团队"} · 截止：{date(event.changes.after?.expires_at)}</p>{event.changes.before&&<small>调整前截止：{date(event.changes.before.expires_at)}</small>}</article>)}{!audit.rows.length&&<div className={styles.empty}>暂无操作记录</div>}<div className={styles.pager}><span>共{audit.total}条</span><button disabled={auditPage===1} onClick={()=>setAuditPage(p=>p-1)}>上一页</button><span>{auditPage}</span><button disabled={auditPage*20>=audit.total} onClick={()=>setAuditPage(p=>p+1)}>下一页</button></div></>}</section></div>}
 </main>;
}
