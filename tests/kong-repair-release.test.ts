import test from "node:test";
import assert from "node:assert/strict";
import { classifyKongChange, evaluateKongRelease, recordKongRelease, runKongReleaseWorker } from "../server/kong-repair-release.ts";
const head="a".repeat(40), base="b".repeat(40), key="kong-repair:"+"c".repeat(64);
const files=[
  {filename:"client/components/Welcome.tsx",status:"modified",additions:1,deletions:1,patch:"@@ -1 +1 @@\n-<Text>Helo</Text>\n+<Text>Hello</Text>"},
  {filename:"tests/kong-cloud-"+key.slice(12)+".test.ts",status:"added",additions:4,deletions:0,
    patch:"@@ -0 +4 @@\n+import test from 'node:test';\n+import assert from 'node:assert/strict';\n+import title from '../client/components/Welcome';\n+test('label',()=>assert.equal(title,'Hello'));"}
];
const candidate=()=>{
  const now=Date.now();
  return {key,head,approvedBase:base,liveBase:base,parent:base,prNumber:17,files,draft:false,linked:true,changedFiles:files.length,
    now,checks:[{name:"Production build",head_sha:head,status:"completed",conclusion:"success",app:{slug:"github-actions"}}],
    qaReviewer:"qa",proof:{repository:"robertmanzanillag-jpg/kong-nightlife" as const,headSha:head,mergeSha:null,merged:false,maker:"author",checker:"independent",
      checkerHeadSha:head,checksPassed:true,appQaPassed:false,deployedSha:base,deploymentReady:true,regressionPassed:false,observedAt:now}};
};
test("a reviewed, tested copy change receives standing approval, never a fabricated deployment",()=>{
  const decision=evaluateKongRelease(candidate());
  assert.equal(decision.classification,"simple");
  assert.equal(decision.state,"hold");
  assert.equal(decision.automaticApproval,true);
  assert.equal(decision.reason,"exact_revision_deployment_unavailable");
  assert.equal(decision.deployment,"unavailable");
});
test("sensitive surfaces, partial files, injected code, extra files and missing regression require Robert",()=>{
  for(const change of [{filename:"client/screens/Checkout.tsx"},{filename:"server/config.ts"},{patch:"@@\n-danger()\n+forward()"},{patch:""},{status:"renamed"},{additions:2}])
    assert.equal(classifyKongChange(key,[{...files[0],...change},files[1]]),"major");
  assert.equal(classifyKongChange(key,[files[0]]),"major");
  assert.equal(classifyKongChange(key,[...files,files[1]]),"major");
  const d=evaluateKongRelease({...candidate(),files:[{...files[0],filename:"server/payments.ts"},files[1]]});
  assert.equal(d.state,"needs_approval");assert.equal(d.automaticApproval,false);
});
test("stale head, stale base, absent build, stale approval or author self-review cannot be authorized",()=>{
  const c=candidate();
  for(const change of [{draft:true},{linked:false},{approvedBase:head},{changedFiles:3},{parent:head},{liveBase:head},{head:base},
    {qaReviewer:"AUTHOR"},{qaReviewer:null},{checks:[]},{checks:[{...c.checks[0],head_sha:base}]},{checks:[{...c.checks[0],app:null}]},
    ...[{maker:"INDEPENDENT"},{checkerHeadSha:base},{checksPassed:false},{deployedSha:head},{observedAt:0},{merged:true},{deploymentReady:false}].map(part=>({proof:{...c.proof,...part}}))]){
    const result=evaluateKongRelease({...c,...change});
    assert.equal(result.state,"hold");assert.equal(result.automaticApproval,false);
  }
});
function council(){
  let raw:string|null=null, chain=Promise.resolve();
  return {transact(_owner:string,fn:(old:string|null)=>Promise<string>){
    const run=chain.then(async()=>{raw=await fn(raw);return raw;});
    chain=run.then(()=>{});return run;
  }};
}
test("one owner notice per PR head under concurrent review, excluding raw diffs and secrets",async()=>{
  const c=candidate(), store=council(), alerts:string[]=[];
  const changes=[{...files[0],filename:"server/credentials/private.ts",patch:"do not send this text"},files[1]];
  const decision=evaluateKongRelease({...c,files:changes});
  const dispatch=()=>recordKongRelease(store,"owner",key,decision,changes,async message=>{alerts.push(message);return true;});
  await Promise.all([dispatch(),dispatch(),dispatch()]);
  assert.equal(alerts.length,1);assert.match(alerts[0],/Robert.*aprobación/);assert.match(alerts[0],/pull\/17/);
  assert.doesNotMatch(alerts[0],/credentials|do not send/);assert.equal((await dispatch()).notification,"sent");
});
test("unverified candidates never alert, uncertain delivery never falsely succeeds or repeats",async()=>{
  const store=council();let attempts=0;
  const c=candidate(), dispatch=async()=>{attempts++;throw Error("unknown")};
  await recordKongRelease(store,"owner",key,evaluateKongRelease({...c,checks:[]}),files,dispatch);
  assert.equal(attempts,0);
  for(let i=0;i<2;i++)assert.equal((await recordKongRelease(store,"owner",key,evaluateKongRelease(c),files,dispatch)).notification,"unknown");
  assert.equal(attempts,1);
});
test("disabled explicit worker has no side effects",async()=>{
 const saved=process.env.KONG_CLOUD_RELEASE_REVIEW_ENABLED;
 try {delete process.env.KONG_CLOUD_RELEASE_REVIEW_ENABLED;assert.deepEqual(await runKongReleaseWorker(),{enabled:false,decisions:[]});}
 finally {if(saved!==undefined)process.env.KONG_CLOUD_RELEASE_REVIEW_ENABLED=saved;}
});
