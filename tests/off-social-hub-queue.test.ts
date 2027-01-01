import { test } from "node:test";
import assert from "node:assert/strict";
import { SocialHub, memorySocialHubStore } from "../server/social-hub/scheduler";
import { metricoolScheduled, zonedToIso } from "../server/social-hub/metricool-calendar";
import type { SocialNetwork, SocialPostInput } from "../shared/social-hub";

// The six slots are of one day: a post more than 24 hours late is held and does not go out by itself.
const before = "2026-12-26T05:00:00Z", after = "2026-12-28T12:00:00Z";
const url = "https://hub.example.invalid/social-hub-media/clip";
const blocked = "https://STATIC.Metricool.com.:443/video";
const input = (i: number): SocialPostInput => ({
  brand: "blackroom", createdBy: "office:blackroom-cloud", caption: "DJ " + i,
  mediaKind: "video", mediaUrls: [url + i],
  publishAt: zonedToIso("2026-12-27T" + (12 + 2 * i) + ":00:00", "America/New_York"),
  targets: [{network: "facebook", accountId: "a"}, {network: "tiktok", accountId: "b"}],
});
function fixture(transport: typeof fetch) {
  let clock = before, reads = 0;
  const store = memorySocialHubStore();
  const hub = new SocialHub({store, now: () => new Date(clock), autoApproveBrands: ["blackroom"],
    publishingEnabled: true, fetchImpl: transport, maxAttempts: 1,
    credentials: {get: async (network: SocialNetwork, accountId: string) => {
      reads++; return { network, accountId, accessToken: "fixture-only" };
    }},
  });
  return {store, hub, advance() {clock = after;}, reads: () => reads};
}

test("six existing Black Room slots survive a disabled calendar, then use native transports once", async () => {
  const calls: string[] = [];
  const f = fixture(async (target, init) => {
    const host = new URL(String(target)).hostname;
    calls.push(host);
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    assert.ok(["graph.facebook.com", "open.tiktokapis.com"].includes(host));
    assert.doesNotMatch(String(init?.body), /metricool/i);
    return Response.json({ id:"fb", data: { publish_id:"tt" } });
  });
  const slots = Array.from({length:6}, (_, i) => f.hub.create(input(i)));
  assert.equal(new Set(slots.map(s=>s.publishAt)).size, 6);
  assert.equal(slots[0].publishAt,"2026-12-27T17:00:00.000Z");
  const waiting = f.hub.create({...input(1),brand:"other"});
  assert.equal(waiting.status,"pending_approval");
  const copy = f.store.load();
  const cal = await metricoolScheduled(new Date(before),new Date(after),{fetcher:async()=>{calls.push("wrong");throw Error("unexpected calendar");}});
  assert.equal(cal.configured, false);
  assert.deepEqual(await f.hub.runDue(),[]);
  assert.deepEqual(f.store.load(), copy);assert.deepEqual(calls,[]);assert.equal(f.reads(),0);
  f.advance();
  const done = await f.hub.runDue();
  assert.deepEqual(done.map(p=>p.id), slots.map(p=>p.id));
  assert.ok(done.every(p=>p.status==="published" && p.results.length===2 && p.approvedBy==="auto:brand-allowlist"));
  assert.deepEqual(await f.hub.runDue(),[]);assert.equal(calls.length,12);
  assert.equal(calls.filter(h=>h==="graph.facebook.com").length,6);
  assert.equal(calls.filter(h=>h==="open.tiktokapis.com").length,6);
  assert.deepEqual(f.hub.get(waiting.id),waiting);
});

test("direct media from a disabled host is refused even if entered manually in a carousel", async () => {
  const f = fixture(async()=>{throw Error("no transport");});
  for(const bad of [blocked,"https:metricool.com/file","//App.Metricool.COM/file","https://metricool.com/file","https://me@ai.metricool.com/file"]){
    assert.throws(()=>f.hub.create({...input(0),mediaKind:"carousel",mediaUrls:[url,bad]}),/METRICOOL_DISABLED/);
  }
  assert.equal(f.hub.list().length,0);
  assert.doesNotThrow(()=>f.hub.create({...input(0),mediaUrls:["https://metricool.com.example.invalid/video"]}));
});

test("a previously scheduled blocked URL is held intact, manual attempts do not consume approval or stop other posts", async () => {
  const outgoing: string[]=[];
  const f = fixture(async (target,init)=>{outgoing.push(String(init?.body));return Response.json({id:"fb",data:{publish_id:"tt"}});});
  const hold=f.hub.create(input(0)), other=f.hub.create(input(1));
  const state=f.store.load();state.posts[0].mediaUrls=[blocked];f.store.save(state);
  const snapshot=f.hub.get(hold.id);f.advance();
  assert.deepEqual((await f.hub.runDue()).map(p=>p.id),[other.id]);
  await assert.rejects(f.hub.publishNow(hold.id),/METRICOOL_DISABLED/);
  assert.deepEqual(f.hub.get(hold.id),snapshot);assert.equal(f.reads(),2);
  assert.equal(outgoing.length,2);assert.doesNotMatch(outgoing.join(" "),/metricool/i);
});

for (const which of ["media-redirect", "upload-location", "independent-video"] as const) {
  test("native YouTube uses checked media and upload destinations — " + which, async()=>{
    const seen:string[]=[];
    const f=fixture(async(target,init)=>{
      const s=String(target);seen.push(s);
      if (s===url+"0") {
        assert.equal(init?.redirect,"manual");
        return new Response(null,{status:302,headers:{location:which==="media-redirect"?blocked:"/safe"}});
      }
      if (s==="https://hub.example.invalid/safe") return new Response("bytes", {headers:{"content-type":"video/mp4"}});
      if (s.startsWith("https://www.googleapis.com/upload/")) return new Response(null,{status:200,headers:{location:which==="upload-location"?blocked:"https://upload.example.invalid/v"}});
      if(s==="https://upload.example.invalid/v") { assert.equal(init?.method,"PUT");return Response.json({id:"yt"}); }
      throw Error("unexpected target");
    });
    f.hub.create({...input(0),targets:[{network:"youtube",accountId:"c",options:{title:"Fixture"}}]});
    f.advance();const [result]=await f.hub.runDue();
    assert.doesNotMatch(seen.join(" "),/metricool/i);
    assert.equal(seen.length,which==="media-redirect"?1:which==="upload-location"?3:4);
    assert.equal(result.status,which==="independent-video"?"published":"failed");
    assert.equal(result.approvedBy,"auto:brand-allowlist");
    if(which!=="independent-video")assert.match(result.results[0].error??"",/METRICOOL_DISABLED/);
  });
}

test("an unrelated redirect loop has a bound, and a rejected hop is never fetched", async () => {
  const {checkedSocialFetch} = await import("../server/social-hub/checked-media");
  const seen:string[]=[];
  const transport=checkedSocialFetch(async(target,init)=>{
    seen.push(String(target));
    assert.equal(init?.redirect,"manual");
    return new Response(null,{status:307,headers:{location:"/loop"}});
  });
  await assert.rejects(transport(url), /REDIRECT_LIMIT/);
  assert.equal(seen.length,6);
  await assert.rejects(transport(new Request(blocked)),/METRICOOL_DISABLED/);
  await assert.rejects(transport(new URL(blocked)),/METRICOOL_DISABLED/);
  assert.equal(seen.length,6);
});
