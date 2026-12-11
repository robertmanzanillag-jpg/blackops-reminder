import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {createRequire} from "node:module";

test("KONG holds both budgets once and quarantines uncertain dispatch", async () => {
  const out = await build({entryPoints:["server/kong-cloud-budget.ts"],bundle:true,platform:"node",
    packages:"external",format:"cjs",write:false,plugins:[{name:"offline",setup(b){
      b.onResolve({filter:/^\.\/(agent-council-store|software-factory-store-provider|user-context)$/},a=>({path:a.path,namespace:"offline"}));
      b.onLoad({filter:/.*/,namespace:"offline"},()=>({contents:
        'export const getCouncilStore=async()=>fixture, configuredSoftwareFactoryStore=fixture, getSystemUserId=()=>"test"'}));
    }}]});
  const now = new Date().toISOString(), until = new Date(Date.now()+600000).toISOString();
  const grant = {id:"test",accountScope:"test",availableMicroUsd:1000000,observedAt:now,expiresAt:until,verificationEvidenceId:"fixture"};
  const pricing = {model:"unit-2025-01-01",inputNanoUsdPerToken:1000,outputNanoUsdPerToken:2000,validUntil:until};
  const env = {KONG_CLOUD_WORKER_ENABLED:"true",OPENAI_API_KEY:"sk-"+"x".repeat(30),
    OPENAI_SHARED_CREDIT_CONFIG_JSON:JSON.stringify({grant,pricing}),
    FACTORY_API_PRICING_CONFIG:JSON.stringify({version:1,prices:[{...pricing,provider:"openai",cachedInputNanoUsdPerToken:1000,
      cacheWrite30mNanoUsdPerToken:1200,cacheWrite12hNanoUsdPerToken:1500,maxInputTokens:300000,evidenceSha256:"a".repeat(64)}]})};
  let state = JSON.stringify({version:1,grant,reservations:[],lastObservedAt:now}), calls=0, paid=0, held=0, ready=false;
  const fixture = {read:async()=>state,transact:async(_,fn)=>{state=await fn(state)},
    apiBudgetStatus:async()=>({paidAdmissionReady:ready}),reserveApi:async()=>{held++;return {admitted:true}},
    executionWindowApi:async()=>5000, settleApi:async(_,key,r)=>{paid+=r.actualMicroUsd;return {settled:true}},unknownApi:async()=>{}};
  const transport=async()=>{
    assert.equal(++calls,held);
    assert.equal(JSON.parse(state).reservations.length,calls);
    if(calls>1) throw Error("offline");
    return Response.json({id:"resp_test",model:pricing.model,status:"completed",
      usage:{input_tokens:10,output_tokens:5,total_tokens:15,input_tokens_details:{cached_tokens:0,cache_write_tokens:0},output_tokens_details:{reasoning_tokens:0}},
      output:[{type:"message",content:[{type:"output_text",text:"{}"}]}]});
  };
  const mod={exports:{}};
  new Function("module","require","process","fixture","fetch",out.outputFiles[0].text)(mod,createRequire(import.meta.url),{env},fixture,transport);
  const {kongCloudBudgetReady,generateKongPatch}=mod.exports;
  const input={key:"task",prompt:"fixture",signal:new AbortController().signal};
  assert.equal(await kongCloudBudgetReady(),false);
  ready=true;
  assert.equal(await kongCloudBudgetReady(),true);
  await assert.rejects(generateKongPatch({...input,prompt:"a".repeat(230000)}),/COST_LIMIT/);
  assert.equal(await generateKongPatch(input),"{}");
  assert.equal(paid,20);
  assert.equal(JSON.parse(state).reservations[0].actualMicroUsd,20);
  await assert.rejects(generateKongPatch(input),/ALREADY_ADMITTED/);
  assert.equal(calls,1);
  await assert.rejects(generateKongPatch({...input,key:"unknown"}),/UNCONFIRMED/);
  assert.equal(await kongCloudBudgetReady(),false);
  assert.equal(calls,2);
});
