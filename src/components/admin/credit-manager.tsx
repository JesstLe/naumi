'use client';

import {useEffect,useRef,useState} from 'react';
import {ArrowDownLeft,ArrowUpRight,Equal,RefreshCw} from 'lucide-react';
import type {ManagedWallet} from '@/lib/billing/credit-management';
import {authHeader} from '@/lib/supabase';
import styles from './credit-manager.module.css';

type Command=Record<string,string|number>;
type Review={command:Command;before:number;after:number;delta:number};
export function CreditManager({email,enterpriseId,onSaved,onLockChange}:{email:string;enterpriseId?:string;onSaved:()=>void;onLockChange?:(locked:boolean)=>void}){
  const endpoint=enterpriseId?'/api/enterprise/members':'/api/admin/bi/users';
  const [wallet,setWallet]=useState<ManagedWallet|null>(null),[page,setPage]=useState(1),[refresh,setRefresh]=useState(0);
  const [mode,setMode]=useState<'add'|'deduct'|'set'>('add'),[value,setValue]=useState(''),[months,setMonths]=useState('24'),[reason,setReason]=useState('');
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState('');
  const [review,setReview]=useState<Review|null>(null);
  const locked=useRef(false);
  const panelRef=useRef<HTMLElement>(null);
  useEffect(()=>{panelRef.current?.scrollIntoView({block:'start'});},[]);
  const pendingKey=useRef(''),restored=useRef(false);
  useEffect(()=>()=>onLockChange?.(false),[onLockChange]);
  useEffect(()=>{
    const abort=new AbortController();setLoading(true);setError('');
    void (async()=>{
      try{
        const response=await fetch(`${endpoint}?${new URLSearchParams({email,page:String(page),...(enterpriseId?{enterpriseId}:{})})}`,{cache:'no-store',signal:abort.signal,headers:await authHeader()});
        const body=await response.json();if(!response.ok)throw Error(body.error||'积分读取失败');
        if(!abort.signal.aborted){
          setWallet(body);
          pendingKey.current=`naumi-managed-credits:${body.actor}:${enterpriseId||'platform'}:${email}`;
          if(!restored.current){
            restored.current=true;
            const raw=sessionStorage.getItem(pendingKey.current);
            if(raw){
              const saved=JSON.parse(raw) as Review;
              if(saved.command?.email===email&&saved.command.enterpriseId===enterpriseId&&typeof saved.command.id==='string'&&['adjust','set-balance'].includes(String(saved.command.action))){
                setReview(saved);setUncertain(true);setError('已恢复上次未确认的积分操作，请重试同一操作确认结果');
              }
            }
          }
        }
      }catch(e){if(!abort.signal.aborted){setWallet(null);setError(e instanceof Error?e.message:'积分读取失败');}}
      finally{if(!abort.signal.aborted)setLoading(false);}
    })();
    return()=>abort.abort();
  },[email,enterpriseId,endpoint,page,refresh]);
  useEffect(()=>{
    const guard=busy||uncertain;onLockChange?.(guard);
    if(!guard)return;
    const prevent=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',prevent);
    return()=>window.removeEventListener('beforeunload',prevent);
  },[busy,uncertain,onLockChange]);
  function prepare(event:React.FormEvent){
    event.preventDefault();setError('');if(!wallet||loading)return;
    const amount=Number(value);
    if(!value.trim()||!Number.isSafeInteger(amount)||amount<0||amount>1000000||(mode!=='set'&&amount===0))return setError('请输入有效的整数积分');
    if(mode==='deduct'&&amount>wallet.available)return setError('扣减不能超过可用积分，预留积分不受影响');
    const delta=mode==='set'?amount-(wallet.principal-wallet.reserved):mode==='deduct'?-amount:amount;
    if(delta>0&&(!Number.isInteger(Number(months))||Number(months)<1||Number(months)>120))return setError('请输入1至120个月的有效期');
    const command:Command={id:crypto.randomUUID(),email,reason,expectedVersion:enterpriseId?wallet.memberVersion!:wallet.managementVersion,
      ...(enterpriseId?{enterpriseId,expectedUserVersion:wallet.managementVersion}:{}),
      ...(mode==='set'?{action:'set-balance',targetBalance:amount,expectedPrincipal:wallet.principal,expectedReserved:wallet.reserved}:{action:'adjust',delta}),
      ...(delta>0?{months:Number(months)}:{})};
    setReview({command,before:wallet.available,after:mode==='set'?amount:Math.max(0,wallet.principal-wallet.reserved+delta),delta});
  }
  async function apply(){
    if(!review||locked.current)return;locked.current=true;setBusy(true);setError('');
    try{
      // Persist the exact reviewed intent before any mutable request can leave.
      sessionStorage.setItem(pendingKey.current,JSON.stringify(review));
      const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',...await authHeader()},body:JSON.stringify(review.command)});
      // A later auth/validation/rate-limit response says nothing about an
      // earlier accepted request whose reply was lost. Only its receipt clears UNKNOWN.
      const body=await response.json();setUncertain(previous=>previous||body.uncertain===true||response.status>=500);
      if(!response.ok)throw Error(body.error||'操作未完成');
      sessionStorage.removeItem(pendingKey.current);setUncertain(false);onLockChange?.(false);onSaved();
    }catch(e){
      if(e instanceof TypeError||e instanceof SyntaxError){setUncertain(true);setError('响应未确认，请重试同一操作，不会重复增减积分');}
      else setError(e instanceof Error?e.message:'积分调整失败');
    }finally{locked.current=false;setBusy(false);}
  }
  const number=(n:number)=>n.toLocaleString('zh-CN');
  const expiryNeeded=mode==='add'||mode==='set'&&wallet&&Number(value)>wallet.principal-wallet.reserved;
  return <section ref={panelRef} className={styles.panel} aria-label='积分管理'>
    <header><h3>积分管理</h3><button type='button' aria-label='刷新积分' disabled={loading||busy||!!review} onClick={()=>setRefresh(n=>n+1)}><RefreshCw size={15}/></button></header>
    <div className={styles.identity}><strong>{wallet?.name||email}</strong><span>{email}</span></div>
    {loading&&<p role='status'>正在读取积分…</p>}
    {wallet&&<>
      <dl className={styles.balance}><div><dt>可用积分</dt><dd>{number(wallet.available)}</dd></div><div><dt>任务预留</dt><dd>{number(wallet.reserved)}</dd></div></dl>
      {review?<div className={styles.review}>
        <h4>确认积分调整</h4><div className={styles.preview}><span>{number(review.before)}</span><ArrowUpRight size={18}/><strong>{number(review.after)}</strong></div>
        <p>本次{review.delta>=0?'增加':'扣减'} {number(Math.abs(review.delta))} 积分</p><p>{String(review.command.reason)}</p>
        {review.delta>0&&<p>新增积分有效期 {String(review.command.months)} 个月</p>}
        <div className={styles.actions}><button type='button' disabled={busy||uncertain} onClick={()=>{sessionStorage.removeItem(pendingKey.current);setReview(null);setError('');}}>返回修改</button><button type='button' className={styles.primary} disabled={busy} onClick={()=>void apply()}>{busy?'正在提交…':uncertain?'重试同一操作':'确认调整'}</button></div>
      </div>:<form onSubmit={prepare}>
        <div className={styles.modes} role='group' aria-label='积分操作'>
          {([{id:'add',label:'增加积分',icon:ArrowUpRight},{id:'deduct',label:'扣减积分',icon:ArrowDownLeft},{id:'set',label:'设定余额',icon:Equal}] as const).map(({id,label,icon:Icon})=><button type='button' key={id} aria-pressed={mode===id} onClick={()=>{setMode(id);setValue('');setError('');}}><Icon size={16}/>{label}</button>)}
        </div>
        <label>{mode==='set'?'目标可用积分':mode==='deduct'?'扣减数量':'增加数量'}<input aria-label={mode==='set'?'目标可用积分':mode==='deduct'?'扣减数量':'增加数量'} type='number' required min={mode==='set'?0:1} max={mode==='deduct'?Math.min(1000000,wallet.available):1000000} step={1} value={value} onChange={e=>setValue(e.target.value)}/></label>
        {expiryNeeded&&<label>新增积分有效期（月）<input aria-label='新增积分有效期（月）' required type='number' min={1} max={120} step={1} value={months} onChange={e=>setMonths(e.target.value)}/></label>}
        <label>调整原因<input aria-label='调整原因' required minLength={3} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        <div className={styles.actions}><button className={styles.primary} type='submit' disabled={loading}>确认调整内容</button></div>
      </form>}
      <section className={styles.history} aria-label='账号积分流水'><h4>积分流水</h4>
        {wallet.ledger.length?<ul>{wallet.ledger.map(entry=><li key={entry.id}><div><strong>{entry.reason||({consume:'消费',grant:'赠送',purchase:'购买',refund:'返还',expire:'到期'} as Record<string,string>)[entry.kind]||'积分变动'}</strong><time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString('zh-CN',{hour12:false})}</time>{entry.expiresAt&&<small>有效期至 {new Date(entry.expiresAt).toLocaleDateString('zh-CN')}</small>}</div><b className={entry.delta>0?styles.positive:undefined}>{entry.delta>0?'+':''}{number(entry.delta)}</b></li>)}</ul>:<p>暂无积分流水</p>}
        <nav aria-label='积分流水分页'><button type='button' disabled={page<=1||loading||!!review} onClick={()=>setPage(n=>n-1)}>上一页</button><span>第 {page} 页</span><button type='button' disabled={!wallet.hasMore||loading||!!review} onClick={()=>setPage(n=>n+1)}>下一页</button></nav>
      </section>
    </>}
    {error&&<p className={styles.error} role='alert'>{error}{!wallet&&<button type='button' onClick={()=>setRefresh(n=>n+1)}>重试</button>}</p>}
  </section>;
}
