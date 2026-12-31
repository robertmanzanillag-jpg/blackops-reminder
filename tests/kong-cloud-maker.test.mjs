import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {REPOSITORY,BASE_BRANCH,canonicalJson} from '../script/kong-repair-subscription-worker.mjs';
import {runKongCloudOnce} from '../script/kong-cloud-maker.mjs';
import {REVIEW_RULES_FILE} from '../script/kong-repair-rules.mjs';
import {failureCode,failingFrame,syntax} from '../script/kong-cloud-worker.ts';
test('worker diagnostics expose only known codes and repository locations',()=>{
  const opaque=Object.assign(Error('private issue contents'),{code:'private connection information'});
  opaque.stack='Error: private issue contents\n    at read (/private/home/server/github-client.ts:282:14)';
  assert.equal(failureCode(opaque),'UNKNOWN_FAILURE');
  assert.equal(failingFrame(opaque),'github-client:282');
  assert.equal(failureCode(Object.assign(opaque,{status:403})),'HTTP_403');
  assert.equal(failureCode(Error('PRIVATE_REPOSITORY_REQUIRED')),'PRIVATE_REPOSITORY_REQUIRED');
  opaque.stack='Error: private issue contents\n    at read (/private/home/server/private.ts:282:14)';
  assert.equal(failingFrame(opaque),undefined);
});
const hash=(text,alg='sha256')=>createHash(alg).update(text).digest('hex');
const owner=REPOSITORY.split('/')[0],base='a'.repeat(40),pin='b'.repeat(40),head='c'.repeat(40),tree='d'.repeat(40);
const before='export const plus = (n: number) => n - 1;';
const patch={before,after:before.replace('-','+'),test:"import test from 'node:test'; import assert from 'node:assert/strict'; import {plus} from '../shared/math'; test('increments',()=>assert.equal(plus(1),2));"};
const missing=()=>{throw Object.assign(Error('missing'),{status:404});};
function fixture(path='shared/math.ts') {
  const key='kong-repair:'+hash(canonicalJson([REPOSITORY,'kong','task','error','0'.repeat(64),1]));
  const raw=canonicalJson({version:1,company:'kong',repository:REPOSITORY,repairKey:key,sourceTaskId:'task',errorId:'error',
    fingerprint:'0'.repeat(64),generation:1,summary:'Incorrect calculation',reportedAt:'2026-12-11T15:00:00Z',
    baseBranch:BASE_BRANCH,baseSha:base,engineSourceCommit:pin,regressionScenario:'unsupported',
    evidence:{errorClass:'RangeError',message:'unexpected number',locations:[{filePath:path,lineNumber:1}]}});
  const issue={number:98,url:'https://github.com/'+REPOSITORY+'/issues/98',author:{login:owner},state:'OPEN',lastEditedAt:null,
    body:['<!-- kong-repair-source:'+Buffer.from(raw).toString('base64')+' -->','<!-- kong-repair-source-sha256:'+hash(raw)+' -->',
      'KONG cloud maker: allowed','Budget','PR first','Key','Deployment','Preserve claims'].join('\n')};
  const refs=new Map([['heads/'+BASE_BRANCH,base]]);
  const log=[]; let draft;
  const github={
    graphql:async(_,args)=>({repository:args.number?{issue}:{issues:{nodes:[issue,issue],pageInfo:{hasNextPage:false}}}}),
    repos:{get:async()=>({data:{private:true,full_name:REPOSITORY,permissions:{push:true}}}),
      getContent:async args=>args.path===path?{data:{type:'file',path,size:before.length,content:Buffer.from(before).toString('base64'),
         sha:hash('blob '+before.length+'\0'+before,'sha1'),encoding:'base64'}}:missing()},
    git:{getRef:async({ref})=>refs.has(ref)?{data:{object:{sha:refs.get(ref)}}}:missing(),
      createRef:async({ref,sha})=>{const name=ref.slice(5);if(refs.has(name))throw Error('claimed');refs.set(name,sha);log.push(name);return {data:{ref,object:{sha}}};},
      getCommit:async()=>({data:{tree:{sha:'e'.repeat(40)}}}),
      createTree:async args=>{assert.deepEqual(args.tree.map(t=>t.content),[patch.after,patch.test]);return {data:{sha:tree}};},
      createCommit:async()=>({data:{sha:head,parents:[{sha:base}],tree:{sha:tree}}})},
    pulls:{create:async args=>{draft=args;assert.equal(args.draft,true);log.push('draft');return {data:{number:7}};},
      get:async()=>({data:{number:7,body:draft.body,state:'open',draft:true,head:{repo:{full_name:REPOSITORY},ref:draft.head,sha:head},
        base:{repo:{full_name:REPOSITORY},ref:BASE_BRANCH,sha:base}}})},
    issues:{createComment:async({body})=>log.push(body)}
  };
  const opts={env:{KONG_CLOUD_WORKER_ENABLED:'true',KONG_REPAIR_CHECKER_ENGINE_COMMIT:pin},github,ready:async()=>true,syntax,
    generate:async({prompt,key:input})=>{assert.equal(input,key);assert.ok(prompt.includes(before));log.prompt=prompt;assert.ok(Buffer.byteLength(prompt)<12000);log.push('generate');return JSON.stringify(patch);}};
  return {opts,log,refs,issue,key,github,run:()=>runKongCloudOnce(opts)};
}

test('cloud claims one generation, validates a patch and re-reads the draft',async()=>{
  const {run,log,key}=fixture();
  assert.deepEqual(await run(),{state:'awaiting_checker',repairKey:key,prNumber:7,headSha:head});
  assert.match(log[0],/heads\/codex\/repair-claim/);
  assert.equal(log[1],'generate');
  assert.match(log.at(-1),/kong-repair-maker:/);
  assert.equal((await run()).state,'no_eligible_work');
  assert.equal(log.length,5);
});
test('the strict rules are in the prompt only with the reviewer on and for a listed file',async()=>{
  const listed='shared/exampleList.ts';
  const good=JSON.stringify({version:1,files:[listed],checks:{'Example proof':'.github/workflows/a.yml','Production build':'.github/workflows/a.yml'},proof:'Example proof'});
  for(const [path,flag,strict,list=good] of [[listed,'true',false,''],[listed,'true',false,'{'],[listed,'true',true],[listed,undefined,false],[listed,'false',false],['shared/math.ts','true',false],['shared/math.ts',undefined,false]]) {
    const x=fixture(path), read=x.github.repos.getContent; x.opts.env.KONG_AUTO_REVIEW_ENABLED=flag;
    x.github.repos.getContent=async args=>{if(args.path!==REVIEW_RULES_FILE)return read(args);assert.equal(args.ref,base);assert.equal(flag,'true','not even asked with the reviewer off');if(!list)missing();return {data:{content:Buffer.from(list).toString('base64')}};}; await x.run().catch(()=>{});
    assert.ok(x.log.prompt,path); assert.equal(/A strict checker refuses the draft/.test(x.log.prompt),strict,path+flag); assert.equal(/only keys, values and entries/.test(x.log.prompt),strict);
  }
});
test('disabled, untrusted, stale, sensitive and claimed sources do not spend',async()=>{
  for(const mutate of [
    x=>x.opts.env.KONG_CLOUD_WORKER_ENABLED='false',
    x=>x.opts.env.KONG_CLOUD_REPAIR_KEY='kong-repair:'+'f'.repeat(64),
    x=>x.issue.lastEditedAt='2026-12-11T15:00:01Z',x=>x.issue.author.login='untrusted',
    x=>x.issue.body=x.issue.body.replace('allowed','disabled'),
    x=>x.issue.body=x.issue.body.replace('sha256:','sha256:1'),
    x=>x.refs.set('heads/'+BASE_BRANCH,head),
    x=>x.refs.set('heads/codex/repair-claim/'+x.key.split(':')[1],base),
    x=>x.opts.ready=async()=>false,
  ]) {
    const x=fixture(); mutate(x); await x.run(); assert.deepEqual(x.log,[]);
  }
  const x=fixture('server/checkout.ts'); await x.run(); assert.deepEqual(x.log,[]);
  for(const path of ['client/screens/LoginScreen.tsx','client/screens/WalletScreen.tsx','server/refundTotals.ts','shared/OrderCard.ts','client/screens/misCompras.tsx']) { const y=fixture(path); assert.equal((await y.run()).skipped.FILE_NOT_ALLOWED,2,path); assert.deepEqual(y.log,[]); }
});
test('ambiguous execution and unsafe or malformed output are held',async()=>{
  for(const [answer,state] of [[null,'maker_unknown'],['not json','maker_failed'],[JSON.stringify({...patch,after:'const x = ('}),'maker_failed'],
    [JSON.stringify({...patch,test:patch.test+'; fetch("url")'}),'maker_failed'],[JSON.stringify({...patch,path:'server/auth.ts'}),'maker_failed']]){
    const x=fixture();
    x.opts.generate=async()=>{if(!answer)throw Error('secret data');return answer;};
    assert.equal((await x.run()).state,state);
    assert.equal((await x.run()).state,'no_eligible_work');
    assert.equal(x.log.length,2);
    assert.doesNotMatch(x.log.at(-1),/secret data/);
  }
});
test('lost acknowledgement or a changed base cannot produce a success receipt',async()=>{
  for(const mutate of [x=>x.github.pulls.get=async()=>{throw Error('timeout');},
    x=>x.opts.generate=async()=>{x.refs.set('heads/'+BASE_BRANCH,head);return JSON.stringify(patch);}]){
    const x=fixture();mutate(x);
    assert.match((await x.run()).state,/maker_(failed|unknown)/);
    assert.match(x.log.at(-1),/kong-repair-maker-status:/);
    assert.doesNotMatch(x.log.at(-1),/kong-repair-maker:/);
  }
});
test('an idle run says why each repair was skipped, with fixed reasons and counts only',async()=>{
  const reason=async mutate=>{const x=fixture();mutate(x);const r=await x.run();assert.equal(r.state,'no_eligible_work');return r;};
  assert.deepEqual(await reason(x=>x.issue.body='private text'),{state:'no_eligible_work',repairIssues:0,skipped:{}});
  assert.deepEqual((await reason(x=>x.issue.author.login='untrusted')).skipped,{UNTRUSTED_AUTHOR:2});
  assert.deepEqual((await reason(x=>x.issue.body=x.issue.body.replace('KONG cloud maker: allowed','Use the signed-in Codex subscription.'))).skipped,{NOT_FOR_CLOUD_MAKER:2});
  assert.deepEqual((await reason(x=>x.refs.set('heads/'+BASE_BRANCH,head))).skipped,{STALE_BASE:2});
  assert.deepEqual((await reason(x=>x.refs.set('heads/codex/repair-claim/'+x.key.split(':')[1],base))).skipped,{ALREADY_CLAIMED:2});
  assert.deepEqual((await reason(x=>x.opts.env.KONG_REPAIR_CHECKER_ENGINE_COMMIT=head)).skipped,{ENGINE_PIN_MISMATCH:2});
  assert.deepEqual((await reason(x=>{Object.assign(x.opts.env,{KONG_REPAIR_LANE_V2:'true',KONG_RELEASE_BRANCH:'release/x'});x.refs.set('heads/release/x',base);})).skipped,{UNTRUSTED_OLD_BRANCH:2});
  const stopped=fixture();stopped.opts.env.KONG_REPAIR_LANE_V2='true';
  assert.deepEqual(await stopped.run(),{state:'release_branch_required'});assert.deepEqual(stopped.log,[]);
});
