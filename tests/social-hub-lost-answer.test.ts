// The step that makes a post public was sent and nobody answered: it may be live, so it is never sent again.
import test from "node:test";
import assert from "node:assert/strict";
import { memorySocialHubStore, SocialHub } from "../server/social-hub/scheduler";
import type { SocialMediaKind, SocialNetwork } from "@shared/social-hub";

type Case = [SocialNetwork, SocialMediaKind, RegExp, Record<string, string>?];
// Network, kind, and the request that makes it public.
const CASES: Case[] = [
  ["facebook", "video", /\/a\/videos$/], ["facebook", "image", /\/a\/photos$/], ["facebook", "carousel", /\/a\/feed$/], ["facebook", "none", /\/a\/feed$/],
  ["instagram", "video", /media_publish$/], ["instagram", "image", /media_publish$/], ["instagram", "carousel", /media_publish$/],
  ["threads", "none", /threads_publish$/], ["threads", "video", /threads_publish$/], ["tiktok", "video", /video\/init\/$/], ["tiktok", "image", /content\/init\/$/],
  ["youtube", "video", /upload-session$/, { title: "t" }], ["x", "none", /2\/tweets$/], ["linkedin", "none", /rest\/posts$/], ["reddit", "none", /api\/submit$/, { subreddit: "s" }],
];
const ok = (url: string) => url.includes("uploadType=resumable") ? new Response("", { headers: { location: "https://yt.example/upload-session" } })
  : url.startsWith("https://x/") ? new Response("bytes", { headers: { "content-type": "video/mp4" } })
  : new Response(JSON.stringify({ id: "1", status_code: "FINISHED", data: { publish_id: "1", id: "1", name: "1" }, json: { data: { name: "1" } } }), { headers: { "x-restli-id": "1" } });
const lost = () => { throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } } as any); };

async function run([network, mediaKind, last, options]: Case, answer: (isLast: boolean, n: number, url: string) => Response) {
  let final = 0, all = 0;
  const f = (async (u: unknown) => { const url = String(u), isLast = last.test(url); all++; return answer(isLast, isLast ? ++final : all, url); }) as any;
  const hub = new SocialHub({ store: memorySocialHubStore(), credentials: { get: async (n, accountId) => ({ network: n, accountId, accessToken: "t" }) }, fetchImpl: f, publishingEnabled: true, now: () => new Date("2026-06-01T10:00:00Z") });
  const post = hub.create({ brand: "b", caption: "c", mediaKind, mediaUrls: mediaKind === "none" ? [] : ["https://x/1.mp4"], targets: [{ network, accountId: "a", options }], createdBy: "robert", publishAt: "2026-06-01T09:59:00Z" });
  await hub.runDue();
  return { hub, id: post.id, final: () => final, result: hub.get(post.id)!.results[0], status: hub.get(post.id)!.status };
}

for (const c of CASES) test(`${c[0]} ${c[1]}: a lost answer, a cut one, a 502 and a 408 end as unconfirmed after one send`, async () => {
  assert.equal((await run(c, (_l, _n, url) => ok(url))).status, "published");
  const cut = () => new Response(new ReadableStream({ start(s) { s.error(new Error("terminated")); } }));
  for (const [why, bad] of [["lost", lost], ["502", () => new Response("bad gateway", { status: 502 })], ["408", () => new Response("", { status: 408 })], ...(c[0] === "linkedin" ? [] : [["cut", cut]])] as Array<[string, () => Response]>) {
    const r = await run(c, (isLast, _n, url) => isLast ? bad() : ok(url));
    assert.deepEqual([r.final(), r.status, r.result.unconfirmed], [1, "failed", true], why); assert.match(r.result.error!, /^sin confirmar.*No se repite/);
    await r.hub.runDue(); assert.throws(() => r.hub.reschedule(r.id, "2026-06-01T09:00:00Z"), /puede estar publicado/); assert.equal(r.final(), 1);
  }
  // Proof that nothing went out: the network said no (429), or there was never a connection.
  const busy = await run(c, (isLast, n, url) => isLast && n === 1 ? new Response("{}", { status: 429 }) : ok(url)); assert.deepEqual([busy.final(), busy.status], [2, "published"]);
  const unreachable = await run(c, (isLast, n, url) => { if (isLast && n === 1) throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } } as any); return ok(url); }); assert.deepEqual([unreachable.final(), unreachable.status], [2, "published"]);
});

test("before the public step nothing is live yet: a cut there is tried again", async () => {
  for (const c of CASES.filter(([n, k]) => ["instagram", "youtube"].includes(n) || k === "carousel" || n === "threads")) {
    const r = await run(c, (isLast, n, url) => { if (!isLast && n === 1) lost(); return ok(url); });
    assert.deepEqual([r.final(), r.status, r.result.attempts, r.result.unconfirmed], [1, "published", 2, undefined], c.join(" "));
  }
});

test("one network unconfirmed and the other refused: only the refused one is sent when it is asked for again", async () => {
  const sent: string[] = []; let refuse = true, now = Date.parse("2026-06-01T10:00:00Z");
  const f = (async (u: unknown) => { const url = String(u); sent.push(url.includes("tweets") ? "x" : "reddit"); if (url.includes("tweets")) lost(); return refuse ? new Response("{}", { status: 403 }) : ok(url); }) as any;
  const hub = new SocialHub({ store: memorySocialHubStore(), credentials: { get: async (n, accountId) => ({ network: n, accountId, accessToken: "t" }) }, fetchImpl: f, publishingEnabled: true, now: () => new Date(now) });
  const p = hub.create({ brand: "b", caption: "c", mediaKind: "none", mediaUrls: [], targets: [{ network: "x", accountId: "a" }, { network: "reddit", accountId: "a", options: { subreddit: "s" } }], createdBy: "robert", publishAt: "2026-06-01T09:59:00Z" });
  await hub.runDue(); assert.deepEqual(sent, ["x", "reddit"]); refuse = false; hub.reschedule(p.id, new Date(now += 1000).toISOString()); await hub.runDue();
  assert.deepEqual(sent, ["x", "reddit", "reddit"]); assert.equal(hub.get(p.id)!.status, "partially_published"); await assert.rejects(hub.publishNow(p.id), /míralo en la red/); assert.equal(sent.length, 3);
});
