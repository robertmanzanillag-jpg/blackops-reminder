import {test} from "node:test";
import assert from "node:assert/strict";
import {fixtureGrants} from "./helpers/clippers-source-authorization-fixture.mjs";
import {buildCreditCaption} from "../shared/clippers-streamer-policy.mjs";

test("independent paths load, and Drive and YouTube validation needs no Metricool fields", async t=>{
  const trap=t.mock.method(globalThis,"fetch",()=>{throw Error("transport forbidden")});
  for(const name of ["youtube-delivery-worker","drive-workspace","free-local-worker","content-local-worker","streamer-cloud-render"]){
    await import("../script/clippers-"+name+".mjs");
  }
  const {missingSecrets,youtubeEnv}=await import("../script/clippers-cloud-lanes.mjs");
  const env=Object.fromEntries(["GOOGLE_DRIVE_CLIENT_ID","GOOGLE_DRIVE_CLIENT_SECRET","GOOGLE_DRIVE_REFRESH_TOKEN","CLIPPERS_DRIVE_WORKSPACE_FOLDER_ID",
    ...["CHANNEL_ID","CLIENT_ID","CLIENT_SECRET","REFRESH_TOKEN"].map(k=>"CLIPPERS_YOUTUBE_ES_"+k)].map(k=>[k,"fixture"]));
  for(const lane of ["content","youtube_delivery","marketplace"])assert.deepEqual(missingSecrets(lane,env),[]);
  assert.equal(Object.keys(youtubeEnv({...env,METRICOOL_USER_TOKEN:"fixture"})).length,4);
  assert.equal(trap.mock.callCount(),0);
});

test("offline KONG brief discloses missing observations without claiming success", async t=>{
  const trap=t.mock.method(globalThis,"fetch",()=>{throw Error("transport forbidden")});
  const {collectKongAnalytics}=await import("../script/kong-video-brief.mjs");
  const {rows,heldReasons}=await collectKongAnalytics({env:{},fetcher:trap});
  assert.equal(rows.length,0);
  const {buildKongVideoBrief,renderKongVideoBriefMarkdown}=await import("../shared/kong-video-brief.mjs");
  const brief=buildKongVideoBrief({posts:rows,now:Date.now(),heldReasons});
  assert.equal(brief.ideas.length,0);
  assert.match(renderKongVideoBriefMarkdown(brief),/METRICOOL_DISABLED/);
  assert.equal(trap.mock.callCount(),0);
});

test("approved streamer render is reachable in memory with no provider, uploads or ledger writes",async t=>{
  const trap=t.mock.method(globalThis,"fetch",()=>{throw Error("unexpected side effect")});
  const {runCloudPublisher}=await import("../script/clippers-streamer-cloud-worker.mjs");
  const now=Date.parse("2026-11-19T14:00:00Z");
  const base={handle:"thegrefg",platform:"twitch",sourceUrl:"https://clips.twitch.tv/a",title:"Locura de thegrefg"};
  const candidates=[{...base,id:"twitch-clip:a",kind:"clip",creatorKey:"twitch:100",durationSec:30,views:9000,
    publishedAt:new Date(now-7200000).toISOString(),observedAt:new Date(now).toISOString(),score:4,
    clipPolicy:{status:"allowed_unless_prohibited"},download:{mode:"needs_local_download"},
    approval:{status:"approved",pendingActionId:"pa-a"},caption:buildCreditCaption(base)}];
  const state=JSON.stringify({version:1,updatedAt:null,lastRun:null,takedowns:[],signals:[],candidates,
    sourceAuthorizations:fixtureGrants(candidates,now),creators:{"twitch:100":{key:"twitch:100",platform:"twitch",handle:base.handle,
      creatorGroupId:null,policy:{status:"allowed_unless_prohibited",source:"channel_description_checked"}}}});
  const {report}=await runCloudPublisher({
    env:{CLIPPERS_STREAMER_CLOUD_PUBLISH_ENABLED:"true",CLIPPERS_STREAMER_LANES_ENABLED:"false",CLIPPERS_STREAMER_CLOUD_DRY_RUN:"true"},
    owner:"fixture",now,clock:()=>now,store:{read:async()=>state,transact:trap},
    approvals:{statuses:async()=>new Map([["pa-a","approved"]]),markExecuted:trap},metricool:null,stager:null,
    fetch:trap,makeDir:async()=>null,download:async()=>({file:"mock",cut:{duration:30}}),
    render:async()=>({file:"mock",sha256:"b".repeat(64),durationSec:30})});
  assert.equal(trap.mock.callCount(),0);
  assert.equal(report.counts.rendered,1);
  assert.equal(report.counts.scheduled,0);
});
