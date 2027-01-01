import test from "node:test";
import assert from "node:assert/strict";
import { clippersSlot, collectPostMetrics, tiktokFeedback } from "../server/social-hub/analytics";

const videoId = "7654321098765432109";
const now = new Date("2026-12-30T12:00:00Z");
async function collect(id: string, ids: string, found = true, history: any[] = []) {
  const calls: string[] = [];
  const result = await collectPostMetrics([{ results: [{ network: "tiktok", status: "published",
    accountId: "a", externalId: id }] }] as any, async () => ({ accessToken: "test" } as any),
    async (url, init) => {
      calls.push(String(url));
      const data = JSON.parse(String(init?.body));
      if (String(url).includes("status/fetch")) {
        assert.equal(data.publish_id, id);
        return new Response('{"error":{"code":"ok"},"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":' + ids + '}}');
      }
      assert.deepEqual(data.filters.video_ids, [videoId]);
      return Response.json({error:{code:"ok"}, data:{videos:found ? [{id:videoId, view_count:0, create_time:1700000000}] : []}});
    }, now, undefined, history);
  return { ...result, calls };
}
test("publish ID resolves losslessly, keeps the source ID and a measured zero", async () => {
  const r = await collect("v_pub_file~1", '[' + videoId + ']');
  assert.deepEqual(r.errors, []);
  assert.equal(r.calls.length, 2);
  assert.equal(r.snapshots[0].externalId, "v_pub_file~1");
  assert.equal(r.snapshots[0].videoId, videoId);
  assert.equal(r.snapshots[0].views, 0);
});
test("pending, ambiguous and missing metrics never turn into zero views", async () => {
  for (const ids of ['[]','[1,2]']) {
    const r = await collect("pending",ids);
    assert.equal(r.calls.length,1);
    assert.equal(r.snapshots.length,0);
  }
  assert.equal((await collect(videoId, '[]', false)).snapshots.length,0);
  assert.equal((await collect("video:"+videoId,'[]')).calls.length,1);
});
test("first comparable observation only, five previous videos minimum, separate accounts and horizons", () => {
  const sample = (i:number,hours:number,views:number,accountId="a") => {
    const start = now.getTime() - (12-i)*86400000;
    return {network:"tiktok" as const, accountId, videoId:String(i), views,
      videoCreatedAt:new Date(start).toISOString(),capturedAt:new Date(start+hours*3600000).toISOString()};
  };
  const rows = tiktokFeedback([sample(5,25,200),sample(5,24,35),sample(5,72,90),sample(4,24,800,"b"),
    sample(6,30,50), ...[10,20,30,40,50].map((v,i)=>sample(i,24,v))],"2026-12-01",now);
  assert.equal(rows.length,8);
  const target = rows.find(r=>r.videoId==="5" && r.hours===24)!;
  assert.equal(target.medianViews,30);
  assert.equal(target.viewsAboveMedian,5);
  assert.equal(rows.filter(r=>r.medianViews!==null).length,1);
});
test("reuse video ID only for matching account and publication", async () => {
  const prior = (await collect("pub",'['+videoId+']')).snapshots;
  assert.equal((await collect("pub","[]",true,prior)).snapshots[0].videoId,videoId);
  assert.equal((await collect("pub","[]",true,[{...prior[0],accountId:"b"}])).snapshots.length,0);
});
test("Miami slots learn from video creation time and ignore busy slots and other profiles", () => {
  const past = Array.from({length:10},(_,i)=>{
    const start = Date.UTC(2026,11,i+1,i%2 ? 22 : 14);
    return {accountId:"a",network:"tiktok" as const,videoId:String(i),views:i%2 ? 400 : 10,
      videoCreatedAt:new Date(start).toISOString(), capturedAt:new Date(start+28*3600000).toISOString()};
  });
  const first = "2026-12-30T14:00:00.000Z", second = "2026-12-30T22:00:00.000Z";
  assert.equal(clippersSlot(past,[],"a",now).toISOString(),second);
  assert.equal(clippersSlot(past.slice(1),[],"a",now).toISOString(),first);
  assert.equal(clippersSlot(past,[],"b",now).toISOString(),first);
  assert.equal(clippersSlot(past,[{publishAt:second,status:"scheduled",targets:[{network:"tiktok",accountId:"a"}]}] as any,"a",now).toISOString(),first);
  assert.equal(clippersSlot([],[],"a",new Date("2026-07-01T10:00Z")).getUTCHours(),13);
});
