import {factoryTextMaximumMicroUsd,factoryTextActualMicroUsd,FactoryTokenCostError} from './factory-api-token-cost';
import {currentFactoryApiParent} from "./factory-api-context";
import {factoryResponseModelMatches,factoryUnconfirmedSubCause,logFactoryResponseShape,isFactoryOpenAiRequestRejected,type FactoryUnconfirmedSubCause} from './factory-api-cache-usage';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {FactoryApiReservation} from './software-factory-api-budget';
import type {softwareFactoryStore} from './software-factory-store';
export class FactoryApiBudgetError extends Error {
 constructor(code:string,readonly dispatched=false,readonly subCause?:FactoryUnconfirmedSubCause){super(code);}
}
const admissionCodes=new Set(["FACTORY_API_RECONCILIATION_REQUIRED","FACTORY_API_UNKNOWN_HOLD","FACTORY_API_BUDGET_EXHAUSTED","FACTORY_API_IDEMPOTENCY_CONFLICT","FACTORY_API_PARENT_FENCE_REQUIRED","FACTORY_API_PARENT_ESCROW_EXHAUSTED","FACTORY_API_DISPATCH_WINDOW_EXPIRED","FACTORY_API_EXECUTION_NOT_RESERVED","FACTORY_API_AUTHORITY_UNAVAILABLE","FACTORY_MONTH_UNINITIALIZED","FACTORY_API_EXECUTION_CANCELLED","FACTORY_API_PARENT_OWNER_MISMATCH"]);
export function factoryApiAdmissionError(error:unknown){
 const descriptor=error instanceof Error?Object.getOwnPropertyDescriptor(error,"message"):undefined;
 const code=descriptor&&"value" in descriptor?descriptor.value:undefined;
 return new FactoryApiBudgetError(typeof code==="string"&&admissionCodes.has(code)?code:"FACTORY_API_AUTHORITY_UNAVAILABLE");
}
const sha=z.string().regex(/^[a-f0-9]{64}$/),positive=z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const factoryApiPriceSchema=z.object({model:z.string().min(1).max(200),inputNanoUsdPerToken:positive,
 outputNanoUsdPerToken:positive,maxInputTokens:positive.optional(),cacheWrite30mNanoUsdPerToken:positive.optional(),cacheWrite12hNanoUsdPerToken:positive.optional(),cachedInputNanoUsdPerToken:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),validUntil:z.string().datetime(),evidenceSha256:sha}).strict();
export type FactoryApiPrice=z.infer<typeof factoryApiPriceSchema>;
export type FactoryApiUsage={model:string;responseId:string;inputTokens:number;outputTokens:number;cachedInputTokens:number;cacheWriteTokens?:number;cacheWrite30mTokens?:number;cacheWrite12hTokens?:number;inputTokenDetailsSha256?:string};
type Store=Pick<typeof softwareFactoryStore,'reserveApi'|'settleApi'|'unknownApi'|'executionWindowApi'|'apiBudgetStatus'>;
export const apiEvidenceHash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function costError(error:unknown):never{
 throw new FactoryApiBudgetError(error instanceof FactoryTokenCostError?error.code:'FACTORY_API_COST_OVERFLOW');
}
/** Purely injected authority boundary. Never initializes or reconciles anything.
 * A dispatched exception/missing usage keeps full escrow and stops paid replay. */
export function createFactoryApiInvocation(options:{store:Store;owner:()=>string;now?:()=>Date}){
 const now=options.now??(()=>new Date());
 const invoke=async function invoke<T>(input:{executionId?:string;consumer:FactoryApiReservation['consumer'];
   requestSha256:string;price:FactoryApiPrice;promptBytes:number;maxOutputTokens:number;cacheWriteCoverage?:boolean;
   countedInput?:Readonly<{inputTokens:number;evidenceSha256:string;remainingMs:number}>;
   parent?:FactoryApiReservation['parent'];signal?:AbortSignal;
   call:(options:{signal:AbortSignal;maxRetries:0;timeout:number})=>Promise<T>;
   usage:(result:T)=>FactoryApiUsage;describe?:(result:T)=>unknown}):Promise<T>{
  if(input.executionId!==undefined&&!/^[A-Za-z0-9_.:-]{1,200}$/.test(input.executionId))throw new FactoryApiBudgetError("FACTORY_API_ASSIGNMENT_REQUIRED");
  const price=factoryApiPriceSchema.parse(input.price);if(price.cachedInputNanoUsdPerToken!==undefined&&price.cachedInputNanoUsdPerToken>price.inputNanoUsdPerToken)throw new FactoryApiBudgetError("FACTORY_API_PRICING_UNVERIFIED");sha.parse(input.requestSha256);
  if(!Number.isSafeInteger(input.promptBytes)||input.promptBytes<0||input.promptBytes>1_048_576||
     !Number.isSafeInteger(input.maxOutputTokens)||input.maxOutputTokens<=0||input.maxOutputTokens>128000)throw new FactoryApiBudgetError('FACTORY_API_REQUEST_UNBOUNDED');
  const remaining=Date.parse(price.validUntil)-now().getTime();
  if(!Number.isFinite(remaining)||remaining<1)throw new FactoryApiBudgetError('FACTORY_API_PRICING_EXPIRED');
  if(input.signal?.aborted)throw new FactoryApiBudgetError("FACTORY_API_EXECUTION_CANCELLED");
  let owner:string;try{owner=options.owner();}catch(error){throw factoryApiAdmissionError(error);}
  const context=currentFactoryApiParent();
  if(context&&createHash("sha256").update(owner).digest("hex")!==context.ownerKey)throw new FactoryApiBudgetError("FACTORY_API_PARENT_OWNER_MISMATCH");
  if(context&&input.parent&&(context.jobId!==input.parent.jobId||context.fence!==input.parent.fence))throw new FactoryApiBudgetError("FACTORY_API_PARENT_CONTEXT_MISMATCH");
  const sourceSignal=context?.signal?(input.signal?AbortSignal.any([input.signal,context.signal]):context.signal):input.signal;
  if(sourceSignal?.aborted)throw new FactoryApiBudgetError("FACTORY_API_EXECUTION_CANCELLED");
  const parent=input.parent??(context?{jobId:context.jobId,fence:context.fence}:undefined);
  const key='api:'+apiEvidenceHash([input.consumer,input.executionId??randomUUID()]);
  const coverage=input.cacheWriteCoverage===true;
  const counted=input.countedInput;
  if(counted&&(!coverage||!context||!Number.isSafeInteger(counted.inputTokens)||counted.inputTokens<0||counted.inputTokens>1_049_600||!Number.isSafeInteger(counted.remainingMs)||counted.remainingMs<1||counted.remainingMs>120000||!sha.safeParse(counted.evidenceSha256).success))throw new FactoryApiBudgetError('FACTORY_API_INPUT_COUNT_UNVERIFIED');
  const maximumInputTokens=counted?.inputTokens??input.promptBytes+1024;
  const countDeadline=counted?now().getTime()+counted.remainingMs:Infinity;
  let maximumMicroUsd:number;try{maximumMicroUsd=Math.max(1,factoryTextMaximumMicroUsd(price,maximumInputTokens,input.maxOutputTokens,coverage));}catch(error){costError(error);}
  const requestSha256=apiEvidenceHash([input.requestSha256,price,input.promptBytes,input.maxOutputTokens,parent??null,coverage?'bounded_30m_12h':'no_cache_write_coverage',counted??null]);
  const reservation=await options.store.reserveApi(owner,{key,consumer:input.consumer,requestSha256,
    maximumMicroUsd:maximumMicroUsd!,...(parent?{parent}:{})}).catch(error=>{throw factoryApiAdmissionError(error);});
  if(!reservation.admitted)throw new FactoryApiBudgetError('FACTORY_API_DISPATCH_ALREADY_RESERVED');
  let dispatched=false,received:{value:T}|undefined;
  try{
   const windowStartedAt=now().getTime();
   const executionWindow=await options.store.executionWindowApi(owner,key);
   const elapsed=now().getTime()-windowStartedAt;
   if(!Number.isFinite(elapsed)||elapsed<0)throw Error("clock unverified");
   const deadline=Math.min(executionWindow-elapsed,Date.parse(price.validUntil)-now().getTime(),countDeadline-now().getTime());
   if(!Number.isFinite(deadline)||deadline<1)throw Error('expired');
   const timeout=Math.floor(Math.min(120000,deadline)),signal=sourceSignal?AbortSignal.any([sourceSignal,AbortSignal.timeout(timeout)]):AbortSignal.timeout(timeout);
   signal.throwIfAborted();
   dispatched=true;
   let result:T;
   try{result=await input.call({signal,maxRetries:0,timeout});}catch(error){if(isFactoryOpenAiRequestRejected(error))throw error;throw Error(factoryUnconfirmedSubCause(error)??(signal.aborted?'CANCELLED':'TRANSPORT'));}
   if(signal.aborted)throw Error('CANCELLED');if(now().getTime()>=Date.parse(price.validUntil))throw Error("PRICING_EXPIRED");
   received={value:result};
   let usage:FactoryApiUsage;try{usage=input.usage(result);}catch(error){throw Error(factoryUnconfirmedSubCause(error)??'USAGE_INVALID');}
   if(!factoryResponseModelMatches(price.model,usage.model))throw Error('MODEL_MISMATCH');
   if((counted?usage.inputTokens!==maximumInputTokens:usage.inputTokens>maximumInputTokens)||usage.outputTokens>input.maxOutputTokens)throw Error('USAGE_BOUNDS');
   if(typeof usage.responseId!=='string'||!usage.responseId||usage.responseId.length>300)throw Error('RESPONSE_ID_INVALID');
   if(usage.inputTokenDetailsSha256!==undefined&&!sha.safeParse(usage.inputTokenDetailsSha256).success)throw Error('USAGE_INVALID');
   let actualMicroUsd:number;try{actualMicroUsd=factoryTextActualMicroUsd(price,{...usage,cachedTokens:usage.cachedInputTokens},coverage);}catch{throw Error('COST_INVALID');}
   const settled=await options.store.settleApi(owner,key,{actualMicroUsd,evidenceSha256:apiEvidenceHash({requestSha256,price,usage})}).catch(()=>{throw Error('SETTLE_FAILED');});
   if(settled?.settled===false)throw Error('SETTLE_FAILED');
   return result;
  }catch(error){
   // Provably undispatched (failed before input.call): release the hold at $0
   // so the API ledger never reports FACTORY_API_UNKNOWN_HOLD for unsent work.
   if(!dispatched){
    const released=await options.store.settleApi(owner,key,{actualMicroUsd:0,evidenceSha256:apiEvidenceHash({requestSha256,notDispatched:true})}).then(r=>r?.settled!==false,()=>false);
    if(!released)await options.store.unknownApi(owner,key).catch(()=>undefined);
    throw new FactoryApiBudgetError('FACTORY_API_EXECUTION_UNCONFIRMED',false);
   }
   // OpenAI rejected the request (4xx validation/auth/429 quota or rate limit):
   // an error object, no usage, nothing generated or billed. Settle at $0.
   if(isFactoryOpenAiRequestRejected(error)){
    const released=await options.store.settleApi(owner,key,{actualMicroUsd:0,evidenceSha256:apiEvidenceHash({requestSha256,rejected:error.message})}).then(r=>r?.settled!==false,()=>false);
    if(released)throw new FactoryApiBudgetError(error.message,true);
    await options.store.unknownApi(owner,key).catch(()=>undefined);
    throw new FactoryApiBudgetError('FACTORY_API_EXECUTION_UNCONFIRMED',true,'SETTLE_FAILED');
   }
   await options.store.unknownApi(owner,key).catch(()=>undefined);
   const subCause=factoryUnconfirmedSubCause(error)??'UNKNOWN';
   if(received){let described:unknown;try{described=input.describe?input.describe(received.value):received.value;}catch{described=undefined;}logFactoryResponseShape('api-invocation',subCause,described);}
   throw new FactoryApiBudgetError('FACTORY_API_EXECUTION_UNCONFIRMED',dispatched,subCause);
  }
 };
 return Object.assign(invoke,{async preflight(){try{const owner=options.owner(),context=currentFactoryApiParent();if(context?.signal?.aborted)throw new FactoryApiBudgetError("FACTORY_API_EXECUTION_CANCELLED");if(context&&createHash("sha256").update(owner).digest("hex")!==context.ownerKey)throw new FactoryApiBudgetError("FACTORY_API_PARENT_OWNER_MISMATCH");const status=await options.store.apiBudgetStatus(owner);const withinParent=context&&status.configured&&!status.unknown&&status.fixedMicroUsd+status.spentMicroUsd+status.reservedMicroUsd<=status.limitMicroUsd;if(!status.paidAdmissionReady&&!withinParent)throw new FactoryApiBudgetError(status.reason);
  // Everything sent through this boundary counts against the OpenAI ceiling (Claude has its own path).
  if(status.providers?.openai.remainingMicroUsd===0)throw new FactoryApiBudgetError("FACTORY_API_BUDGET_EXHAUSTED");}catch(error){throw factoryApiAdmissionError(error);}}});
}
const catalogSchema=z.object({version:z.literal(1),prices:z.array(factoryApiPriceSchema.extend({provider:z.enum(['openai','deepseek','gemini','integration'])})).max(100)}).strict();
export function configuredFactoryApiPrice(provider:string,model:string,configuration:string|undefined){
 if(!configuration)throw new FactoryApiBudgetError('FACTORY_API_PRICING_UNVERIFIED');
 let catalog:z.infer<typeof catalogSchema>;
 try{if(Buffer.byteLength(configuration)>65536)throw Error('size');catalog=catalogSchema.parse(JSON.parse(configuration));}catch{throw new FactoryApiBudgetError('FACTORY_API_PRICING_UNVERIFIED');}
 const matches=catalog.prices.filter(p=>p.provider===provider&&p.model===model);
 if(matches.length!==1)throw new FactoryApiBudgetError('FACTORY_API_PRICING_UNVERIFIED');
 const {provider:_provider,...price}=matches[0];return price;
}
export async function defaultFactoryApiInvocation(){
 const [{configuredSoftwareFactoryStore},{getSystemUserId}]=await Promise.all([import('./software-factory-store-provider'),import('./user-context')]);
 return createFactoryApiInvocation({store:configuredSoftwareFactoryStore,owner:getSystemUserId});
}
