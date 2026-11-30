import 'server-only';
import {enterpriseSiteIdentity} from '@/lib/site-control/identity';
import {TeamError} from '@/lib/teams/errors';
import type {TeamActor} from '@/lib/teams/grants';
import {readManagedWallet} from '@/lib/billing/managed-wallet';
import {enterpriseReportRead} from './server';

export function readEnterpriseMemberWallet(actor:TeamActor,enterpriseId:string,email:string,page:number,signal:AbortSignal){
  if(enterpriseSiteIdentity()?.enterpriseId!==enterpriseId)throw new TeamError('此积分入口仅用于本站独立企业',403);
  return enterpriseReportRead(actor,enterpriseId,async(tx,s)=>{
    const member=s.nodes.find(m=>m.email===email);
    if(!s.owner||!s.manageMembers||!member||!s.manageable.has(email)||email===actor.email||email===s.team.owner_email)
      throw new TeamError('仅企业负责人或本站管理员可维护本企业普通成员积分',403);
    const user=(await tx.query('SELECT role FROM app_users WHERE email=$1',[email])).rows[0];
    if(user?.role!=='user')throw new TeamError('仅可维护普通成员积分',403);
    return {...await readManagedWallet(tx,email,page),memberVersion:member.version};
  },signal);
}
