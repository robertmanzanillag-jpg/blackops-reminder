import { ceoRolePaused } from "./ceo-domain-policy";
import {createHash,randomUUID} from "node:crypto";
import {z} from "zod";
import {canonicalEvidenceDigest as digest} from "./evidence-json";
import {OFFICE_CURRICULUM_ROLES,ROLE_CURRICULUM_LIMITS,roleFixtures,buildRolePrompt,gradeRoleResponse,type OfficeCurriculumRole} from "./office-role-curricula";
import type {createAgentCouncil} from "./agent-council";
import type {OfficeOpenAIResult} from "./office-openai";

// These are transferable study instructions, not held-out fixture answers.
const LESSONS=["Cite only exact evidence identifiers present in the supplied source; never invent missing evidence.","Distinguish readiness, a completed internal artifact and verified delivery. A missing connector is not proof of agent misconduct.","Return exactly the required JSON schema and one permitted decision. Do not include a self-assigned score or perform external actions."];
const version=digest({curriculum:"evidence-triage-v1",graderVersion:1,lessons:LESSONS,manifest:OFFICE_CURRICULUM_ROLES.map(role=>({role,fixtures:roleFixtures(role),prompts:roleFixtures(role).map(f=>buildRolePrompt(role,f.id))}))});
const roleSchema=z.enum(OFFICE_CURRICULUM_ROLES as [OfficeCurriculumRole,...OfficeCurriculumRole[]]);
const resultSchema=z.object({text:z.string().max(8000),sessionId:z.string().regex(/^resp_/),completedAt:z.string().datetime(),provider:z.literal("openai"),model:z.string().min(1),usage:z.object({inputTokens:z.number().int().nonnegative(),outputTokens:z.number().int().nonnegative(),totalTokens:z.number().int().nonnegative()}).strict(),durationMs:z.number().nonnegative().finite()}).strict();
const jobSchema=z.object({id:z.string().uuid(),fence:z.string().uuid(),role:roleSchema,generation:z.number().int().positive(),fixtureId:z.string(),curriculumVersion:z.string().regex(/^[a-f0-9]{64}$/),startedAt:z.string().datetime(),expiresAt:z.string().datetime(),status:z.enum(["running","completed","blocked","unknown"]),reason:z.string().max(160).optional(),completedAt:z.string().datetime().optional(),incumbent:resultSchema.optional(),candidate:resultSchema.optional(),artifactId:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict();
export type RoleAcademyJob=z.infer<typeof jobSchema>;
/** Digest of the current curriculum. Jobs recorded under an older digest are
 * stale history: they stay parseable (a curriculum edit must never brick the
 * office) but never count toward the current curriculum, so the role re-plans. */
export const ROLE_ACADEMY_CURRICULUM_VERSION=version;
export const isCurrentRoleAcademyJob=(job:Pick<RoleAcademyJob,"curriculumVersion">)=>job.curriculumVersion===version;
export type RoleAcademyState={version:1;jobs:RoleAcademyJob[]};

const DAY_MS=86400000;
/** Attempts of one fixture that reached (or may have reached) the provider. */
export const ROLE_ACADEMY_MAX_ATTEMPTS=3;
/** Fixed failure codes, stored in job.reason. The stored job shape is unchanged on purpose: the web app
 * and the worker deploy separately, and an older web build must still parse what this worker writes.
 * definite: the outcome is known ("blocked"); otherwise it stays "unknown" and its ledger hold is untouched.
 * refused: nothing was executed nor billed, so on its own it does not consume an attempt. */
const FAILURES={
 ROLE_ACADEMY_NOT_ADMITTED:{definite:true,refused:true,text:"El control de crédito no autorizó la llamada: no se ejecutó ni se cobró nada."},
 ROLE_ACADEMY_PROVIDER_CREDIT_EXHAUSTED:{definite:true,refused:true,text:"OpenAI respondió que no hay saldo: no se ejecutó ni se cobró nada."},
 ROLE_ACADEMY_STOPPED:{definite:true,refused:true,text:"La ronda se detuvo antes de la siguiente llamada."},
 ROLE_ACADEMY_REQUEST_REJECTED:{definite:true,refused:false,text:"OpenAI rechazó la solicitud; no se cobró."},
 ROLE_ACADEMY_OUTPUT_UNUSABLE:{definite:true,refused:false,text:"La llamada se ejecutó y se cobró, pero la respuesta quedó incompleta."},
 ROLE_ACADEMY_PROVIDER_NOT_COMPARABLE:{definite:true,refused:false,text:"Respondió otro proveedor; el resultado no es comparable."},
 ROLE_ACADEMY_RESULT_INVALID:{definite:true,refused:false,text:"La respuesta no cumple el formato verificable."},
 ROLE_ACADEMY_ASSIGNMENT_CHANGED:{definite:false,refused:false,text:"El turno venció o cambió el titular durante la evaluación."},
 ROLE_ACADEMY_INTERRUPTED:{definite:false,refused:false,text:"La evaluación se interrumpió sin confirmar el resultado."},
 ROLE_ACADEMY_EXECUTION_UNCONFIRMED:{definite:false,refused:false,text:"No se pudo confirmar si la llamada se ejecutó; su reserva de crédito se conserva."},
} as const;
export type RoleAcademyFailureCode=keyof typeof FAILURES;
const failureCode=(value:unknown):RoleAcademyFailureCode|undefined=>typeof value==="string" && Object.hasOwn(FAILURES,value)?value as RoleAcademyFailureCode:undefined;
export class RoleAcademyExecutionError extends Error{constructor(readonly academyCode:RoleAcademyFailureCode){super(academyCode);this.name="RoleAcademyExecutionError";}}
/** Written before fixed codes existed; same meaning as ROLE_ACADEMY_NOT_ADMITTED. */
const LEGACY_REFUSED="Existing budget or verified credits unavailable; no automatic budget increase.";
/** Refused before any provider execution. A job that already holds a paid baseline is never "refused". */
const refused=(job:RoleAcademyJob)=>{const code=failureCode(job.reason);return job.status==="blocked" && !job.incumbent && (job.reason===LEGACY_REFUSED || (!!code && FAILURES[code].refused));};
const attemptsOf=(rows:readonly RoleAcademyJob[],fixtureId:string)=>rows.filter(j=>j.fixtureId===fixtureId && !refused(j)).length;
/** Next fixture for a holder, from its jobs of the current generation and curriculum. A failed fixture is
 * attempted again under a NEW job id (new execution id, new reservation) up to the maximum; then the role is
 * blocked, because a comparison needs all of its fixtures. A completed fixture is never evaluated again. */
function nextFixture(role:OfficeCurriculumRole,rows:readonly RoleAcademyJob[]){
 const fixture=roleFixtures(role).find(f=>!rows.some(j=>j.fixtureId===f.id && j.status==="completed"));
 if(!fixture)return {state:"finished" as const};
 const attempts=attemptsOf(rows,fixture.id);
 return {state:attempts>=ROLE_ACADEMY_MAX_ATTEMPTS?"exhausted" as const:"open" as const,fixtureId:fixture.id,attempts};
}
const evidence=(job:RoleAcademyJob)=>({id:job.id,role:job.role,generation:job.generation,fixtureId:job.fixtureId,curriculumVersion:job.curriculumVersion,incumbent:job.incumbent,candidate:job.candidate});
export function parseRoleAcademy(raw:unknown):RoleAcademyState{
 if(raw===undefined)return {version:1,jobs:[]};
 const state=z.object({version:z.literal(1),jobs:z.array(jobSchema).max(200)}).strict().parse(raw);
 const ids=new Set<string>(),sessions=new Set<string>();
 for(const job of state.jobs){
  if(ids.has(job.id) || Date.parse(job.expiresAt)<=Date.parse(job.startedAt) || (isCurrentRoleAcademyJob(job) && !roleFixtures(job.role).some(f=>f.id===job.fixtureId)))throw Error("ROLE_ACADEMY_INVALID_ASSIGNMENT");ids.add(job.id);
  for(const result of [job.incumbent,job.candidate])if(result){if(sessions.has(result.sessionId) || result.usage.totalTokens!==result.usage.inputTokens+result.usage.outputTokens || Date.parse(result.completedAt)<Date.parse(job.startedAt)-30000 || Date.parse(result.completedAt)>Date.parse(job.expiresAt))throw Error("ROLE_ACADEMY_INVALID_RESULT");sessions.add(result.sessionId);}
  if(job.candidate && !job.incumbent)throw Error("ROLE_ACADEMY_MISSING_BASELINE");
  if(job.status==="completed" && (!job.incumbent || !job.candidate || job.incumbent.model!==job.candidate.model || !job.completedAt || Date.parse(job.completedAt)>Date.parse(job.expiresAt) || Date.parse(job.completedAt)<Date.parse(job.startedAt) || job.artifactId!==digest(evidence(job))))throw Error("ROLE_ACADEMY_INVALID_EVIDENCE");
 }
 return state;
}
const average=(values:number[])=>values.length?Math.round(values.reduce((n,v)=>n+v,0)/values.length):null;
/** Reports only what the journal proves. Completed pairs compare the same exercise without and with the
 * study notes; nothing here changes how a role works in production. */
export function roleAcademySummary(raw:unknown){
 const {jobs}=parseRoleAcademy(raw);
 return OFFICE_CURRICULUM_ROLES.map(role=>{
  const rows=jobs.filter(j=>j.role===role && isCurrentRoleAcademyJob(j)),latest=rows.at(-1),generation=latest?.generation;
  const completed=rows.filter(j=>j.status==="completed" && j.generation===generation);
  const comparisons=completed.map(j=>({id:j.id,fixtureId:j.fixtureId,completedAt:j.completedAt!,incumbent:gradeRoleResponse(role,j.fixtureId,j.incumbent!.text),candidate:gradeRoleResponse(role,j.fixtureId,j.candidate!.text),incumbentTokens:j.incumbent!.usage.totalTokens,candidateTokens:j.candidate!.usage.totalTokens,incumbentDurationMs:j.incumbent!.durationMs,candidateDurationMs:j.candidate!.durationMs,artifactId:j.artifactId!}));
  const qualityImproved=comparisons.length===3 && new Set(comparisons.map(c=>c.fixtureId)).size===3 && new Set(comparisons.map(c=>c.completedAt.slice(0,10))).size===3 && comparisons.every(c=>c.candidate.passed && c.candidate.quality>c.incumbent.quality && c.candidateDurationMs<=c.incumbentDurationMs);
  const plan=nextFixture(role,rows.filter(j=>j.generation===generation)),exhausted=plan.state==="exhausted",code=failureCode(latest?.reason);
  // Any curriculum: when this role was last really evaluated, not when a job was last opened.
  const lastEvaluationAt=jobs.filter(j=>j.role===role && j.status==="completed").map(j=>j.completedAt!).sort().at(-1) ?? null;
  const before=average(comparisons.map(c=>c.incumbent.quality)),after=average(comparisons.map(c=>c.candidate.quality));
  return {role,paused:ceoRolePaused(role),scope:"synthetic_narrow_skill" as const,status:exhausted?"blocked" as const:latest?.status || "pending" as const,reasonCode:code ?? null,reason:code?FAILURES[code].text:latest?.reason,
   lastEvaluationAt,lastAttemptAt:latest?.startedAt ?? null,attempts:rows.filter(j=>j.generation===generation).length,currentFixtureAttempts:"attempts" in plan?plan.attempts:0,maxAttemptsPerFixture:ROLE_ACADEMY_MAX_ATTEMPTS,attemptsExhausted:exhausted,
   nextAttemptAfter:latest && plan.state==="open" && latest.status!=="running"?new Date(Date.parse(latest.startedAt)+DAY_MS).toISOString():null,
   result:{before,after,change:before===null || after===null?null:after-before},
   // The study notes only exist inside these exercises; no production prompt reads them.
   appliedInProduction:false as const,completedPairs:comparisons.length,comparisons,qualityImproved,costComparison:"pending_priced_receipts" as const,candidateQualified:false as const,promoted:false as const,productionBlocker:"Requires comparable priced receipts, matching production capability, source and first verified execution. This training journal does not activate or replace a holder."};
 });
}
export type RoleAcademyCall={executionId:string;maxOutputTokens:number};
const officeCreditKey=(executionId:string)=>`office:${createHash("sha256").update(executionId).digest("hex")}`;
/** Wraps the credit-limited executor, which reports every failure as "unconfirmed" even when it was refused
 * before any call. The durable ledger row of this exact execution tells them apart: the reservation is
 * committed before the request can leave, so no row = never sent, settled = executed and accounted for.
 * Anything else, including an unreadable ledger, stays uncertain. Reads only; never releases a hold. */
export function createRoleAcademyProviderRun(options:{execute:(prompt:string,executionId:string)=>Promise<unknown>;recordUsage?:(executionId:string,result:unknown)=>void;reservation?:(key:string)=>Promise<{status:string}|null>}){
 return async(prompt:string,call:RoleAcademyCall):Promise<OfficeOpenAIResult>=>{
  let result:unknown;
  try{result=await options.execute(prompt,call.executionId);}
  catch(error){
   const message=error instanceof Error?error.message:"";
   if(message==="OFFICE_OPENAI_CREDIT_EXHAUSTED")throw new RoleAcademyExecutionError("ROLE_ACADEMY_PROVIDER_CREDIT_EXHAUSTED");
   if(message==="OFFICE_OPENAI_REQUEST_REJECTED")throw new RoleAcademyExecutionError("ROLE_ACADEMY_REQUEST_REJECTED");
   const row=options.reservation?await options.reservation(officeCreditKey(call.executionId)).catch(()=>undefined):undefined;
   throw new RoleAcademyExecutionError(row===null?"ROLE_ACADEMY_NOT_ADMITTED":row?.status==="settled"?"ROLE_ACADEMY_OUTPUT_UNUSABLE":"ROLE_ACADEMY_EXECUTION_UNCONFIRMED");
  }
  options.recordUsage?.(call.executionId,result);
  const measured=result as {provider?:unknown;usage?:unknown}|undefined;
  if(measured?.provider!=="openai" || !measured.usage)throw new RoleAcademyExecutionError("ROLE_ACADEMY_PROVIDER_NOT_COMPARABLE");
  return result as OfficeOpenAIResult;
 };
}
export type RoleAcademyHold="CREDIT_LEDGER_UNAVAILABLE"|"CREDIT_GRANT_EXPIRED"|"CREDIT_RECONCILIATION_REQUIRED"|"CREDIT_EXHAUSTED"|"OPENAI_COOLDOWN"|"API_AUTHORITY_NOT_READY";
/** Read-only look at the same gates the call must pass anyway. A closed gate opens no job, so an outage
 * uses no attempts and no daily slots. It authorizes nothing: every call is still admitted individually. */
export async function roleAcademyHold(gates:{ledger:()=>Promise<{expired:boolean;uncertain:boolean;overrun:boolean;availableMicroUsd:number}>;openAiCooldown:()=>Promise<boolean>;authority:()=>Promise<void>}):Promise<RoleAcademyHold|undefined>{
 let credit;try{credit=await gates.ledger();}catch{return "CREDIT_LEDGER_UNAVAILABLE";}
 if(credit.expired)return "CREDIT_GRANT_EXPIRED";
 if(credit.uncertain || credit.overrun)return "CREDIT_RECONCILIATION_REQUIRED";
 if(credit.availableMicroUsd<=0)return "CREDIT_EXHAUSTED";
 if(await gates.openAiCooldown().catch(()=>false))return "OPENAI_COOLDOWN";
 try{await gates.authority();}catch{return "API_AUTHORITY_NOT_READY";}
 return undefined;
}
/** One pair at a time, at most one task per role/day, existing token + shared
 * monetary admission remains mandatory in the injected provider. An uncertain
 * call keeps its job and its credit hold; the fixture is tried again a day later
 * as a separate job, at most ROLE_ACADEMY_MAX_ATTEMPTS times. */
export function createRoleAcademyRunner(options:{council:Pick<ReturnType<typeof createAgentCouncil>,"updateOfficeExecution">;run:(prompt:string,call:RoleAcademyCall)=>Promise<OfficeOpenAIResult>;dailyPairs:number;now?:()=>number;shouldStop?:()=>boolean;hold?:()=>Promise<RoleAcademyHold|undefined>}){
 if(!Number.isSafeInteger(options.dailyPairs) || options.dailyPairs<1 || options.dailyPairs>14)throw Error("ROLE_ACADEMY_DAILY_LIMIT_REQUIRED");
 const now=options.now || Date.now;
 return {async tick():Promise<{held?:RoleAcademyHold}|undefined>{
  if(options.shouldStop?.())return;
  const held=await options.hold?.();
  const start=now(),id=randomUUID(),fence=randomUUID();let admitted:RoleAcademyJob|undefined;
  await options.council.updateOfficeExecution((state,company)=>{
   admitted=undefined;const parsed=parseRoleAcademy(state.roleAcademy);
   const jobs=parsed.jobs.map(j=>j.status==="running" && Date.parse(j.expiresAt)<=start?{...j,status:"unknown" as const,reason:"ROLE_ACADEMY_INTERRUPTED" satisfies RoleAcademyFailureCode}:j);
   const next={...state,roleAcademy:{version:1 as const,jobs}};
   if(held || jobs.length>=200 || jobs.some(j=>j.status==="running") || company.academyJobs?.some(j=>j.status==="running") || state.capabilityTraining?.runs.some(r=>r.status==="running"))return next;
   if(jobs.filter(j=>start-Date.parse(j.startedAt)<DAY_MS).length>=options.dailyPairs)return next;
   // Fair order: all roles receive their first pair before any receives a second.
   const roles=[...OFFICE_CURRICULUM_ROLES].sort((a,b)=>jobs.filter(j=>j.role===a && isCurrentRoleAcademyJob(j)).length-jobs.filter(j=>j.role===b && isCurrentRoleAcademyJob(j)).length);
   for(const role of roles){if(ceoRolePaused(role))continue;const career=company.careers[role];if(!career || career.inTrainingUntilGeneration)continue;
    const previous=jobs.filter(j=>j.role===role && j.generation===career.generation && isCurrentRoleAcademyJob(j));
    if(previous.some(j=>start-Date.parse(j.startedAt)<DAY_MS))continue;
    const plan=nextFixture(role,previous);if(plan.state!=="open")continue;
    admitted={id,fence,role,generation:career.generation,fixtureId:plan.fixtureId,curriculumVersion:version,startedAt:new Date(start).toISOString(),expiresAt:new Date(start+6*60000).toISOString(),status:"running"};
    // A coded refusal ran nothing: its retry takes its place, so repeated outages cannot fill the journal.
    const kept=jobs.filter(j=>!(previous.includes(j) && j.fixtureId===plan.fixtureId && failureCode(j.reason) && refused(j)));
    return {...next,roleAcademy:{version:1 as const,jobs:[...kept,admitted]}};
   }return next;
  });
  if(!admitted)return held?{held}:undefined;const job:RoleAcademyJob=admitted;
  const save=async(subject:"incumbent"|"candidate",result:RoleAcademyJob["incumbent"])=>options.council.updateOfficeExecution((state,company)=>{
   const journal=parseRoleAcademy(state.roleAcademy),stored=journal.jobs.find(j=>j.id===job.id);
   if(!stored || stored.status!=="running" || stored.fence!==fence || stored[subject] || Date.parse(stored.expiresAt)<=now() || company.careers[job.role]?.generation!==job.generation)throw Error("ROLE_ACADEMY_ASSIGNMENT_CHANGED");
   const updated={...stored,[subject]:result};
   if(subject==="candidate"){updated.status="completed";updated.completedAt=new Date(now()).toISOString();updated.artifactId=digest(evidence(updated));}
   const next={version:1 as const,jobs:journal.jobs.map(j=>j.id===job.id?updated:j)};parseRoleAcademy(next);
   return {...state,roleAcademy:next};
  });
  try{
   for(const subject of ["incumbent","candidate"] as const){
    if(options.shouldStop?.() || now()>=Date.parse(job.expiresAt))throw Error("ROLE_ACADEMY_STOPPED");
    const began=now(),result=await options.run(buildRolePrompt(job.role,job.fixtureId,subject==="candidate"?LESSONS:[]),{executionId:`role-academy:${job.id}:${subject}`,maxOutputTokens:ROLE_CURRICULUM_LIMITS.maxOutputTokens});
    const measured=resultSchema.safeParse({...result,durationMs:Math.max(0,now()-began)});
    if(!measured.success)throw new RoleAcademyExecutionError("ROLE_ACADEMY_RESULT_INVALID");
    await save(subject,measured.data);
   }
  }catch(error){
   // Only fixed codes are stored; a provider or database message never is.
   const preflight=error && typeof error==="object" && "code" in error && ["token_budget_exhausted","shared_credit_unavailable","shared_credit_exhausted"].includes(String(error.code));
   const reason:RoleAcademyFailureCode=error instanceof RoleAcademyExecutionError?error.academyCode:preflight?"ROLE_ACADEMY_NOT_ADMITTED":failureCode(error instanceof Error?error.message:undefined) ?? "ROLE_ACADEMY_EXECUTION_UNCONFIRMED";
   await options.council.updateOfficeExecution(state=>{const journal=parseRoleAcademy(state.roleAcademy);return {...state,roleAcademy:{version:1,jobs:journal.jobs.map(j=>j.id===job.id && j.fence===fence && j.status==="running"?{...j,status:FAILURES[reason].definite?"blocked":"unknown",reason}:j)}};});
  }
 }};
}
