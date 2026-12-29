import test from 'node:test';
import assert from 'node:assert/strict';
import { METRICOOL_DISABLED } from '../shared/metricool-offline.mjs';
const scenario = title => METRICOOL_DISABLED ? 'offline refusal before dispatch | '+title : title;
async function assertBlocked(args) {
 const attempts=[];
 const deny=key=>{ attempts.push(String(key)); throw Error('unexpected I/O: '+String(key)); };
 const dependency=new Proxy({}, {get:(_,key)=>deny(key),set:(_,key)=>deny(key)});
 const guarded={...args, store:dependency, metricool:dependency, stager:dependency};
 for(const key of ['fetch','clock','loadFinal','loadPrivate','verifyFile','verifyReceipt','loadTrack','verifyAudio','liveCheck'])
   guarded[key]=()=>deny(key);
 assert.deepEqual(await runReviewedDerivatives(guarded), {
   status:'disabled',scheduled:0,held:['METRICOOL_DISABLED'],verificationPending:0,assetsRemoved:0,
 });
 assert.deepEqual(attempts,[]);
}

import {readFile} from 'node:fs/promises';
import {derivativeFixture,DERIVATIVE_NOW as NOW} from './helpers/reviewed-derivative-fixture.mjs';
import {validateReviewedDerivativeManifest,reviewedDerivativeDigest,approveReviewedDerivative} from '../shared/clippers-reviewed-derivative.mjs';
import {APPROVED_DERIVATIVE_INSTRUMENTAL as TRACK,DERIVATIVE_AUDIO_PIPELINE} from '../shared/clippers-derivative-audio.mjs';
import {emptyStreamerState} from '../script/clippers-streamer-discovery.mjs';
import {runReviewedDerivatives} from '../script/clippers-reviewed-derivative-worker.mjs';
import {mediaConflict} from '../shared/clippers-account-lanes.mjs';
import {lacyShapes as shapes,lacyManifestOf as manifestOf} from './helpers/reviewed-lacy-source-manifest.mjs';
test(scenario('all five actual reviewed metadata shapes pass inactive end-to-end mocked final-file dispatch without changing files/captions or pretending VOD anchors'),async()=>{
 assert.equal(shapes.length,5);assert.equal(shapes.filter(s=>s.sourceUrl.includes('/videos/')).length,3);
 for(const item of shapes){const m=manifestOf(item);assert.equal(validateReviewedDerivativeManifest(m,NOW),m);const digest=reviewedDerivativeDigest(m),record=approveReviewedDerivative({status:'proposed',manifest:m,manifestSha256:digest},{principal:'fixture-owner',operatorLabel:'TEST ONLY delegated operator',now:NOW,expectedDigest:digest,attestRights:true,attestExternalQa:true});let s=emptyStreamerState();s.creators[m.source.creatorKey]={policy:{source:'fixture-only:checked',status:'allowed_unless_prohibited'}};s.reviewedDerivatives={version:1,records:{[m.id]:record}};const store={read:async()=>JSON.stringify(s),transact:async(_k,fn)=>{s=JSON.parse(await fn(JSON.stringify(s)));}};let writes=0,audioChecks=0;
 const args={owner:'fixture-owner',store,config:{enabled:true,killSwitch:false,dryRun:false,destinations:[m.destination]},clock:()=>NOW,loadFinal:async media=>{assert.equal(media.sha256,item.mediaSha256);return{file:'/fixture-only/reviewed-final',cleanup:async()=>{}};},verifyFile:async()=>true,verifyReceipt:async()=>true,loadTrack:async()=>({file:'/fixture-only/official-track',cleanup:async()=>{}}),verifyAudio:async input=>{audioChecks++;assert.equal(input.profile.report.decodedAudioPcmSha256,item.audioQa.decodedAudioPcmSha256);},liveCheck:async()=>({allowed:true,verifierId:m.rights.licenseTerm.verifierId,manifestSha256:digest,checkedAt:new Date(NOW).toISOString()}),stager:{upload:async()=>({id:1,url:'https://github.com/fixture-only/asset.mp4'}),remove:async()=>true},metricool:{reviewedDerivativeCalendar:async()=>[],preflight:async()=>{},crossAccountPreflight:async()=>{},schedule:async(_d,p)=>{await p.beforeWrite();writes++;assert.equal(p.caption,item.caption);return{commercialDisclosureVerified:true,id:'1',uuid:'fixture-only-'+item.id,mediaUrl:m.media.url};}}};
 if(METRICOOL_DISABLED){ await assertBlocked(args); assert.equal(writes,0); assert.equal(audioChecks,0); continue; }
 const r=await runReviewedDerivatives(args);
 assert.equal(r.scheduled,1,item.id);assert.equal(writes,1);assert.equal(audioChecks,1);assert.equal(s.cloudPublish.posts[0].segment.start,item.boundedVodAnchor.fileStartSecondsEstimate+item.sourceInterval[0]-item.boundedVodAnchor.uncertaintySeconds);assert.equal(s.cloudPublish.posts[0].physicalSource.sha256,item.sourceSha256);assert.equal(s.sourceAuthorizations,undefined);
 }
});
test('same verified physical file supports exact disjoint intervals; overlap, identical final bytes or different unverified files remain held',()=>{
 const physical={quality:'verified_physical_file',sha256:'a'.repeat(64),start:103.8,end:116};const entry={candidateId:'twitch-vod:123:physical',segment:{key:'twitch-vod:123',start:null},physicalSource:physical,mediaSha256:'b'.repeat(64),destinationKey:'one'};
 const q={candidateId:entry.candidateId,segment:entry.segment,physicalSource:{...physical,start:116,end:149.7},mediaSha256:'c'.repeat(64),destinationKey:'one'};
 assert.equal(mediaConflict([entry],q),null);assert.ok(mediaConflict([entry],{...q,physicalSource:{...q.physicalSource,start:115.9}}));assert.ok(mediaConflict([entry],{...q,mediaSha256:entry.mediaSha256}));assert.ok(mediaConflict([entry],{...q,physicalSource:{...q.physicalSource,sha256:'d'.repeat(64)}}));
});

test(scenario('actual same-file pacing → side-mission runs sequentially, rehydrates fresh prior receipt and preserves physical provenance through every ledger'),async()=>{
 const pacing=manifestOf(shapes.find(s=>s.id.includes('session-pacing'))),side=manifestOf(shapes.find(s=>s.id.includes('side-mission')));let clock=NOW,writes=0;const actual=[];
 side.scheduledAt=new Date(NOW+3600000+180000).toISOString();side.windowStart=new Date(NOW+3600000).toISOString();side.windowEnd=new Date(NOW+3600000+300000).toISOString();side.expiresAt=side.windowEnd;side.rights.membership.joinedObservedAt=new Date(NOW+3600000).toISOString();side.rights.membership.leaseExpiresAt=new Date(NOW+7200000).toISOString();
 let state=emptyStreamerState();state.creators[pacing.source.creatorKey]={policy:{source:'fixture-only:checked',status:'allowed_unless_prohibited'}};state.reviewedDerivatives={version:1,records:{}};
 for(const m of [pacing,side]){const sha=reviewedDerivativeDigest(m);state.reviewedDerivatives.records[m.id]=approveReviewedDerivative({status:'proposed',manifest:m,manifestSha256:sha},{principal:'fixture-owner',operatorLabel:'TEST ONLY',now:m===side?NOW+3600000:NOW,expectedDigest:sha,attestRights:true,attestExternalQa:true});}
 const store={read:async()=>JSON.stringify(state),transact:async(_k,fn)=>{state=JSON.parse(await fn(JSON.stringify(state)));}};
 const args={owner:'fixture-owner',store,config:{enabled:true,dryRun:false,killSwitch:false,destinations:[pacing.destination],clipsPerRun:1},clock:()=>clock,loadFinal:async()=>({file:'/fixture-only/final',cleanup:async()=>{}}),verifyFile:async()=>true,verifyReceipt:async()=>true,loadTrack:async()=>({file:'/fixture-only/music',cleanup:async()=>{}}),verifyAudio:async()=>true,liveCheck:async r=>({allowed:true,verifierId:r.manifest.rights.licenseTerm.verifierId,manifestSha256:r.manifestSha256,checkedAt:new Date(clock).toISOString()}),stager:{upload:async()=>({id:++writes,url:'https://github.com/fixture-only/stage'+writes}),remove:async()=>true},metricool:{reviewedDerivativeCalendar:async()=>actual,preflight:async()=>{},crossAccountPreflight:async()=>{},schedule:async(_d,p)=>{await p.beforeWrite();const media=p.caption===pacing.caption?pacing.media.url:side.media.url;const ack={commercialDisclosureVerified:true,id:String(writes),uuid:'fixture-only-uuid-'+writes,mediaUrl:media};actual.push({...ack,destinationKey:'6431685:tiktok:streamersus',scheduledAt:p.scheduledAt,caption:p.caption,confirmedNonPublishingDraft:false});return ack;}}};

 if(METRICOOL_DISABLED){ await assertBlocked(args); clock+=3600000; await assertBlocked(args); assert.equal(writes,0); assert.deepEqual(actual,[]); return; }
 let report=await runReviewedDerivatives(args);assert.equal(report.scheduled,1);clock+=3600000;report=await runReviewedDerivatives(args);assert.equal(report.scheduled,1);assert.equal(state.cloudPublish.posts.length,2);assert.equal(state.cloudPublish.reviewedDerivativeClaims.length,2);assert.equal(state.cloudPublish.mediaLedger[0].physicalSource.sha256,pacing.source.artifactSha256);assert.equal(state.sourceAuthorizations,undefined);
});

test(scenario('all five actual bounded-provenance shapes dispatch sequentially through one shared calendar at five distinct hours'),async()=>{
 let clock=NOW,state=emptyStreamerState(),writes=0;const actual=[];state.creators['twitch:494543675']={policy:{source:'fixture-only:checked',status:'allowed_unless_prohibited'}};state.reviewedDerivatives={version:1,records:{}};
 const store={read:async()=>JSON.stringify(state),transact:async(_k,fn)=>{state=JSON.parse(await fn(JSON.stringify(state)));}};
 const args={owner:'fixture-owner',store,config:{enabled:true,dryRun:false,killSwitch:false,destinations:[derivativeFixture().manifest.destination],clipsPerRun:4},clock:()=>clock,loadFinal:async()=>({file:'/fixture-only/final',cleanup:async()=>{}}),verifyFile:async()=>true,verifyReceipt:async()=>true,loadTrack:async()=>({file:'/fixture-only/music',cleanup:async()=>{}}),verifyAudio:async()=>true,liveCheck:async r=>({allowed:true,verifierId:r.manifest.rights.licenseTerm.verifierId,manifestSha256:r.manifestSha256,checkedAt:new Date(clock).toISOString()}),stager:{upload:async()=>({id:++writes,url:'https://github.com/fixture-only/stage'+writes}),remove:async()=>true},metricool:{reviewedDerivativeCalendar:async()=>actual,preflight:async()=>{},crossAccountPreflight:async()=>{},schedule:async(_d,p)=>{await p.beforeWrite();const r=Object.values(state.reviewedDerivatives.records).find(r=>r.delivery?.id===p.id);const ack={id:String(writes),uuid:'fixture-only-five-'+writes,mediaUrl:r.manifest.media.url,commercialDisclosureVerified:true};actual.push({...ack,destinationKey:'6431685:tiktok:streamersus',scheduledAt:p.scheduledAt,caption:p.caption,confirmedNonPublishingDraft:false});return ack;}}};
 for(const item of shapes){const m=manifestOf(item);m.scheduledAt=new Date(clock+180000).toISOString();m.windowStart=new Date(clock).toISOString();m.windowEnd=new Date(clock+300000).toISOString();m.expiresAt=m.windowEnd;m.rights.membership.joinedObservedAt=new Date(clock).toISOString();m.rights.membership.leaseExpiresAt=new Date(clock+3600000).toISOString();const sha=reviewedDerivativeDigest(m);state.reviewedDerivatives.records[m.id]=approveReviewedDerivative({status:'proposed',manifest:m,manifestSha256:sha},{principal:'fixture-owner',operatorLabel:'TEST ONLY',now:clock,expectedDigest:sha,attestRights:true,attestExternalQa:true});
 if(METRICOOL_DISABLED){ await assertBlocked(args); clock+=3600000; continue; }
 const report=await runReviewedDerivatives(args);assert.equal(report.scheduled,1,item.id+':'+report.held.join(','));clock+=3600000;}
 if(METRICOOL_DISABLED){ assert.equal(writes,0); assert.deepEqual(actual,[]); assert.equal(Object.keys(state.reviewedDerivatives.records).length,5); return; }
 assert.equal(actual.length,5);assert.equal(state.cloudPublish.reviewedDerivativeClaims.length,5);assert.equal(state.cloudPublish.posts.length,5);assert.equal(new Set(actual.map(r=>r.scheduledAt.slice(0,13))).size,5);assert.equal(state.sourceAuthorizations,undefined);
});

test('bounded parent uncertainty is conservative across different physical files while correlated same-file intervals stay disjoint',()=>{
 const a={candidateId:'clip-a',destinationKey:'one',physicalSource:{quality:'verified_physical_file',sha256:'a'.repeat(64),start:0,end:60},segment:{key:'twitch-vod:1',start:99.5,end:160.5}};
 const q={candidateId:'clip-b',destinationKey:'two',physicalSource:{quality:'verified_physical_file',sha256:'b'.repeat(64),start:0,end:10},segment:{key:'twitch-vod:1',start:160.3,end:171.3}};
 assert.ok(mediaConflict([a],{...q,segment:{key:'twitch-vod:1',start:165}}),'a legacy end-like anchor must not bypass the bounded source interval');
 assert.ok(mediaConflict([a],q));assert.equal(mediaConflict([a],{...q,segment:{key:'twitch-vod:1',start:160.5,end:171.5}}),null);
});
