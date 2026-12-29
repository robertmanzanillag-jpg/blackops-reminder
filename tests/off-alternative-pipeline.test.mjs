import test from "node:test";
import assert from "node:assert/strict";
import native from "node:fs";
import fs from "node:fs/promises";
import {syncBuiltinESMExports} from "node:module";
import {runCloudJob,missingSecrets,youtubeEnv} from "../script/clippers-cloud-lanes.mjs";
import {runCloudPublisher} from "../script/clippers-streamer-cloud-worker.mjs";
import {buildCreditCaption} from "../shared/clippers-streamer-policy.mjs";
import {STREAMER_STATE_NAMESPACE} from "../script/clippers-streamer-discovery.mjs";
import {fixtureGrants} from "./helpers/clippers-source-authorization-fixture.mjs";
import {collectKongAnalytics} from "../script/kong-video-brief.mjs";
const NOW=Date.parse("2026-11-19T14:00:00Z");
function isolate(t){
 const deny=t.mock.method(globalThis,"fetch",async()=>{throw Error("unexpected outbound call")});
 for(const key of ["mkdir","copyFile","rm","writeFile","stat","readdir"])t.mock.method(fs,key,async()=>key==="readdir"?[]:key==="stat"?{size:50}:undefined);
 syncBuiltinESMExports();
 t.after(()=>{const n=deny.mock.callCount();t.mock.restoreAll();syncBuiltinESMExports();assert.equal(n,0);});
}
test("actual cloud dispatcher with simulated Drive, render, YouTube and storage",async t=>{
 isolate(t);
 let rendered=false;
 t.mock.method(native,"createReadStream",()=>[Buffer.from("fixture")]);
 fs.readdir.mock.mockImplementation(async()=>rendered?[{name:"result.mp4",isFile:()=>true,isDirectory:()=>false}]:[]);
 syncBuiltinESMExports();
 const env=Object.fromEntries(missingSecrets("youtube_delivery",{}).map(k=>[k,"fixture"]));
 assert.deepEqual(missingSecrets("content",env),[]);
 assert.deepEqual(missingSecrets("marketplace",env),[]);
 assert.equal(missingSecrets("marketplace",{...env,CLIPPERS_METRICOOL_AUTOPUBLISH_AUTHORIZED:"true"}).length,0);
 assert.ok(!Object.keys(youtubeEnv({...env,METRICOOL_USER_TOKEN:"fixture"})).some(k=>k.includes("METRICOOL")));
 for(const job of ["owned_content","sleep"])for(const enabled of [true,false]){
 rendered=false;
 const events=[],data=new Map();
 const retired={at:new Date(NOW-86400000).toISOString(),by:"owner"};
 data.set("clippers-cloud-lanes:fixture",JSON.stringify({version:1,retired:{content:retired,youtube_delivery:retired}}));
 const store={read:async k=>data.get(k),transact:async(k,fn)=>data.set(k,await fn(data.get(k)??null))};
 const drive={upload:async()=>events.push("persist"),walk:async()=>{events.push("drive");return {files:[],folders:[]}}};
 const run=kind=>async()=>{events.push(kind);if(kind==="render")rendered=true;return {status:"completed",heldReasons:[],errors:[],counts:{}}};
 const runners={content:run("render"),youtube_delivery:run("youtube")};
 await runCloudJob({job,now:NOW,store,owner:"fixture",env:{...env,CLIPPERS_YOUTUBE_CLOUD_UPLOAD_ENABLED:String(enabled)},drive,runners,workspaceRoot:"/virtual"});
 assert.deepEqual(events,enabled?["drive","render","persist","youtube"]:["drive","render","persist"]);
 }
});
test("brief collector declines analytics without a request",async t=>{
 isolate(t);
 const result=await collectKongAnalytics({env:{},now:NOW});
 assert.deepEqual(result,{rows:[],heldReasons:["METRICOOL_DISABLED"]});
});
function candidate(id, creatorKey, handle, extra = {}) {
  const sourceUrl = `https://clips.twitch.tv/${id}`;
  return { id: `twitch-clip:${id}`, platform: 'twitch', kind: 'clip', creatorKey, handle, title: `Locura de ${handle}`, sourceUrl, durationSec: 30, views: 9000,
    publishedAt: new Date(NOW - 2 * 3600_000).toISOString(), observedAt: new Date(NOW).toISOString(), score: 4, clipPolicy: { status: 'allowed_unless_prohibited' },
    download: { mode: 'needs_local_download' }, approval: { status: 'approved', pendingActionId: `pa-${id}` },
    caption: buildCreditCaption({ handle, platform: 'twitch', sourceUrl, title: `Locura de ${handle}` }), ...extra };
}
function baseState(candidates, extra = {}) {
  return { version: 1, updatedAt: null, lastRun: null, takedowns: [], signals: [], candidates, sourceAuthorizations: fixtureGrants(candidates, NOW),
    creators: {
      'twitch:100': { key: 'twitch:100', platform: 'twitch', handle: 'thegrefg', creatorGroupId: null, policy: { status: 'allowed_unless_prohibited', source: 'channel_description_checked' } },
      'twitch:200': { key: 'twitch:200', platform: 'twitch', handle: 'rubius', creatorGroupId: null, policy: { status: 'prohibited', source: 'channel_description' } },
      'twitch:300': { key: 'twitch:300', platform: 'twitch', handle: 'nuevo', creatorGroupId: null, policy: { status: 'allowed_unless_prohibited', source: 'not_checked' } },
    }, ...extra };
}
function memoryStore(state) {
  const data = new Map([[STREAMER_STATE_NAMESPACE('o'), JSON.stringify(state)]]);
  return { data, get state() { return JSON.parse(data.get(STREAMER_STATE_NAMESPACE('o'))); },
    async read(k) { return data.get(k) ?? null; }, async transact(k, fn) { const v = await fn(data.get(k) ?? null); data.set(k, v); return v; } };
}
function approvals(statuses) {
  const executed = [];
  return { executed, async statuses(owner, ids) { return new Map(ids.filter(i => statuses[i]).map(i => [i, statuses[i]])); }, async markExecuted(owner, id, result) { executed.push({ id, result }); } };
}
test("approved fixture renders through the real dry-run branch without staging or consuming approval",async t=>{
 isolate(t);
 const store=memoryStore(baseState([candidate("a","twitch:100","thegrefg")]));
 const ledger=approvals({"pa-a":"approved"});
 const render=t.mock.fn(async()=>({file:"/virtual/clip.mp4",sha256:"b".repeat(64),durationSec:30}));
 const args={store,owner:"o",now:NOW,clock:()=>NOW,approvals:ledger,metricool:null,stager:null,makeDir:async()=>"/virtual",outputDir:"/virtual/out",
 download:async()=>({file:"/virtual/input.mp4",cut:{start:0,duration:30,source:"full_clip"}}),render,detectLanguage:async()=>null,
 fetch:globalThis.fetch};
 const env={CLIPPERS_STREAMER_CLOUD_PUBLISH_ENABLED:"true",CLIPPERS_STREAMER_LANES_ENABLED:"false",CLIPPERS_STREAMER_CLOUD_DRY_RUN:"true"};
 const {report}=await runCloudPublisher({...args,env});
 assert.equal(report.counts.rendered,1);assert.equal(report.counts.scheduled,0);
 assert.equal(fs.copyFile.mock.callCount(),1);
 assert.equal(ledger.executed.length,0);
 const stop=await runCloudPublisher({...args,env:{...env,CLIPPERS_STREAMER_CLOUD_KILL_SWITCH:"true"}});
 assert.equal(stop.report.status,"kill_switch");assert.equal(render.mock.callCount(),1);
});

test("simulated cloud runs never persist lastRun, workspace, leases or media",async t=>{
 isolate(t);
 const deny=t.mock.fn(async()=>{throw Error("unexpected write");});
 const store={read:async()=>null,transact:async(key,change)=>{
   assert.equal(key,"clippers-cloud-lanes:fixture");
   const state=JSON.parse(await change(null));
   assert.deepEqual(state.leases,{});
   for(const lane of Object.values(state.lanes)) {
     assert.equal(lane.lastRun,null);
     assert.equal(lane.lastDryRun.dryRun,true);
   }
 }};
 const drive={walk:async()=>({files:[],folders:[]}),upload:deny};
 const fake=async()=>({status:"completed",counts:{rendered:1},heldReasons:[],errors:[]});
 const runners={content:fake,marketplace:fake,youtube_delivery:deny};
 const configured=Object.fromEntries(missingSecrets("youtube_delivery",{}).map(k=>[k,"fixture"]));
 for(const job of ["owned_content","sleep","marketplace"])for(const env of [{},configured]){
   const result=await runCloudJob({job,now:NOW,store,owner:"fixture",env,drive,runners,workspaceRoot:"/virtual",dryRun:true});
   for(const lane of Object.values(result.lanes)) assert.equal(lane.dryRun,true);
 }
 assert.equal(deny.mock.callCount(),0);
});

test("default per-account routing with a Spanish approved source renders privately", async t=>{
 isolate(t);
 const store=memoryStore(baseState([candidate("a","twitch:100","thegrefg",{language:"es"})]));
 const blocked=t.mock.fn(()=>{throw Error("unexpected provider");});
 const env={CLIPPERS_STREAMER_CLOUD_RENDER_ENABLED:"true",CLIPPERS_STREAMER_CLOUD_PUBLISH_ENABLED:"false"};
 const {report}=await runCloudPublisher({owner:"o",env,now:NOW,clock:()=>NOW,store,approvals:approvals({"pa-a":"approved"}),
   metricool:new Proxy({},{get:blocked}),stager:new Proxy({},{get:blocked}),fetch:blocked,
   makeDir:async()=>"/virtual",outputDir:"/virtual/out",
   download:async()=>({file:"/virtual/in",cut:{duration:30,start:0}}),
   render:async()=>({file:"/virtual/out.mp4",sha256:"a".repeat(64),durationSec:30})});
 assert.equal(report.counts.rendered,1,JSON.stringify({reasons:report.heldReasons,counts:report.counts,errors:report.errors}));
 assert.equal(report.counts.scheduled,0);
 assert.equal(blocked.mock.callCount(),0);
});
