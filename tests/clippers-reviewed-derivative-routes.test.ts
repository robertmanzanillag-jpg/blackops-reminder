import { METRICOOL_DISABLED } from '../shared/metricool-offline.mjs';
import { cloudPublishConfig } from '../script/clippers-streamer-cloud-worker.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { registerReviewedDerivativeRoutes } from '../server/clippers-reviewed-derivative-routes';
import { derivativeFixture, DERIVATIVE_NOW as NOW } from './helpers/reviewed-derivative-fixture.mjs';
import { runReviewedDerivatives } from '../script/clippers-reviewed-derivative-worker.mjs';
import { emptyStreamerState } from '../script/clippers-streamer-discovery.mjs';
import playwright from 'playwright';
const {chromium}=playwright;

async function fixture(reconcile?:any){let raw=JSON.stringify(emptyStreamerState());let clock=NOW;const app=express();app.use(express.json({limit:'300kb'}));
 const memoryStore={read:async()=>raw,transact:async(_key:string,fn:(raw:string)=>Promise<string>)=>raw=await fn(raw)};
 registerReviewedDerivativeRoutes(app,{principal:req=>typeof req.headers['x-fixture-auth']==='string'?req.headers['x-fixture-auth']:null,owner:()=> 'fixture-owner',now:()=>clock,reconcile,store:async()=>memoryStore});
 app.get('/favicon.ico',(_req,res)=>res.status(204).end());
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));const address=server.address() as any,origin=`http://127.0.0.1:${address.port}`,base=origin+'/api/clippers/reviewed-derivatives';
 const manifest:any=derivativeFixture().manifest;manifest.baseline={fromDay:'2026-11-20',throughDay:'2026-11-24',sourceOriginAt:'2026-11-21T10:00:00Z',originEvidenceReference:'fixture-only:vod-start',originEvidenceSha256:'a'.repeat(64),rows:[]};
 async function request(path='',body?:any,actor='fixture-owner',requestOrigin=origin){return fetch(base+path,{method:body?'POST':'GET',headers:{'x-fixture-auth':actor,'content-type':'application/json',origin:requestOrigin},...(body?{body:JSON.stringify(body)}:{})});}
 return{manifest,origin,base,request,store:memoryStore,raw:()=>raw,setClock:(n:number)=>clock=n,close:()=>new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()))};}
async function assertOffline(response:Response) {
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{error:'METRICOOL_DISABLED'});
}

async function assertNoDispatch(f:Awaited<ReturnType<typeof fixture>>,dispatchMode='exact'){
 const before=f.raw(),calls:string[]=[];
 const denied=(op:string)=>async()=>{calls.push(op);throw Error('unexpected '+op);};
 const provider=new Proxy({}, {get:(_,op)=>denied(String(op))});
 const config=cloudPublishConfig({CLIPPERS_STREAMER_CLOUD_PUBLISH_ENABLED:'true'});
 assert.equal(config.dryRun,true);
 for(const dryRun of [config.dryRun,false]){
 const report=await runReviewedDerivatives({
  owner:'fixture-owner',store:f.store,clock:()=>NOW,dispatchMode,
  config:{...config,dryRun,destinations:[f.manifest.destination]},
  metricool:provider,stager:provider,fetch:denied('fetch'),loadFinal:denied('loadFinal'),
 });
 assert.equal(report.status,'disabled');
 assert.deepEqual(report.held,['METRICOOL_DISABLED']);
 assert.equal(report.scheduled,0);
 assert.deepEqual(calls,[]);
 assert.equal(f.raw(),before);
 }
}
test('real HTTP authenticated owner propose/approve/revoke refuses anonymous, other user, CSRF, self-approval and replay',async()=>{
 const f=await fixture();try{
 assert.equal((await f.request('',undefined,'')).status,401);assert.equal((await f.request('',undefined,'other')).status,403);
 assert.equal((await f.request('/propose',{manifest:f.manifest},'fixture-owner','https://evil.example')).status,403);
 assert.equal((await f.request('/propose',{manifest:f.manifest,approval:{principal:'fixture-owner'}})).status,400);
 const proposed=await f.request('/propose',{manifest:f.manifest});assert.equal(proposed.status,201);const record=await proposed.json() as any;assert.equal(record.status,'proposed');assert.equal(record.approval,undefined);
 assert.equal((await f.request('/propose',{manifest:f.manifest})).status,400);
 const approval={id:f.manifest.id,expectedDigest:record.manifestSha256,operatorLabel:'Authorized test operator',attestRights:true,attestExternalQa:true,attestSourceBaseline:true,attestMembership:true};
 assert.equal((await f.request('/approve',{...approval,expectedDigest:'a'.repeat(64)})).status,409);
 assert.equal((await f.request('/approve',{...approval,attestExternalQa:false})).status,409);
 if(METRICOOL_DISABLED){
  const before=f.raw();
  assert.equal((await f.request('/approve',approval,'other')).status,403);
  assert.equal((await f.request('/approve',approval,'fixture-owner','https://foreign.invalid')).status,403);
  assert.equal((await f.request('/approve',{...approval,attestRights:false})).status,409);
  await assertOffline(await f.request('/approve',approval));
  await assertOffline(await f.request('/approve',approval));
  assert.equal(f.raw(),before);
  const ref={id:approval.id,expectedDigest:approval.expectedDigest};
  assert.equal((await f.request('/revoke',ref)).status,200);
  await assertOffline(await f.request('/approve',approval));
  const state=JSON.parse(f.raw());
  assert.equal(state.reviewedDerivatives.records[ref.id].status,'revoked');
  assert.equal(state.sourceAuthorizations,undefined);
  return;
 }
 const approved=await f.request('/approve',approval);assert.equal(approved.status,200);const a=await approved.json() as any;assert.equal(a.approval.principal,'fixture-owner');assert.equal(a.approval.method,'authenticated_owner_authorized_operator');assert.equal(a.origin,'owner_authorized_external_review');
 assert.equal((await f.request('/approve',approval)).status,409);assert.equal((await f.request('/revoke',{id:f.manifest.id,expectedDigest:record.manifestSha256})).status,200);assert.equal((await f.request('/approve',approval)).status,409);
 assert.equal(JSON.parse(f.raw()).sourceAuthorizations,undefined);
 }finally{await f.close();}
});
test('owner review browser renders exact safe proposal, requires all checks and supports approval then revocation without console errors',async()=>{
 let providerProof:any=null;const f=await fixture(async()=>providerProof);let browser:any;try{
 browser=await chromium.launch({headless:true,...(process.platform==='darwin'?{channel:'chrome'}:{})});const context=await browser.newContext({extraHTTPHeaders:{'x-fixture-auth':'fixture-owner'}});const page=await context.newPage();page.setDefaultTimeout(10000);const errors:string[]=[];page.on('pageerror',(e:any)=>errors.push(e.message));
 const external:string[]=[];
 await page.route('**/*',(route:any)=>{
  const url=route.request().url();
  if(new URL(url).origin===f.origin)return route.continue();
  external.push(url);return route.abort();
 });
 await page.goto(f.base+'/review');await page.getByRole('heading',{name:'Revisión de clips autorizados'}).waitFor();await page.locator('#manifest').setInputFiles({name:'reviewed-proposal.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(f.manifest))});await page.getByRole('button',{name:'Preparar para revisar'}).click();await page.locator('legend').filter({hasText:'proposed'}).waitFor();
  if(METRICOOL_DISABLED){
   await page.getByText('Vista previa externa desactivada.',{exact:true}).waitFor();
   assert.equal(await page.locator('video').getAttribute('src'),null);
   assert.equal(await page.getByRole('button',{name:'Aprobar este archivo y horario'}).count(),0);
   await page.getByRole('button',{name:'Revocar autorización'}).click();
   await page.locator('legend').filter({hasText:'revoked'}).waitFor();
  }else{
   await page.getByRole('button',{name:'Aprobar este archivo y horario'}).click();await page.locator('#state').filter({hasText:'derivative_owner_approval_required'}).waitFor();
   await page.getByRole('textbox',{name:'Operador autorizado'}).fill('Owner delegated fixture operator');for(const box of await page.getByRole('checkbox').all())await box.check();
   await page.getByRole('button',{name:'Aprobar este archivo y horario'}).click();await page.locator('legend').filter({hasText:'approved'}).waitFor();await page.getByRole('button',{name:'Revocar autorización'}).click();await page.locator('legend').filter({hasText:'revoked'}).waitFor();
  }
 assert.equal(JSON.parse(f.raw()).reviewedDerivatives.records[f.manifest.id].status,'revoked');
 await f.store.transact('ignored',async raw=>{const s=JSON.parse(raw);s.reviewedDerivatives.records[f.manifest.id].delivery={id:'ui-existing-write',status:'verification_pending',writeStartedAt:new Date(NOW).toISOString(),metricoolId:'777',metricoolUuid:'ui-exact-uuid',reason:'derivative_commercial_disclosure_unverified'};s.cloudPublish={version:1,clips:{},posts:[{id:'ui-existing-write',status:'verification_pending',scheduledAt:f.manifest.scheduledAt}],holds:{},heldQueue:[]};return JSON.stringify(s);});
  if(METRICOOL_DISABLED){
   await page.reload();
   await page.getByText('Conciliación con Metricool desactivada.',{exact:true}).waitFor();
   assert.equal(await page.getByRole('button',{name:'Comprobar envío en Metricool'}).count(),0);
   assert.deepEqual(external,[]);
   assert.deepEqual(errors,[]);
  }else{
   await page.reload();await page.getByRole('button',{name:'Comprobar envío en Metricool'}).click();await page.locator('#state').filter({hasText:'derivative_provider_reconciliation_unverified'}).waitFor();
   providerProof={id:'777',uuid:'ui-exact-uuid',mediaUrl:f.manifest.media.url,status:'nonpublishing_draft',confirmedNonPublishingDraft:true,commercialDisclosureVerified:false};await page.getByRole('button',{name:'Comprobar envío en Metricool'}).click();await page.getByText('Borrador confirmado en Metricool; no se publicará ni se repetirá.').waitFor();assert.deepEqual(errors,[]);
  }
 }finally{await browser?.close();await f.close();}
});

test('authenticated proposal/approval feeds actual runner state and a second HTTP revocation at final provider preflight blocks dispatch',async()=>{
 for(const revoke of [false,true]){const f=await fixture();try{
  const proposal=await(await f.request('/propose',{manifest:f.manifest})).json() as any;
  if(METRICOOL_DISABLED){
   const ref={id:f.manifest.id,expectedDigest:proposal.manifestSha256};
   await assertOffline(await f.request('/approve',{...ref,operatorLabel:'Fixture operator',attestRights:true,attestExternalQa:true,attestSourceBaseline:true,attestMembership:true}));
   if(revoke)assert.equal((await f.request('/revoke',ref)).status,200);
   await assertNoDispatch(f);
   const record=JSON.parse(f.raw()).reviewedDerivatives.records[ref.id];
   assert.equal(record.status,revoke?'revoked':'proposed');
   assert.equal(record.delivery,undefined);
   continue;
  }
  assert.equal((await f.request('/approve',{id:f.manifest.id,expectedDigest:proposal.manifestSha256,operatorLabel:'Delegated fixture operator',attestRights:true,attestExternalQa:true,attestSourceBaseline:true,attestMembership:true})).status,200);
  await f.store.transact('ignored',async raw=>{const s=JSON.parse(raw);s.creators[f.manifest.source.creatorKey]={policy:{source:'fixture_checked',status:'allowed_unless_prohibited'}};return JSON.stringify(s);});
  let writes=0,removed=0;
  const report=await runReviewedDerivatives({owner:'fixture-owner',store:f.store,config:{enabled:true,dryRun:false,killSwitch:false,destinations:[f.manifest.destination]},clock:()=>NOW,
   loadFinal:async()=>({file:'/fixture/sealed-final',cleanup:async()=>{}}),verifyFile:async()=>true,verifyReceipt:async()=>true,liveCheck:async()=>null,
   stager:{upload:async()=>({id:22,url:'https://github.com/fixture/staging/final.mp4'}),remove:async()=>{removed++;return true;}},
   metricool:{reviewedDerivativeCalendar:async()=>[],preflight:async()=>{},crossAccountPreflight:async()=>{},schedule:async(_d:any,item:any)=>{
    if(revoke)assert.equal((await f.request('/revoke',{id:f.manifest.id,expectedDigest:proposal.manifestSha256})).status,200);
    await item.beforeWrite();writes++;return{commercialDisclosureVerified:true,id:'777',uuid:'actual-fixture-777',mediaUrl:f.manifest.media.url};
   }}});
  assert.equal(writes,revoke?0:1);assert.equal(report.scheduled,revoke?0:1);assert.equal(removed,1);if(!revoke){const revoked=await(await f.request('/revoke',{id:f.manifest.id,expectedDigest:proposal.manifestSha256})).json() as any;assert.equal(revoked.reconciliationRequired,true);assert.equal(revoked.cancellationMonitorInstalled,false);}
 }finally{await f.close();}}
});

test('authenticated reconciliation cannot clear a paid pause by unchecked owner reset, wrong UUID or a provider field mismatch',async()=>{
 let proof:any=null;let calls=0;const f=await fixture(async()=>{calls++;return proof;});try{
  const response=await f.request('/propose',{manifest:f.manifest});const record=await response.json() as any;
  await f.store.transact('ignored',async raw=>{const s=JSON.parse(raw);s.reviewedDerivatives.records[f.manifest.id].delivery={id:'existing-write',status:'verification_pending',writeStartedAt:new Date(NOW).toISOString(),metricoolId:'777',metricoolUuid:'exact-uuid',reason:'derivative_commercial_disclosure_unverified'};s.cloudPublish={version:1,clips:{},posts:[{id:'existing-write',status:'verification_pending',scheduledAt:f.manifest.scheduledAt}],holds:{},heldQueue:[],reviewedDerivativeClaims:[{claimId:'existing-write'}]};return JSON.stringify(s);});
  if(METRICOOL_DISABLED){
   const body={id:f.manifest.id,expectedDigest:record.manifestSha256};
   const before=f.raw();
   assert.equal((await f.request('/reconcile',body,'')).status,401);
   assert.equal((await f.request('/reconcile',body,'other')).status,403);
   assert.equal((await f.request('/reconcile',body,'fixture-owner','https://foreign.invalid')).status,403);
   await assertOffline(await f.request('/reconcile',{...body,clear:true}));
   proof={id:'777',uuid:'exact-uuid',mediaUrl:f.manifest.media.url,status:'scheduled',commercialDisclosureVerified:true};
   await assertOffline(await f.request('/reconcile',body));
   assert.equal(calls,0);
   assert.equal(f.raw(),before,'no receipt or quota claim may be rewritten');
   const revoked=await f.request('/revoke',body);
   assert.equal(revoked.status,200);
   const result=await revoked.json() as any;
   assert.equal(result.reconciliationRequired,true);
   assert.equal(result.cancellationMonitorInstalled,false);
   return;
  }
  const body={id:f.manifest.id,expectedDigest:record.manifestSha256};assert.equal((await f.request('/reconcile',{...body,clear:true})).status,409);
  proof={id:'777',uuid:'wrong-uuid',mediaUrl:f.manifest.media.url,status:'scheduled',commercialDisclosureVerified:true};assert.equal((await f.request('/reconcile',body)).status,409);
  proof={...proof,uuid:'exact-uuid',commercialDisclosureVerified:false};assert.equal((await f.request('/reconcile',body)).status,409);
  proof={...proof,status:'nonpublishing_draft',confirmedNonPublishingDraft:true};assert.equal((await f.request('/reconcile',body)).status,200);const s=JSON.parse(f.raw());const d=s.reviewedDerivatives.records[f.manifest.id].delivery;assert.equal(d.status,'held_nonpublishing_draft');assert.equal(d.disclosureReconciledBy,'fixture-owner');assert.equal(s.cloudPublish.posts[0].draft,true);assert.equal(s.cloudPublish.reviewedDerivativeClaims.length,1);
 }finally{await f.close();}
});

test('real owner HTTP admits an immutable hour window, approves after its nominal start and dispatches a separate exact slot through dummy providers',async()=>{
 const f=await fixture();try{
  const start='2026-11-22T15:00:00.000Z',end='2026-11-22T16:00:00.000Z',ready=Date.parse('2026-11-22T15:16:00.000Z');
  Object.assign(f.manifest,{scheduledAt:start,windowStart:start,windowEnd:end,expiresAt:end,dispatch:{mode:'owner_hour_window',timezone:'America/New_York',startAt:start,endAt:end}});
  const proposed=await f.request('/propose',{manifest:f.manifest});assert.equal(proposed.status,201);const record=await proposed.json() as any;assert.equal(record.approval,undefined);
  f.setClock(ready);const approval={id:f.manifest.id,expectedDigest:record.manifestSha256,operatorLabel:'TEST ONLY owner operator',attestRights:true,attestExternalQa:true,attestSourceBaseline:true,attestMembership:true};
  assert.equal((await f.request('/approve',{...approval,dispatch:{mode:'owner_hour_window'}})).status,409,'request JSON cannot add or change a window');assert.equal((await f.request('/approve',approval,'other-owner')).status,403);
  if(METRICOOL_DISABLED){
   await assertOffline(await f.request('/approve',approval));
   await assertNoDispatch(f,'owner_hour_window');
   const saved=JSON.parse(f.raw()).reviewedDerivatives.records[f.manifest.id];
   assert.equal(saved.manifestSha256,record.manifestSha256);
   assert.deepEqual(saved.manifest.dispatch,f.manifest.dispatch);
   assert.equal(saved.approval,undefined);
   assert.equal(saved.delivery,undefined);
   return;
  }
  assert.equal((await f.request('/approve',approval)).status,200);
  await f.store.transact('fixture-only',async raw=>{const s=JSON.parse(raw);s.creators[f.manifest.source.creatorKey]={policy:{status:'allowed_unless_prohibited',source:'TEST ONLY checked policy'}};return JSON.stringify(s);});let writes=0,selected='';
  const out=await runReviewedDerivatives({owner:'fixture-owner',store:f.store,dispatchMode:'owner_hour_window',config:{enabled:true,killSwitch:false,dryRun:false,destinations:[f.manifest.destination]},clock:()=>ready,loadFinal:async()=>({file:'/TEST_ONLY_FINAL',cleanup:async()=>{}}),verifyFile:async()=>true,verifyReceipt:async()=>true,liveCheck:async()=>null,stager:{upload:async()=>({id:11,url:'https://github.com/TEST_ONLY/stage.mp4'}),remove:async()=>true},metricool:{reviewedDerivativeCalendar:async()=>[],preflight:async()=>{},crossAccountPreflight:async()=>{},schedule:async(_d:any,item:any)=>{await item.beforeWrite();writes++;selected=item.scheduledAt;return{id:'777',uuid:'window-http-777',mediaUrl:f.manifest.media.url,commercialDisclosureVerified:true};}}});
  assert.equal(out.scheduled,1,JSON.stringify(out));assert.equal(writes,1);assert.equal(selected,'2026-11-22T15:19:00.000Z');const actual=JSON.parse(f.raw()).reviewedDerivatives.records[f.manifest.id];assert.equal(actual.manifest.scheduledAt,start);assert.equal(actual.manifestSha256,record.manifestSha256);assert.equal(actual.delivery.resolvedScheduledAt,selected);assert.equal(actual.delivery.dispatchManifestSha256,record.manifestSha256);
 }finally{await f.close();}
});
