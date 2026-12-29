import {BarChart3,Building2,HeartPulse,ImageIcon,Layers,ShieldCheck,Users,Wallet} from 'lucide-react';
import type {BiSection} from '@/lib/bi/contracts';
export type AdminSection=BiSection|'usage'|'billing'|'pricing'|'pending-review'|'settings'|'model-config'|'model-health'|'model-management'|'teams'|'team-access'|'feature-access'|'org-users'|'org-permissions'|'org-reporting-tree'|'deployments'|'tenants'|'creations'|'supplier-balances'|'health';
export type AdminLink={label:string;href:string;menuId?:string;scopedSafe?:boolean};
export const adminEntries:{id:AdminSection;label:string;icon:typeof Users;href:string}[]=[
{id:'overview',label:'运营概览',icon:BarChart3,href:'/admin/center'},
{id:'usage',label:'用户用量',icon:BarChart3,href:'/admin/usage'},
{id:'tenants',label:'租户管理',icon:Building2,href:'/admin/tenants'},
{id:'users',label:'用户管理',icon:Users,href:'/admin/center?section=users'},
{id:'creations',label:'创作记录',icon:ImageIcon,href:'/admin/creations'},
{id:'billing',label:'套餐与账务',icon:Wallet,href:'/admin/billing'},
{id:'model-management',label:'模型与供应商',icon:Layers,href:'/admin/model-management'},
{id:'health',label:'运行健康',icon:HeartPulse,href:'/admin/health'},
{id:'settings',label:'系统与审计',icon:ShieldCheck,href:'/admin?view=settings'},
{id:'deployments',label:'部署管理',icon:Building2,href:'/admin/deployments'}];
export const adminModuleLinks:Partial<Record<AdminSection,AdminLink[]>>={
creations:[{label:'统一创作',href:'/admin/creations',menuId:'creations',scopedSafe:false},{label:'历史业务任务',href:'/admin/center?section=operations',menuId:'creations',scopedSafe:true},{label:'图片',href:'/admin/center?section=artworks',menuId:'creations',scopedSafe:true},{label:'对话',href:'/admin/center?section=conversations',menuId:'creations',scopedSafe:true},{label:'调用审计',href:'/admin/center?section=calls',menuId:'creations',scopedSafe:true}],
tenants:[{label:'租户',href:'/admin/tenants',menuId:'tenants',scopedSafe:false},{label:'既有团队',href:'/admin/teams',menuId:'tenants',scopedSafe:false},{label:'入口授权',href:'/admin/team-access',menuId:'tenants',scopedSafe:false}],
users:[{label:'组织与人员',href:'/admin/org/users',menuId:'org-users',scopedSafe:true},{label:'权限与可见范围',href:'/admin/org/permissions',menuId:'org-permissions',scopedSafe:true},{label:'汇报关系树',href:'/admin/org/reporting-tree',menuId:'org-reporting-tree',scopedSafe:true},{label:'用户',href:'/admin/center?section=users',menuId:'users',scopedSafe:true},{label:'功能权限',href:'/admin/feature-access',menuId:'feature-access',scopedSafe:false}],
billing:[{label:'账务配置',href:'/admin/billing',menuId:'billing',scopedSafe:false},{label:'待核查工作台',href:'/admin/pending-review',menuId:'billing',scopedSafe:false},{label:'钱包与充值',href:'/admin/billing?section=wallet',menuId:'billing',scopedSafe:false},{label:'充值订单',href:'/admin/center?section=orders',menuId:'billing',scopedSafe:true},{label:'积分流水',href:'/admin/center?section=ledger',menuId:'billing',scopedSafe:true},{label:'价格表',href:'/admin/billing/price-table',menuId:'billing',scopedSafe:false},{label:'采购与对账',href:'/admin/billing/supplier-cost',menuId:'billing',scopedSafe:false},{label:'定价测算',href:'/admin/pricing',menuId:'billing',scopedSafe:false}],
'model-management':[{label:'模型管理',href:'/admin/model-management',menuId:'model-management',scopedSafe:false},{label:'供应商余额',href:'/admin/supplier-balances',menuId:'model-management',scopedSafe:false},{label:'完整配置',href:'/admin/bi/models',menuId:'model-management',scopedSafe:false},{label:'健康巡检',href:'/admin/model-health',menuId:'model-management',scopedSafe:false},{label:'质量审计',href:'/admin/center?section=models',menuId:'model-management',scopedSafe:true}],
settings:[{label:'站点与接口',href:'/admin?view=settings',menuId:'settings',scopedSafe:false},{label:'管理日志',href:'/admin/center?section=management',menuId:'settings',scopedSafe:true},{label:'访问记录',href:'/admin/center?section=access',menuId:'settings',scopedSafe:true}]};
export function adminCategory(section:AdminSection):AdminSection{return ['operations','artworks','conversations','calls'].includes(section)?'creations':['teams','team-access'].includes(section)?'tenants':['model-config','model-health','models','supplier-balances'].includes(section)?'model-management':['orders','ledger','pricing','pending-review'].includes(section)?'billing':['access','management'].includes(section)?'settings':['feature-access','org-users','org-permissions','org-reporting-tree'].includes(section)?'users':section;}
export function entryMenuIds(entryId:AdminSection):string[]{
if(entryId==='users')return ['org-users','org-permissions','org-reporting-tree','users'];
return [entryId];
}
export function isEntryScopedAccessible(entryId:AdminSection,allowedMenus:readonly string[]):boolean{
const set=new Set(allowedMenus);
if(!entryMenuIds(entryId).some(id=>set.has(id)))return false;
if(entryId==='overview'||entryId==='usage')return true;
const sublinks=filterModuleLinks(entryId,allowedMenus);
return Boolean(sublinks&&sublinks.length>0);
}
export function filterModuleLinks(category:AdminSection,allowedMenus:readonly string[]|null):AdminLink[]|undefined{
const base=adminModuleLinks[category];
if(!base)return undefined;
if(!allowedMenus)return base;
const set=new Set(allowedMenus);
return base.filter(link=>link.scopedSafe!==false&&(!link.menuId||set.has(link.menuId)));
}
export function resolveEntryHref(entry:{id:AdminSection;href:string},allowedMenus:readonly string[]|null):string{
if(!allowedMenus)return entry.href;
if(entry.id==='overview'||entry.id==='usage')return entry.href;
const sublinks=filterModuleLinks(entry.id,allowedMenus);
return sublinks&&sublinks.length>0?sublinks[0].href:entry.href;
}
/** Match links without discarding filters or existing wallet aliases. */
export function adminLinkActive(href:string,pathname:string,search:URLSearchParams):boolean{
const [path,query]=href.split('?');if(href==='/admin/model-management')return pathname===path||pathname.startsWith(path+'/');if(path!==pathname)return false;
if(path==='/admin/billing'){const wallet=['wallet','recharge','products','prices','costs','rules','credits','history','operations'].includes(search.get('section')||'')||['prices','costs','rules','products','credits','history','operations'].includes(search.get('tab')||'');return query==='section=wallet'?wallet:!wallet;}
const expected=new URLSearchParams(query);return expected.size?[...expected].every(([key,value])=>search.get(key)===value):!search.get('section')&&!search.get('view');}
export function adminSearchLinks(deploymentsOnly:boolean,fleetEnabled:boolean,allowedMenus:readonly string[]|null=null){
const links:(AdminLink&{group:string})[]=[];
for(const entry of adminEntries){
if(deploymentsOnly&&entry.id!=='deployments'||entry.id==='deployments'&&!fleetEnabled)continue;
if(allowedMenus&&!isEntryScopedAccessible(entry.id,allowedMenus))continue;
const entryHref=resolveEntryHref(entry,allowedMenus);
const sublinks=filterModuleLinks(entry.id,allowedMenus)||[];
for(const link of [{label:entry.label,href:entryHref},...sublinks])if(!links.some(item=>item.href===link.href))links.push({...link,group:entry.label});
}
return links;}
