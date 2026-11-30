import {NextResponse} from 'next/server';
import {enterpriseAuthorize} from '@/lib/enterprise/access';
import {teamFailure,teamJson,teamMutationOrigin} from '@/lib/teams/access';
import {enterpriseMemberCommandSchema,manageEnterpriseMember} from '@/lib/enterprise/member-management';
import {readEnterpriseMemberWallet} from '@/lib/enterprise/member-wallet';
import {walletQuerySchema} from '@/lib/billing/managed-wallet';
import {BillingError} from '@/lib/billing/types';
import {z} from 'zod';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(request:Request){
 const actor=await enterpriseAuthorize(request);if(actor instanceof NextResponse)return actor;
 const parsed=walletQuerySchema.extend({enterpriseId:z.string().uuid()}).safeParse(Object.fromEntries(new URL(request.url).searchParams));
 if(!parsed.success)return teamJson({error:'企业、账号或页码无效'},400);
 try{return teamJson({...await readEnterpriseMemberWallet(actor,parsed.data.enterpriseId,parsed.data.email,parsed.data.page,request.signal),actor:actor.email});}
 catch(error){return error instanceof BillingError?teamJson({error:error.message},error.status):teamFailure(error);}
}
export async function POST(request:Request){
 const actor=await enterpriseAuthorize(request);if(actor instanceof NextResponse)return actor;
 if(!teamMutationOrigin(request))return teamJson({error:'请求来源无效'},403);
 const parsed=enterpriseMemberCommandSchema.safeParse(await request.json().catch(()=>null));
 if(!parsed.success)return teamJson({error:parsed.error.issues[0]?.message||'成员参数无效'},400);
 try{return teamJson(await manageEnterpriseMember(actor,parsed.data));}catch(error){return teamFailure(error);}
}
