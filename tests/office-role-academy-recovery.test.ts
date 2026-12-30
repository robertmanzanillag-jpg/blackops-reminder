import test from "node:test";
import assert from "node:assert/strict";
import * as academy from "../server/office-role-academy";
import {roleFixtures,OFFICE_CURRICULUM_ROLES} from "../server/office-role-curricula";
import {createCreditLimitedOfficeRun} from "../server/office-shared-credits";
import {createSharedOpenAiCreditLedger,type SharedCreditState} from "../server/shared-openai-credit-ledger";
import {createOfficeTokenBudget,type OfficeTokenBudgetState} from "../server/office-token-budget";
import {academyCreditHold,advanceCreditPacer} from "../server/credit-pacer";
import {graduationEvidence} from "../shared/agent-company";
import {shapeRoleAcademy} from "../script/office-status-shape";
import {fixtureFactoryInvocation} from "./fixtures/factory-api-budget";

const {createRoleAcademyRunner,parseRoleAcademy,roleAcademySummary,ROLE_ACADEMY_CURRICULUM_VERSION}=academy;
const DAY=86400000,NOW=Date.parse("2026-12-30T12:00:00Z");
const LEGACY="Execution unconfirmed; preserved results and reservations require reconciliation.";
const uuid=(n:number,p="1")=>`${p.repeat(8)}-1111-4111-8111-${String(n).padStart(12,"0")}`;
const legacyJob=(role:string,n:number,at=NOW-30*DAY,extra={})=>({id:uuid(n),fence:uuid(n,"2"),role,generation:1,fixtureId:`${role}:evidence-v1:1`,curriculumVersion:ROLE_ACADEMY_CURRICULUM_VERSION,
 startedAt:new Date(at).toISOString(),expiresAt:new Date(at+360000).toISOString(),status:"unknown",reason:LEGACY,...extra});
const summaryOf=(state:any,role:string)=>roleAcademySummary(state.roleAcademy).find(r=>r.role===role)!;
function setup(roles:readonly string[]=["code"],jobs:any[]=[]){
 let time=NOW,serial=Promise.resolve(),state:any={roles:{version:1,roles:{}},tokens:{reservations:[]},roleAcademy:{version:1,jobs}};const calls:any[]=[];
 const company:any={careers:Object.fromEntries(roles.map(r=>[r,{generation:1}])),academyJobs:[]};
 const council:any={updateOfficeExecution:async(fn:any)=>{const task=serial.then(()=>{state=JSON.parse(JSON.stringify(fn(structuredClone(state),company)));return structuredClone(state);});serial=task.then(()=>{},()=>{});return task;}};
 const run=async(prompt:string,call:any)=>{calls.push(call);const p=JSON.parse(prompt),f=roleFixtures(p.role).find(f=>f.id===p.fixtureId)!;time+=10;
  return {text:JSON.stringify({version:1,role:p.role,fixtureId:p.fixtureId,...f.expected,...(p.trainingLessons.length?{}:{decision:"wrong"})}),provider:"openai" as const,model:"m",sessionId:`resp_${calls.length}`,completedAt:new Date(time).toISOString(),usage:{inputTokens:10,outputTokens:10,totalTokens:20}};};
 return {council,company,calls,run,now:()=>time,setTime:(n:number)=>{time=n;},state:()=>state};
}

test("the 14 stalled roles recover on their own, seven pairs a day, keeping the unconfirmed history",async()=>{
 const previous=process.env.CEO_PAUSED_DOMAINS;process.env.CEO_PAUSED_DOMAINS="";
 try{
  const roles=[...OFFICE_CURRICULUM_ROLES],stalled=roles.map((r,i)=>legacyJob(r,i+1));
  const h=setup(roles,stalled);assert.equal(parseRoleAcademy(h.state().roleAcademy).jobs.length,14);
  const runner=createRoleAcademyRunner({...h,dailyPairs:7});
  for(let i=0;i<20;i++)await runner.tick();
  assert.equal(h.state().roleAcademy.jobs.filter((j:any)=>j.status==="completed").length,7);assert.equal(h.calls.length,14);
  h.setTime(NOW+DAY+60000);for(let i=0;i<20;i++)await runner.tick();
  assert.equal(h.calls.length,28);
  assert.deepEqual(new Set(h.state().roleAcademy.jobs.filter((j:any)=>j.status==="completed").map((j:any)=>j.role)),new Set(roles));
  assert.deepEqual(h.state().roleAcademy.jobs.slice(0,14),stalled);
 }finally{if(previous===undefined)delete process.env.CEO_PAUSED_DOMAINS;else process.env.CEO_PAUSED_DOMAINS=previous;}
});

test("an uncertain fixture gets three attempts a day apart, then the role is blocked with no further calls",async()=>{
 const h=setup();let sent=0;const runner=createRoleAcademyRunner({...h,dailyPairs:7,run:async()=>{sent++;throw Error("secret provider text sk-123");}});
 for(let day=0;day<10;day++){h.setTime(NOW+day*DAY);for(let i=0;i<4;i++)await runner.tick();}
 assert.equal(sent,3);const jobs=h.state().roleAcademy.jobs;
 assert.deepEqual(jobs.map((j:any)=>[j.status,j.reason]),Array(3).fill(["unknown","ROLE_ACADEMY_EXECUTION_UNCONFIRMED"]));
 assert.equal(new Set(jobs.map((j:any)=>j.id)).size,3);assert.doesNotMatch(JSON.stringify(jobs),/secret|sk-123/);
 const row=summaryOf(h.state(),"code");assert.equal(row.status,"blocked");assert.equal(row.attemptsExhausted,true);assert.equal(row.nextAttemptAfter,null);assert.equal(row.lastEvaluationAt,null);
});

test("a fixture completed after a failure counts once and never again",async()=>{
 const h=setup(["code"],[legacyJob("code",1)]),runner=createRoleAcademyRunner({...h,dailyPairs:7});
 for(let day=0;day<8;day++){h.setTime(NOW+day*DAY);await runner.tick();}
 assert.equal(h.calls.length,6);const row=summaryOf(h.state(),"code");
 assert.equal(row.completedPairs,3);assert.equal(new Set(row.comparisons.map(c=>c.fixtureId)).size,3);
 assert.deepEqual(row.result,{before:67,after:100,change:33});assert.equal(row.appliedInProduction,false);assert.equal(row.promoted,false);
 assert.equal(row.lastEvaluationAt,h.state().roleAcademy.jobs.at(-1).completedAt);
});

test("refusals that executed nothing are retried daily without using attempts or growing the journal",async()=>{
 const h=setup(["code"],[legacyJob("code",1)]);let refuse=true;
 const runner=createRoleAcademyRunner({...h,dailyPairs:7,run:async(p,c)=>{if(refuse)throw new academy.RoleAcademyExecutionError("ROLE_ACADEMY_NOT_ADMITTED");return h.run(p,c);}});
 for(let day=0;day<10;day++){h.setTime(NOW+day*DAY);await runner.tick();}
 assert.equal(h.state().roleAcademy.jobs.length,2);assert.equal(h.state().roleAcademy.jobs[1].status,"blocked");assert.equal(summaryOf(h.state(),"code").attemptsExhausted,false);
 refuse=false;h.setTime(NOW+10*DAY);await runner.tick();
 assert.equal(summaryOf(h.state(),"code").completedPairs,1);assert.equal(h.state().roleAcademy.jobs[0].reason,LEGACY);
});

test("a refusal after a paid baseline does consume an attempt",async()=>{
 const h=setup();const runner=createRoleAcademyRunner({...h,dailyPairs:7,run:async(p,c)=>{if(c.executionId.endsWith(":candidate"))throw new academy.RoleAcademyExecutionError("ROLE_ACADEMY_NOT_ADMITTED");return h.run(p,c);}});
 for(let day=0;day<8;day++){h.setTime(NOW+day*DAY);await runner.tick();}
 assert.equal(h.calls.length,3);assert.equal(summaryOf(h.state(),"code").attemptsExhausted,true);
});

test("a closed credit gate opens no job, and reports a fixed code",async()=>{
 const h=setup(["code"],[legacyJob("code",1)]),before=structuredClone(h.state().roleAcademy);
 const runner=createRoleAcademyRunner({...h,dailyPairs:7,hold:async()=>"CREDIT_GRANT_EXPIRED"});
 assert.deepEqual(await runner.tick(),{held:"CREDIT_GRANT_EXPIRED"});assert.deepEqual(h.state().roleAcademy,before);assert.equal(h.calls.length,0);
 const ok={expired:false,uncertain:false,overrun:false,availableMicroUsd:1};
 const gate=(over:any)=>academy.roleAcademyHold({ledger:async()=>ok,openAiCooldown:async()=>false,authority:async()=>{},...over});
 assert.equal(await gate({}),undefined);
 assert.equal(await gate({ledger:async()=>{throw Error("x");}}),"CREDIT_LEDGER_UNAVAILABLE");
 assert.equal(await gate({ledger:async()=>({...ok,expired:true})}),"CREDIT_GRANT_EXPIRED");
 assert.equal(await gate({ledger:async()=>({...ok,uncertain:true})}),"CREDIT_RECONCILIATION_REQUIRED");
 assert.equal(await gate({ledger:async()=>({...ok,availableMicroUsd:0})}),"CREDIT_EXHAUSTED");
 assert.equal(await gate({openAiCooldown:async()=>true}),"OPENAI_COOLDOWN");
 assert.equal(await gate({authority:async()=>{throw Error("FACTORY_API_UNKNOWN_HOLD");}}),"API_AUTHORITY_NOT_READY");
});

// The real credit-limited executor over in-memory ledgers and a fake provider: no network, no spend.
const model="gpt-4.1-mini-2025-04-14";
async function credited(options:{authorityReady?:boolean;reply?:()=>Response}={}){
 let credit:SharedCreditState={version:1,grant:null,lastObservedAt:null,reservations:[]},tokens:OfficeTokenBudgetState={reservations:[]},sent=0;
 const h=setup(),now=()=>new Date(h.now());
 const price={model,inputNanoUsdPerToken:400,outputNanoUsdPerToken:1600,cachedInputNanoUsdPerToken:100,cacheWrite30mNanoUsdPerToken:500,cacheWrite12hNanoUsdPerToken:800,maxInputTokens:1_049_600,validUntil:"2027-02-20T00:00:00.000Z"};
 const ledger=createSharedOpenAiCreditLedger({grant:{id:"g",accountScope:"s",availableMicroUsd:5_000_000,observedAt:new Date(NOW).toISOString(),expiresAt:"2027-01-20T00:00:00.000Z",verificationEvidenceId:"proof"},now,maximumGrantObservationAgeMs:1000,
  transact:async change=>{const copy=structuredClone(credit),result=change(copy);credit=copy;return result;}});await ledger.initialize();
 const budget=createOfficeTokenBudget({limit:100_000,now,transact:async change=>{const copy=structuredClone(tokens);change(copy);tokens=copy;}});
 const primary=fixtureFactoryInvocation(now),monetary=options.authorityReady===false?Object.assign((async()=>{throw Error("unreachable");}) as any,{preflight:async()=>{throw Error("FACTORY_API_RECONCILIATION_REQUIRED");}}):primary;
 const execute=createCreditLimitedOfficeRun({factoryInvocation:monetary,ledger,now,pricing:price,
  env:{OFFICE_REVIEW_PROVIDER:"openai",OFFICE_OPENAI_MODEL:model,OFFICE_OPENAI_MAX_OUTPUT_TOKENS:"1536",OPENAI_API_KEY:"synthetic-test-key",FACTORY_API_PRICING_CONFIG:JSON.stringify({version:1,prices:[{provider:"openai",...price,evidenceSha256:"a".repeat(64)}]})},
  authorizeTokens:l=>budget.reserve(l),recordTokens:(id,m)=>budget.recordUsage(id,m),releaseTokens:id=>budget.release(id),
  fetch:(async()=>{sent++;if(!options.reply)throw Error("socket hang up");return options.reply();}) as any});
 return {h,execute,ledger,credit:()=>credit,sent:()=>sent,run:()=>academy.createRoleAcademyProviderRun({execute,reservation:key=>ledger.reservation(key)})};
}

test("root cause: an authority refusal before any call used to look exactly like an uncertain execution",async()=>{
 const f=await credited({authorityReady:false});
 // What the runner used to receive: no code, same message as a lost response.
 await assert.rejects(f.execute("{}","role-academy:x:incumbent"),(e:any)=>e.message==="OFFICE_CREDIT_EXECUTION_UNCONFIRMED" && e.code===undefined);
 await createRoleAcademyRunner({...f.h,dailyPairs:7,run:f.run()}).tick();
 const [job]=f.h.state().roleAcademy.jobs;assert.deepEqual([job.status,job.reason],["blocked","ROLE_ACADEMY_NOT_ADMITTED"]);
 assert.equal(f.sent(),0);assert.equal(f.credit().reservations.length,0);
});

test("a lost response stays unknown and keeps its credit reserved",async()=>{
 const f=await credited();await createRoleAcademyRunner({...f.h,dailyPairs:7,run:f.run()}).tick();
 const [job]=f.h.state().roleAcademy.jobs;assert.deepEqual([job.status,job.reason],["unknown","ROLE_ACADEMY_EXECUTION_UNCONFIRMED"]);
 assert.equal(f.sent(),1);assert.equal(f.credit().reservations[0].status,"unknown");const status=await f.ledger.status();assert.equal(status.uncertain,true);assert.ok(status.reservedMicroUsd>0);
});

test("a paid but truncated answer is a definite failure with its real cost settled",async()=>{
 const f=await credited({reply:()=>Response.json({id:"resp_cut",model,status:"incomplete",usage:{input_tokens:100,output_tokens:1536,total_tokens:1636,input_tokens_details:{cached_tokens:0,cache_write_tokens:0}},output:[]})});
 await createRoleAcademyRunner({...f.h,dailyPairs:7,run:f.run()}).tick();
 assert.equal(f.h.state().roleAcademy.jobs[0].reason,"ROLE_ACADEMY_OUTPUT_UNUSABLE");assert.equal(f.credit().reservations[0].status,"settled");
});

test("a result from another provider and an unreadable ledger never become a success or a definite refusal",async()=>{
 const other=academy.createRoleAcademyProviderRun({execute:async()=>({provider:"anthropic",sessionId:"msg_1",usage:{}})});
 await assert.rejects(other("p",{executionId:"e",maxOutputTokens:1}),/^RoleAcademyExecutionError: ROLE_ACADEMY_PROVIDER_NOT_COMPARABLE$/);
 for(const reservation of [undefined,async()=>{throw Error("db down");},async()=>({status:"reserved"})])
  await assert.rejects(academy.createRoleAcademyProviderRun({execute:async()=>{throw Error("x");},reservation})("p",{executionId:"e",maxOutputTokens:1}),/ROLE_ACADEMY_EXECUTION_UNCONFIRMED$/);
});

test("honest summary: expired credit is named even with money left, and legacy graduates are not counted as examined",()=>{
 const pace=(expiresAt:string)=>advanceCreditPacer({state:undefined,now:NOW,snapshot:{ledgerId:"l",grantMicroUsd:95_830_000,observedAt:"2026-11-06T00:00:00.000Z",expiresAt,rows:[]}}).state;
 assert.equal(academyCreditHold(pace("2026-12-01T00:00:00.000Z"),NOW),"GRANT_EXPIRED");
 assert.equal(academyCreditHold(pace("2027-02-01T00:00:00.000Z"),NOW),null);assert.equal(academyCreditHold(undefined,NOW),"PACE_UNKNOWN");
 const trainee:any={id:"t",forAgentId:"code",role:"r",nickname:"n",startedAt:"2026-11-06T00:00:00Z",modulesDone:["m"],knowledge:[]};
 assert.deepEqual(graduationEvidence([{...trainee,graduatedAt:"2026-11-06T00:00:00Z"},trainee]),{withPassedAssessment:0,withoutAssessment:1});
 const shaped:any=shapeRoleAcademy({version:1,jobs:[legacyJob("code",1)]},undefined,NOW);
 assert.equal(shaped.roles.code.status,"unknown");assert.equal(shaped.roles.code.lastEvaluationAt,null);assert.doesNotMatch(JSON.stringify(shaped),/11111111|Execution/);
});
