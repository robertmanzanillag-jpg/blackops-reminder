import assert from "node:assert/strict";
import test from "node:test";
import {createHash} from "node:crypto";
import {admitDirect,directSource,directAllowance} from "../server/kong-direct";
import {canonicalRepairJson,createKongRepairBridge,repairKey,KONG_REPAIR_REPOSITORY} from "../server/kong-repair-bridge";
import {regression,preflightModule} from "../script/kong-direct-regression";

const at="2026-12-15T12:00:00.000Z", source="a".repeat(40), pin="b".repeat(40);
const payload={company:"kong",repository:KONG_REPAIR_REPOSITORY,sourceTaskId:"task",errorId:"error",
  fingerprint:"d".repeat(64),generation:1,reportedAt:at,summary:"test",regressionScenario:"unsupported",
  evidence:{httpMethod:"GET",route:"/api/feed",httpStatus:500,errorClass:"TypeError",message:"TypeError: missing",locations:[{filePath:"shared/format.ts",lineNumber:4}]}} as const;
const key=repairKey(structuredClone({...payload,evidence:{...payload.evidence,locations:[...payload.evidence.locations]}}));
const digest=createHash("sha256").update(canonicalRepairJson(payload)).digest("hex");
const env={KONG_DIRECT_MODE:"true",KONG_CLOUD_WORKER_ENABLED:"true",KONG_DIRECT_SOURCE_SHA:source,
  KONG_DIRECT_APPROVED_SHA:source,KONG_CLOUD_REPAIR_KEY:key,KONG_DIRECT_DIGEST:digest,KONG_OFFICE_READ_TOKEN:"read".repeat(10),
  GITHUB_EVENT_NAME:"workflow_dispatch",GITHUB_REF:"refs/heads/main",KONG_REPAIR_CHECKER_ENGINE_COMMIT:pin};
const request={key,payload,payloadSha256:digest,attempt:digest,sourceSha:source};
function fixture(changes={},live=source):typeof fetch {
  return async(url,init)=>{
    if(String(url).endsWith("/api/ready")) {
      assert.equal(new Headers(init?.headers).has("Authorization"),false);
      return Response.json({status:"ready",sourceSha:live,checks:{database:{status:"ok"}}});
    }
    assert.equal(new Headers(init?.headers).get("X-Kong-Factory-Key"),"direct" in changes?null:key);
    return Response.json({softwareRepairs:{company:"kong",repository:KONG_REPAIR_REPOSITORY,version:1,
      observedAt:new Date().toISOString(),total:1,requests:[request],...changes}});
  };
}
test("only a current exact source can create one handoff after restart",async()=>{
  let raw:string|null=null, calls=0;
  const bridge=()=>createKongRepairBridge({owner:"test",now:Date.now,store:{read:async()=>raw,transact:async(_,fn)=>raw=await fn(raw)},
    createHandoff:async()=>{calls++;return {repository:KONG_REPAIR_REPOSITORY,issueUrl:"https://github.com/"+KONG_REPAIR_REPOSITORY+"/issues/123",
      sourceDigest:"a".repeat(64),approvedBaseSha:source,engineSourceCommit:pin}},
    readPaidState:async()=>"unavailable",readProof:async()=>{throw Error()}});
  for(const fetcher of [fixture({total:0,requests:[]}),fixture({requests:[{...request,attempt:"f".repeat(64)}]}),
    fixture({observedAt:"2025-01-01T00:00:00Z"}),fixture({},"e".repeat(40))]) await assert.rejects(admitDirect(env,bridge(),fetcher));
  assert.equal(calls,0);
  await assert.rejects(directSource({...env,GITHUB_EVENT_NAME:"schedule"},fixture()));
  await admitDirect(env,bridge(),fixture()); await admitDirect(env,bridge(),fixture());
  assert.equal(calls,1);
});
test("combined daily and monthly ceiling includes holds and external balances",()=>{
  const a={month:"2026-12",model:"model",grantId:"grant",autoRecharge:false,openaiPrepaid:true,sandboxIncluded:true,
    externalSpendFenced:true,evidenceSha256:"1".repeat(64),validUntil:"2026-12-31T00:00:00Z",externalDayMax:0,externalMonthMax:0};
  const check=(changes={},status:"reserved"|"unknown"="reserved",amount=1,date=at)=>directAllowance(
    {KONG_DIRECT_FUNDS_JSON:JSON.stringify({...a,...changes})},at,[{status,createdAt:date,reservedMicroUsd:amount}],250000,"model","grant");
  check(); check({},"reserved",Math.floor(300000000/31)-250000);
  assert.throws(()=>check({},"reserved",Math.floor(300000000/31)-249999));
  assert.throws(()=>check({externalMonthMax:299750000},"reserved",1,"2026-12-01T00:00:00Z"));
  for(const bad of [{autoRecharge:true},{sandboxIncluded:false},{model:"other"},{month:"2026-11"},{externalSpendFenced:false},
    {openaiPrepaid:false},{externalMonthMax:1e7,externalDayMax:1e7}]) assert.throws(()=>check(bad));
  assert.throws(()=>check({},"unknown"));
});
test("identical test must fail by assertion on original and pass on candidate",async()=>{
  const f={filePath:"shared/math.ts",original:"old"}, p={content:"new",test:"same"};
  for(const results of [["pass","pass"],["unconfirmed","pass"],["assertion","assertion"],["assertion","unconfirmed"]])
    await assert.rejects(regression(f,p,async()=>results.shift() as "pass"|"assertion"|"unconfirmed"));
  const seen:string[]=[];
  await regression(f,p,async(_,source,test)=>{seen.push(source+test);return source==="old"?"assertion":"pass"});
  assert.deepEqual(seen,["oldsame","newsame"]);
});

test("Planner saves counts without queue admission or dispatch",async()=>{
  const {pullRepairSources}=await import("../server/kong-repair-pull");
  let raw:string|null=null, started=0;
  const direct={enabled:true,queued:2,review:3,active:1,verified:4};
  const state=await pullRepairSources({owner:"owner",token:env.KONG_OFFICE_READ_TOKEN,handoffEnabled:true,now:Date.now,
    store:{read:async()=>raw,transact:async(_,fn)=>raw=await fn(raw)},
    bridge:new Proxy({} as any,{get(){started++;throw Error()}}),
    fetch:fixture({requests:[],total:0,direct})});
  assert.deepEqual(state.direct,direct); assert.equal(state.errorCode,"NONE"); assert.equal(started,0);
});

test("missing dependencies stop work before generation",async()=>{
  const f={filePath:"shared/format.ts",original:"import './helpers';"};
  await assert.rejects(preflightModule(f,async()=>"unconfirmed"));
  await preflightModule(f,async(path,source,test)=>{
    assert.equal(source,f.original);assert.match(test,/\.\.\/shared\/format/); return "pass";
  });
});
