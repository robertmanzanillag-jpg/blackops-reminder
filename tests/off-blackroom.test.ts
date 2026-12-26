import test from "node:test";
import assert from "node:assert/strict";
import { callMetricoolMcpTool, listMetricoolMcpTools, postMetricoolJsonBytes, scheduleBlackRoomMetricoolPost } from "../server/blackroom-metricool-bridge";
import { collectBlackRoomMetricoolAnalytics } from "../server/blackroom-growth-ceo";
import { createBlackRoomAnalyticsAgent, createReadOnlyMetricoolFetch } from "../server/blackroom-team/blackroom-analytics";
import { createBlackRoomPublisherAgent } from "../server/blackroom-team/blackroom-publisher";
import { BLACKROOM_SCHEDULED_JOBS } from "../server/blackroom-team/scheduler";
import { registerBlackRoomControlRoutes } from "../server/blackroom-control-routes";

const env = { METRICOOL_USER_TOKEN: "fixture", METRICOOL_USER_ID: "1", BLACKROOM_METRICOOL_BRIDGE_PUBLISH_AUTHORIZED: "true", METRICOOL_REQUIRE_APPROVAL_FOR_PUBLISH: "false", BLACKROOM_PUBLISHER_LIVE: "true" };
const now = new Date("2026-12-01T12:00:00Z");
const samples = [{id: "fixture", views: 12, publishedAt: "2026-12-01T10:00:00Z"}];
function tripwire() {
  let calls = 0;
  const forbidden = (): never => { calls++; throw Error("unexpected IO"); };
  return { forbidden, check: () => assert.equal(calls, 0) };
}

test("bridge blocks MCP, raw process, submission and verification before transport", async () => {
  const { forbidden, check } = tripwire();
  await assert.rejects(callMetricoolMcpTool(forbidden, "fixture", "tools/list", {}), /METRICOOL_DISABLED/);
  await assert.rejects(listMetricoolMcpTools({env, fetch: forbidden}), /METRICOOL_DISABLED/);
  await assert.rejects(postMetricoolJsonBytes("https://offline.invalid", "fixture", "{}", 1, forbidden), /METRICOOL_DISABLED/);
  for (const verifyOnly of [false, true]) {
    await assert.rejects(scheduleBlackRoomMetricoolPost({
      caption: "fixture", mediaUrl: "https://offline.invalid/clip", sourceVideoId:"fixture",
      videoFormat:"vertical", durationSeconds:30, publicationDateTime:"2026-12-12T10:00:00Z",
    }, {env, verifyOnly, fetch: forbidden, readPublicationControl: forbidden}), {blocked:true, retainAttempt:true, definitelyNotSubmitted:true});
  }
  check();
});

test("CEO cannot collect live data, local CSV still works with no catalog requests", async () => {
  const { forbidden, check } = tripwire();
  await assert.rejects(collectBlackRoomMetricoolAnalytics({env, now, fetch: forbidden}), /METRICOOL_DISABLED/);
  const report = await collectBlackRoomMetricoolAnalytics({env, now, fetch: forbidden, importedSamplesByNetwork:{tiktok:samples}});
  assert.equal(report.importedSamplesByNetwork?.tiktok, 1);
  assert.ok(Object.values(report.historyRequestsByNetwork ?? {}).every(count => count === 0));
  check();
});

test("team keeps local reports only, including manual refresh with live flags", async () => {
  const { forbidden, check } = tripwire();
  const ctx = {env, now: () => now, fetch: forbidden, state: {load: async () => null, save: async () => {}}} as any;
  const agent = createBlackRoomAnalyticsAgent({collectMetricool:forbidden, readSourceState:async () => ({analyticsImports:{tiktok:{samples}}})});
  await assert.rejects(createReadOnlyMetricoolFetch(forbidden)("https://offline.invalid"), /METRICOOL_DISABLED/);
  const result = await agent.run(ctx, {refresh:true,window:"daily"});
  assert.equal(result.ok, true);
  assert.equal((await createBlackRoomPublisherAgent({schedule:forbidden}).getStatus(ctx)).state, "blocked");
  assert.equal(BLACKROOM_SCHEDULED_JOBS.find(job=>job.id==="publisher-approved")?.enabled(env), false);
  assert.equal(BLACKROOM_SCHEDULED_JOBS.find(job=>job.id==="analytics-daily")?.input.refresh, false);
  check();
});

test("registering device routes does not install the CEO timer", t => {
  const timer = t.mock.method(globalThis, "setInterval", () => { throw Error("unexpected timer"); });
  const routes = new Map<string, Function>();
  const register = (path:string, handler:Function) => routes.set(path,handler);
  registerBlackRoomControlRoutes({get:register, head:register, post:register, put:register} as any);
  assert.ok(routes.has("/api/blackroom-agent/metricool/schedule"));
  assert.equal(timer.mock.callCount(), 0);
});

test("approved and uncertain items remain unchanged on manual dispatch or verify", async () => {
  const {forbidden, check} = tripwire();
  const publisher = createBlackRoomPublisherAgent({schedule:forbidden});
  for (const [action,state] of [["schedule","none"], ["verify","uncertain"]]) {
    const item = {id:"fixture", status:"approved", dispatch:{state}, payload:{channel:"metricool", publicationDateTime:"2026-12-15T15:00:00Z", timezone:"America/New_York"}};
    const ctx = {env, dataDir:"fixture", now:()=>now, fetch:forbidden, state:{load:async ()=>({items:[item]}), save:forbidden}} as any;
    const result = await publisher.actions![action](ctx,{id:item.id});
    assert.equal(result.summary,"METRICOOL_DISABLED");
    assert.equal(item.dispatch.state,state);
  }
  check();
});

test("legacy public staging refuses uploads and does not serve retained copies", async t => {
  const previous=process.env.BLACKROOM_REMOTE_CONTROL_TOKEN;
  const fake="synthetic-qa-device-".repeat(3);
  process.env.BLACKROOM_REMOTE_CONTROL_TOKEN=fake;
  t.after(()=>{if(previous===undefined)delete process.env.BLACKROOM_REMOTE_CONTROL_TOKEN;else process.env.BLACKROOM_REMOTE_CONTROL_TOKEN=previous;});
  const routes=new Map<string, Function>();
  const register=(method:string)=>(url:string,fn:Function)=>routes.set(method+" "+url,fn);
  registerBlackRoomControlRoutes({get:register("GET"),head:register("HEAD"),post:register("POST"),put:register("PUT")} as any);
  const media=[...routes].filter(([key])=>key.includes("/api/blackroom-agent/media/"));
  assert.equal(media.length,8);
  for(const [key,handler] of media) {
    const read=/^(GET|HEAD) /.test(key);
    for (const authorized of [true,false]) {
      let code=0;
      const res={status(n:number){code=n;return this;},end(){},json(body:any){if(code===423)assert.equal(body.error,"METRICOOL_DISABLED");}};
      const req={get:(name:string)=>{assert.equal(name,"authorization");return authorized?"Bearer "+fake:"";},
        get body():never{throw Error("unexpected body read");},get params():never{throw Error("unexpected media access");}};
      await handler(req,res);
      assert.equal(code,read?404:authorized?423:401,key);
    }
  }
});
