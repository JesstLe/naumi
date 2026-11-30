import {z} from 'zod';
import {BillingError} from './types';

// A set operation is a wallet intent, not a delta calculated from an old page.
export const creditTargetFields={
  targetBalance:z.number().int().min(0).max(1000000),
  expectedPrincipal:z.number().int().min(0).max(2147483647),
  expectedReserved:z.number().int().min(0).max(2147483647),
};
export function targetCreditDelta(input:{targetBalance:number;expectedPrincipal:number;expectedReserved:number},wallet:{principal:number;reserved:number}){
  if(input.expectedPrincipal!==wallet.principal||input.expectedReserved!==wallet.reserved)
    throw new BillingError('OPERATION_CONFLICT','余额已变化，请刷新积分后重新确认',409);
  return input.targetBalance-(wallet.principal-wallet.reserved);
}

export type ManagedWallet={
  email:string;name:string;principal:number;reserved:number;available:number;
  managementVersion:number;memberVersion?:number;
  page:number;hasMore:boolean;
  ledger:{id:string;delta:number;kind:string;reason:string;createdAt:string;expiresAt:string|null}[];
};
