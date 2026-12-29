import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {fixtureGrants} from "./helpers/clippers-source-authorization-fixture.mjs";
import {buildCreditCaption} from "../shared/clippers-streamer-policy.mjs";
import {runCloudPublisher, observeBrandPosts, refreshGrowth, createGithubReleaseStager,
  verifyPublicMedia, createApprovalLedger} from "../script/clippers-streamer-cloud-worker.mjs";

test("legacy publish and auto-approve flags, supplied clients and old queue state cannot cause writes", async t=>{
  const trap=t.mock.method(globalThis,"fetch",()=>{throw Error("unexpected side effect")});
  const blockedClient=new Proxy({}, {get(){trap();}});
  const now=Date.parse("2026-11-19T14:00:00Z");
  const base={handle:"thegrefg",platform:"twitch",sourceUrl:"https://clips.twitch.tv/a",title:"Locura de thegrefg"};
  const candidates=[{...base,id:"twitch-clip:a",kind:"clip",creatorKey:"twitch:100",durationSec:30,views:9000,
    publishedAt:new Date(now-7200000).toISOString(),observedAt:new Date(now).toISOString(),score:4,
    clipPolicy:{status:"allowed_unless_prohibited"},download:{mode:"needs_local_download"},
    approval:{status:"approved",pendingActionId:"pa-a"},caption:buildCreditCaption(base)}];
  const state=JSON.stringify({version:1,updatedAt:null,lastRun:null,takedowns:[],signals:[],candidates,
    sourceAuthorizations:fixtureGrants(candidates,now),creators:{"twitch:100":{key:"twitch:100",platform:"twitch",handle:base.handle,
      creatorGroupId:null,policy:{status:"allowed_unless_prohibited",source:"channel_description_checked"}}}});
  const env={CLIPPERS_STREAMER_CLOUD_PUBLISH_ENABLED:"true",CLIPPERS_STREAMER_LANES_ENABLED:"false",
    CLIPPERS_STREAMER_CLOUD_DRY_RUN:"false",CLIPPERS_AUTO_APPROVE_ENABLED:"true",METRICOOL_USER_TOKEN:"fixture",METRICOOL_USER_ID:"1"};
  const download=t.mock.fn(async()=>({file:"mock",cut:{duration:30}}));
  const render=t.mock.fn(async()=>({file:"mock",sha256:"b".repeat(64),durationSec:30}));
  const args={env, owner:"fixture",now,clock:()=>now,store:{read:async()=>state,transact:trap},
    approvals:{statuses:async()=>new Map([["pa-a","approved"]]),markExecuted:trap,autoApprove:trap,insertAutoApproved:trap},
    metricool:blockedClient,stager:blockedClient,fetch:trap,makeDir:async()=>null,download,render};
  const {report}=await runCloudPublisher(args);
  assert.equal(report.dryRun,true);
  assert.equal(report.autoApproval.enabled,false);
  assert.equal(report.counts.rendered,1);
  assert.equal(report.counts.scheduled,0);
  assert.equal(report.counts.assetsRemoved,0);
  for(const approval of ["pending","rejected"]){
    const held=await runCloudPublisher({...args,approvals:{...args.approvals,statuses:async()=>new Map([["pa-a",approval]])}});
    assert.equal(held.report.counts.rendered,0);
  }
  const noRights=await runCloudPublisher({...args,store:{read:async()=>JSON.stringify({...JSON.parse(state),sourceAuthorizations:[]}),transact:trap}});
  assert.equal(noRights.report.counts.rendered,0);
  const stopped={...args,store:{read:trap,transact:trap}};
  assert.equal((await runCloudPublisher({...stopped,growthOnly:true})).skipped,true);
  assert.equal((await runCloudPublisher({...stopped,env:{...env,CLIPPERS_STREAMER_CLOUD_KILL_SWITCH:"true"}})).report.status,"kill_switch");
  assert.equal((await runCloudPublisher({...stopped,env:{...env,CLIPPERS_STREAMERS_CLOUD_ENABLED:"false"}})).skipped,true);
  assert.equal((await runCloudPublisher({...stopped,env:{}})).skipped,true);
  await assert.rejects(observeBrandPosts(args),/METRICOOL_DISABLED/);
  await assert.rejects(refreshGrowth(args),/METRICOOL_DISABLED/);
  await assert.rejects(verifyPublicMedia("https://example.invalid",trap),/METRICOOL_DISABLED/);
  assert.throws(()=>createGithubReleaseStager({fetch:trap}),/METRICOOL_DISABLED/);
  assert.deepEqual(Object.keys(createApprovalLedger(trap)),["statuses"]);
  assert.equal(trap.mock.callCount(),0);
  assert.equal(download.mock.callCount(),1);
  assert.equal(render.mock.callCount(),1);
});

test("only the private one-day render artifact remains with read-only checkout and existing controls",async()=>{
  const y=await readFile(new URL("../.github/workflows/clippers-streamers-publish.yml",import.meta.url),"utf8");
  assert.match(y,/workflow_run:/);
  assert.match(y,/workflow_dispatch:/);
  assert.match(y,/contents: read/);
  assert.doesNotMatch(y,/contents: write|METRICOOL_USER|GITHUB_TOKEN|--growth-only|reviewed-hour-window|OFFICE_SOURCE_REF/);
  assert.match(y,/CLIPPERS_STREAMER_CLOUD_KILL_SWITCH != 'true'/);
  assert.match(y,/hour >= 9 && hour <= 19 && minute < 15/);
  assert.match(y,/--respect-interval/);
  assert.match(y,/CLIPPERS_STREAMER_CLOUD_DRY_RUN: 'true'/);
  assert.match(y,/CLIPPERS_AUTO_APPROVE_ENABLED: 'false'/);
  assert.match(y,/github.event.repository.private == true\s+uses: actions\/upload-artifact@v4/);
  assert.match(y,/retention-days: 1/);
});

test("render permission can be separated from the legacy publishing switch", async()=>{
  const {cloudPublishConfig}=await import("../script/clippers-streamer-cloud-worker.mjs");
  const active=cloudPublishConfig({CLIPPERS_STREAMER_CLOUD_RENDER_ENABLED:"true",CLIPPERS_STREAMER_CLOUD_PUBLISH_ENABLED:"false"});
  assert.equal(active.enabled,true);
  assert.equal(active.dryRun,true);
  assert.equal(cloudPublishConfig({CLIPPERS_STREAMER_CLOUD_RENDER_ENABLED:"false",CLIPPERS_STREAMER_CLOUD_PUBLISH_ENABLED:"true"}).enabled,false);
  assert.equal(cloudPublishConfig({}).enabled,false);
});
