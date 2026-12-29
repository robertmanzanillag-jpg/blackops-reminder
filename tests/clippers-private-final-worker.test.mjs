import test from 'node:test';
import assert from 'node:assert/strict';
import { METRICOOL_DISABLED } from '../shared/metricool-offline.mjs';
const scenario = title => METRICOOL_DISABLED ? 'offline refusal before dispatch | '+title : title;
async function assertBlocked(args, reconcile=false) {
 const attempts=[];
 const deny=key=>{ attempts.push(String(key)); throw Error('unexpected I/O: '+String(key)); };
 const dependency=new Proxy({}, {get:(_,key)=>deny(key),set:(_,key)=>deny(key)});
 const guarded={...args, store:dependency, metricool:dependency, stager:dependency};
 for(const key of ['fetch','clock','loadFinal','loadPrivate','verifyFile','verifyReceipt','loadTrack','verifyAudio','liveCheck'])
   guarded[key]=()=>deny(key);
 assert.deepEqual(await runReviewedDerivatives(guarded), {
   status:'disabled',scheduled:0,held:['METRICOOL_DISABLED'],verificationPending:0,assetsRemoved:0,
 });
 if(reconcile) assert.deepEqual(await reconcileReviewedDerivativeCopies(guarded), {
   checked:0,verified:0,nonpublishingDrafts:0,held:['METRICOOL_DISABLED'],
 });
 assert.deepEqual(attempts,[]);
}

import {readFile,access} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {derivativeFixture,DERIVATIVE_NOW as NOW,fixtureProbe} from './helpers/reviewed-derivative-fixture.mjs';
import {lacyShapes,lacyManifestOf} from './helpers/reviewed-lacy-source-manifest.mjs';
import {reviewedDerivativeDigest,approveReviewedDerivative} from '../shared/clippers-reviewed-derivative.mjs';
import {runReviewedDerivatives} from '../script/clippers-reviewed-derivative-worker.mjs';
import {reconcileReviewedDerivativeCopies} from '../script/clippers-reviewed-copy-reconcile.mjs';
import {emptyStreamerState,STREAMER_STATE_NAMESPACE} from '../script/clippers-streamer-discovery.mjs';
import {reservePrivateFinal,putPrivateFinalChunk,finalizePrivateFinal,privateFinalStatus,sealPrivateFinal,inspectPrivateFinalForApproval,cleanupPrivateFinals,CHUNK_BYTES} from '../script/clippers-private-final-store.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex'),owner='fixture-owner',ns=STREAMER_STATE_NAMESPACE(owner);
function storeOf(){const data=new Map();return{data,read:async k=>data.get(k)??null,transact:async(k,fn)=>{const result=await fn(data.get(k)??null);data.set(k,result);return result;}};}
function privateRecord(bytes,id='private-worker-fixture'){
 const m=derivativeFixture().manifest;m.id=id;m.media={storageKind:'private_council_v1',privateFinalRef:'final-'+hash(bytes),sha256:hash(bytes),byteLength:bytes.length,durationSeconds:20,width:1080,height:1920,audio:'absent'};m.qa.finalSha256=m.media.sha256;m.baseline={fromDay:'2026-11-20',throughDay:'2026-11-24',sourceOriginAt:'2026-11-21T10:00:00Z',originEvidenceReference:'fixture-only:vod-origin',originEvidenceSha256:'a'.repeat(64),rows:[]};
 return{status:'proposed',proposedBy:owner,manifest:m,manifestSha256:reviewedDerivativeDigest(m)};
}
async function put(store,record,bytes,clock=NOW){await reservePrivateFinal({store,owner,record,now:clock});for(let start=0,index=0;start<bytes.length;start+=CHUNK_BYTES,index++){const chunk=bytes.subarray(start,Math.min(start+CHUNK_BYTES,bytes.length));await putPrivateFinalChunk({store,owner,record,index,bytes:chunk,sha256:hash(chunk),now:clock});}await finalizePrivateFinal({store,owner,record,now:clock});}
function approved(record,now=NOW){return approveReviewedDerivative(record,{principal:owner,operatorLabel:'TEST ONLY',expectedDigest:record.manifestSha256,attestRights:true,attestExternalQa:true,now});}
async function registry(store,record){const s=emptyStreamerState();s.creators[record.manifest.source.creatorKey]={policy:{source:'fixture-only:checked',status:'allowed_unless_prohibited'}};s.reviewedDerivatives={version:1,records:{[record.manifest.id]:record}};store.data.set(ns,JSON.stringify(s));}
function deps(store,record,{schedule}={}){const calls={writes:0,sealed:[],removed:0},media=record.manifest.media;return{calls,args:{owner,store,config:{enabled:true,dryRun:false,killSwitch:false,destinations:[record.manifest.destination]},clock:()=>NOW,loadFinal:async()=>{throw Error('native URL ingestion is forbidden in this private test');},loadPrivate:async input=>{const result=await sealPrivateFinal({...input,probe:async()=>fixtureProbe});calls.sealed.push(result.file);return result;},liveCheck:async()=>null,verifyReceipt:async row=>{assert.equal(row.mediaSha256,media.sha256);assert.equal(row.byteLength,media.byteLength);},stager:{upload:async file=>{assert.equal(hash(await readFile(file)),media.sha256);return{id:11,url:'https://github.com/fixture-only/sealed-private.mp4'};},remove:async()=>{calls.removed++;return true;}},metricool:{reviewedDerivativeCalendar:async()=>[],preflight:async()=>{},crossAccountPreflight:async()=>{},schedule:async(_d,item)=>{await item.beforeWrite();calls.writes++;return schedule?schedule(item):{id:'777',uuid:'fixture-exact-777',mediaUrl:'https://static.metricool.com/fixture-only/final.mp4',commercialDisclosureVerified:true};}}}};}
test(scenario('private final flows approved KV→sealed bytes→rights fence→mocked ACK and retires only verified copied bytes, preserving source claims'),async()=>{
 const store=storeOf(),bytes=Buffer.alloc(1536,0x51),proposal=privateRecord(bytes);await registry(store,proposal);await put(store,proposal,bytes);const record=approved(proposal);await registry(store,record);const f=deps(store,record);
 if(METRICOOL_DISABLED){ const before=structuredClone(store.data);
   await assertBlocked(f.args,true);
   assert.deepEqual(store.data,before);
   assert.equal((await privateFinalStatus({store,owner,record})).ready,true);
   assert.deepEqual(f.calls,{writes:0,sealed:[],removed:0}); return; }
 const report=await runReviewedDerivatives(f.args);assert.equal(report.scheduled,1,JSON.stringify(report));assert.equal(report.privateBytesReclaimed,bytes.length);assert.equal(f.calls.writes,1);assert.equal((await privateFinalStatus({store,owner,record})).status,'purged');
 const state=JSON.parse(store.data.get(ns));assert.equal(state.cloudPublish.reviewedDerivativeClaims.length,1);assert.equal(state.reviewedDerivatives.records[record.manifest.id].delivery.confirmedMediaSha256,hash(bytes));for(const file of f.calls.sealed)await assert.rejects(access(file));await runReviewedDerivatives(f.args);assert.equal(f.calls.writes,1);
});
test(scenario('unknown paid copy retains private bytes; bounded read-only exact provider reconciliation can clear flag/draft and free cache without any new write'),async()=>{
 const store=storeOf(),bytes=Buffer.alloc(1536,0x52),proposal=privateRecord(bytes);await registry(store,proposal);await put(store,proposal,bytes);const record=approved(proposal);await registry(store,record);const f=deps(store,record,{schedule:()=>({id:'777',uuid:'fixture-exact-777',mediaUrl:'https://static.metricool.com/fixture-only/final.mp4',commercialDisclosureVerified:false})});
 if(METRICOOL_DISABLED){ const before=structuredClone(store.data);
   await assertBlocked(f.args,true);
   assert.deepEqual(store.data,before);
   assert.equal((await privateFinalStatus({store,owner,record})).ready,true);
   assert.deepEqual(f.calls,{writes:0,sealed:[],removed:0}); return; }
 let report=await runReviewedDerivatives(f.args);assert.equal(report.verificationPending,1,JSON.stringify(report));assert.equal((await privateFinalStatus({store,owner,record})).ready,true);assert.equal(f.calls.removed,0);
 f.args.metricool.reconcileReviewedDerivative=async()=>({id:'777',uuid:'different-uuid',mediaUrl:'https://static.metricool.com/fixture-only/final.mp4',status:'scheduled',commercialDisclosureVerified:true});assert.equal((await reconcileReviewedDerivativeCopies({store,owner,metricool:f.args.metricool,clock:()=>NOW})).verified,0);assert.equal((await cleanupPrivateFinals({store,owner,now:NOW})).retired,0);
 f.args.metricool.reconcileReviewedDerivative=async()=>({id:'777',uuid:'fixture-exact-777',mediaUrl:'https://static.metricool.com/fixture-only/final.mp4',status:'scheduled',commercialDisclosureVerified:true});report=await runReviewedDerivatives(f.args);assert.equal(report.copiesVerified,1);assert.equal(f.calls.writes,1);assert.equal(f.calls.removed,1);assert.equal((await privateFinalStatus({store,owner,record})).status,'purged');
});
test('private bytes with missing permission, missing finalization or changed finalized byte packet never stage publicly',async()=>{
 for(const mode of ['unapproved','incomplete','corrupt']){const store=storeOf(),bytes=Buffer.alloc(1536,0x53),proposal=privateRecord(bytes);await registry(store,proposal);if(mode!=='incomplete')await put(store,proposal,bytes);else await reservePrivateFinal({store,owner,record:proposal,now:NOW});const record=mode==='unapproved'?proposal:approved(proposal);await registry(store,record);if(mode==='corrupt'){const key=[...store.data.keys()].find(k=>k.includes(':chunk:'));const chunk=JSON.parse(store.data.get(key));chunk.data=Buffer.alloc(bytes.length,0x54).toString('base64');store.data.set(key,JSON.stringify(chunk));}const f=deps(store,record);let uploads=0;f.args.stager.upload=async()=>{uploads++;throw Error('must not stage');};await runReviewedDerivatives(f.args);assert.equal(uploads,0);assert.equal(f.calls.writes,0);}
});
// Actual final files remain private local artifacts, not redistributed into the repository or CI.
const evidenceRoot='/Users/robertmanzanilla/.codex/visualizations/2026/11/17/01a1ebbb-0f63-71e1-80fd-30b92e40d8b7/office-verification';let actualBundle;
try{actualBundle=JSON.parse(await readFile(path.join(evidenceRoot,'nov22-authorized-supply/lacy-campaign-production/lacy-five-final-review-bundle.json'),'utf8'));}catch{}
test('all five ACTUAL local finals pass private chunk ingestion and sealed/audio verified mocked dispatch at distinct hours without native fake inputs', {skip:!actualBundle&&'local authorized final files are not available in CI'},async()=>{
 for(const dispatchMode of ['exact','owner_hour_window']){
 const store=storeOf();let clock=NOW+(dispatchMode==='owner_hour_window'?15*60000:0),writes=0;const actual=[],knownMedia=new Map(),state=emptyStreamerState();state.creators['twitch:494543675']={policy:{source:'fixture-only:checked',status:'allowed_unless_prohibited'}};state.reviewedDerivatives={version:1,records:{}};store.data.set(ns,JSON.stringify(state));
 for(const shape of lacyShapes){const item=actualBundle.items.find(x=>x.id===shape.id),bytes=await readFile(item.mediaFile);assert.equal(hash(bytes),shape.mediaSha256);const m=lacyManifestOf(shape);delete m.media.url;m.media.storageKind='private_council_v1';m.media.privateFinalRef='final-'+m.media.sha256;m.scheduledAt=new Date(clock+180000).toISOString();m.windowStart=new Date(clock).toISOString();m.windowEnd=new Date(clock+300000).toISOString();m.expiresAt=m.windowEnd;if(dispatchMode==='owner_hour_window'){const start=new Date(Math.floor(clock/3600000)*3600000).toISOString(),end=new Date(Math.floor(clock/3600000)*3600000+3600000).toISOString();m.dispatch={mode:dispatchMode,timezone:'America/New_York',startAt:start,endAt:end};m.scheduledAt=start;m.windowStart=start;m.windowEnd=end;m.expiresAt=end;}m.rights.membership.joinedObservedAt=new Date(clock).toISOString();m.rights.membership.leaseExpiresAt=new Date(clock+3600000).toISOString();let record={status:'proposed',proposedBy:owner,manifest:m,manifestSha256:reviewedDerivativeDigest(m)};await store.transact(ns,async raw=>{const s=JSON.parse(raw);s.reviewedDerivatives.records[m.id]=record;return JSON.stringify(s);});await put(store,record,bytes,clock);const technical=await inspectPrivateFinalForApproval({store,owner,record,now:clock,loadTrack:async()=>({file:item.musicEvidence.file,cleanup:async()=>{}})});assert.equal(technical.manifestSha256,record.manifestSha256);assert.equal(technical.audioVerification.fullAudioDecoded,true);record=approved(record,clock);await store.transact(ns,async raw=>{const s=JSON.parse(raw);s.reviewedDerivatives.records[m.id]=record;return JSON.stringify(s);});
 if(METRICOOL_DISABLED){
   await assertBlocked({...deps(store,record).args,dispatchMode},true);
   assert.equal((await privateFinalStatus({store,owner,record})).ready,true);
   clock+=3600000;
   continue;
 }
 const report=await runReviewedDerivatives({owner,store,dispatchMode,config:{enabled:true,dryRun:false,killSwitch:false,destinations:[m.destination]},clock:()=>clock,loadFinal:async()=>{throw Error('must not use a fake native URL');},loadTrack:async()=>({file:item.musicEvidence.file,cleanup:async()=>{}}),liveCheck:async r=>({allowed:true,verifierId:m.rights.licenseTerm.verifierId,manifestSha256:r.manifestSha256,checkedAt:new Date(clock).toISOString()}),verifyReceipt:async row=>{const expected=knownMedia.get(row.mediaUrl);assert.ok(expected);assert.equal(row.mediaSha256,expected.sha256);assert.equal(row.byteLength,expected.byteLength);},stager:{upload:async file=>{assert.equal(hash(await readFile(file)),shape.mediaSha256);return{id:++writes,url:'https://github.com/fixture-only/private-'+writes};},remove:async()=>true},metricool:{reviewedDerivativeCalendar:async()=>actual,preflight:async()=>{},crossAccountPreflight:async()=>{},schedule:async(_d,p)=>{await p.beforeWrite();const proof={id:String(writes),uuid:'fixture-only-private-'+writes,mediaUrl:'https://static.metricool.com/fixture-only/copied-'+writes+'.mp4',commercialDisclosureVerified:true};knownMedia.set(proof.mediaUrl,{sha256:shape.mediaSha256,byteLength:bytes.length});actual.push({...proof,caption:p.caption,scheduledAt:p.scheduledAt,destinationKey:'6431685:tiktok:streamersus',confirmedNonPublishingDraft:false});return proof;}}});assert.equal(report.scheduled,1,shape.id+':'+report.held.join(','));assert.equal((await privateFinalStatus({store,owner,record})).ownerUsageBytes,0);clock+=3600000;
 }
 if(METRICOOL_DISABLED){ assert.equal(writes,0); assert.deepEqual(actual,[]); continue; }
 assert.equal(writes,5);assert.equal(new Set(actual.map(r=>r.scheduledAt.slice(0,13))).size,5);assert.equal(JSON.parse(store.data.get(ns)).cloudPublish.reviewedDerivativeClaims.length,5);
 }
});

if(METRICOOL_DISABLED) test('five private metadata shapes retain approval in both modes when offline',async()=>{
 assert.equal(lacyShapes.length,5);
 for(const dispatchMode of ['exact','owner_hour_window']) for(const shape of lacyShapes){
   const store=storeOf(),m=lacyManifestOf(shape);
   delete m.media.url;
   Object.assign(m.media,{storageKind:'private_council_v1',privateFinalRef:'final-'+m.media.sha256});
   if(dispatchMode==='owner_hour_window'){
     const startAt=new Date(Math.floor(NOW/3600000)*3600000).toISOString();
     const endAt=new Date(Date.parse(startAt)+3600000).toISOString();
     m.dispatch={mode:dispatchMode,timezone:'America/New_York',startAt,endAt};
     m.scheduledAt=m.windowStart=startAt;
     m.expiresAt=m.windowEnd=endAt;
   }
   const record=approved({status:'proposed',proposedBy:owner,manifest:m,manifestSha256:reviewedDerivativeDigest(m)});
   await registry(store,record);
   const before=structuredClone(store.data);
   await assertBlocked({...deps(store,record).args,dispatchMode},true);
   assert.deepEqual(store.data,before);
 }
});
