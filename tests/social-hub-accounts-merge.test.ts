// Connected accounts when two copies of the server save them at once.
import test from "node:test";
import assert from "node:assert/strict";
import { hydrateSocialHub, kvFlush, kvRefresh, kvSet, memoryBackend } from "../server/social-hub/persist";
import { loadTokens, oauthCredentialStore, removeToken, upsertTokens, type StoredToken } from "../server/social-hub/oauth";
import { persistentSocialHubStore, SocialHub } from "../server/social-hub/scheduler";

Object.assign(process.env, { SOCIAL_HUB_TOKEN_KEY: "k".repeat(32), SH_X_CLIENT_ID: "x", SH_X_CLIENT_SECRET: "y" });
const token = (accountId: string, extra: Partial<StoredToken> = {}): StoredToken => ({ network: "x", accountId, label: `@${accountId}`, accessToken: `t-${accountId}`, connectedAt: "2026-01-01", ...extra });
/** `other` runs as another copy would: it changes the row just before our save reaches it. */
async function two(seed: StoredToken[]) {
  const rows = memoryBackend(); let other: (() => Promise<void>) | null = null;
  const plain = { ...rows }, watched = { ...rows, swap: async (k: string, e: string | null, v: string) => { if (other) { const o = other; other = null; await o(); } return rows.swap(k, e, v); } };
  await hydrateSocialHub(["tokens"], plain); upsertTokens(seed); await kvFlush();
  return { rows, ours: () => hydrateSocialHub(["tokens"], watched), saved: async () => { await hydrateSocialHub(["tokens"], plain); return loadTokens(); }, before: (raw: string) => { other = () => rows.write("tokens", raw); },
    /** What the row would hold if another copy had done `work` over the seed. */
    asOther: async (work: () => void) => { const start = await rows.read("tokens"); await hydrateSocialHub(["tokens"], plain); work(); await kvFlush(); const raw = (await rows.read("tokens"))!; await rows.write("tokens", start!); return raw; } };
}
test("one copy connects a page while another renews, removes or connects: nothing is lost", async () => {
  const w = await two([token("a", { expiresAt: "2026-02" }), token("b"), token("c")]);
  w.before(await w.asOther(() => { upsertTokens([token("a", { accessToken: "renewed", expiresAt: "2026-03" }), token("theirs")]); removeToken("x", "b"); }));
  await w.ours(); upsertTokens([token("ours")]); removeToken("x", "c"); await kvFlush();
  assert.deepEqual((await w.saved()).map((t) => [t.accountId, t.accessToken]).sort(), [["a", "renewed"], ["ours", "t-ours"], ["theirs", "t-theirs"]]);
});
test("the same account in both: a new connection beats a renewal and a removal; a removal beats a renewal", async () => {
  for (const [theirs, ours, left] of [
    [() => upsertTokens([token("a", { accessToken: "new", connectedAt: "2026-05" })]), () => upsertTokens([token("a", { accessToken: "renewed", expiresAt: "2030" })]), "new"],
    [() => upsertTokens([token("a", { accessToken: "renewed", expiresAt: "2030" })]), () => removeToken("x", "a"), undefined],
    [() => upsertTokens([token("a", { accessToken: "new", connectedAt: "2026-05" })]), () => removeToken("x", "a"), "new"],
    [() => upsertTokens([token("a", { accessToken: "short", expiresAt: "2027" })]), () => upsertTokens([token("a", { accessToken: "long", expiresAt: "2028" })]), "long"],
  ] as const) { const w = await two([token("a")]); w.before(await w.asOther(theirs)); await w.ours(); ours(); await kvFlush(); assert.equal((await w.saved())[0]?.accessToken, left); }
});
test("a renewal token that works once: the copy that comes second uses what the first one saved", async () => {
  const old = token("a", { refreshToken: "once", expiresAt: "2026-01-01T00:00:00Z" }), fresh = token("a", { accessToken: "fresh", refreshToken: "next", expiresAt: "2099-01-01T00:00:00Z" });
  let asked = 0; const w = await two([old]), raw = await w.asOther(() => upsertTokens([fresh])); await w.ours();
  const during = (async () => { asked++; await w.rows.write("tokens", raw); return Response.json({ error: "invalid_grant" }, { status: 400 }); }) as unknown as typeof fetch;
  assert.equal((await oauthCredentialStore({ get: async () => null }, during).get("x", "a"))!.accessToken, "fresh"); assert.equal(asked, 1);
  const v = await two([old]), later = await v.asOther(() => upsertTokens([fresh])); await v.ours(); await v.rows.write("tokens", later); // saved before we ask
  assert.equal((await oauthCredentialStore({ get: async () => null }, during).get("x", "a"))!.accessToken, "fresh"); assert.equal(asked, 1, "not asked again");
});
test("an account connected in another copy is found; unreadable accounts are never written over", async () => {
  const w = await two([token("a")]), raw = await w.asOther(() => upsertTokens([token("new")])); await w.ours(); await w.rows.write("tokens", raw);
  assert.equal((await oauthCredentialStore({ get: async () => null }).get("x", "new"))!.accessToken, "t-new");
  process.env.SOCIAL_HUB_TOKEN_KEY = "z".repeat(32); try { assert.deepEqual(loadTokens(), []); assert.throws(() => removeToken("x", "a")); assert.throws(() => upsertTokens([token("b")])); } finally { process.env.SOCIAL_HUB_TOKEN_KEY = "k".repeat(32); }
  assert.equal((await w.saved()).length, 2);
});
test("an account removed while its token is being renewed stays removed, here and from another copy", async () => {
  const old = token("a", { refreshToken: "r", expiresAt: "2026-01-01T00:00:00Z" }), answer = () => Response.json({ access_token: "new", refresh_token: "r2", expires_in: 86400 });
  const ask = (during: () => Promise<void>) => oauthCredentialStore({ get: async () => null }, (async () => { await during(); return answer(); }) as unknown as typeof fetch).get("x", "a");
  const here = await two([old, token("b")]); await here.ours(); assert.equal(await ask(async () => removeToken("x", "a")), null); await kvFlush(); assert.deepEqual((await here.saved()).map((t) => t.accountId), ["b"]);
  const there = await two([old, token("b")]), raw = await there.asOther(() => removeToken("x", "a")); await there.ours(); assert.equal(await ask(() => there.rows.write("tokens", raw)), null); assert.deepEqual((await there.saved()).map((t) => t.accountId), ["b"]);
  const late = await two([old, token("b")]), gone = await late.asOther(() => removeToken("x", "a")); late.before(gone); await late.ours(); assert.equal(await ask(async () => undefined), null, "removed between our look and our save"); assert.deepEqual((await late.saved()).map((t) => t.accountId), ["b"]);
  const again = await two([old]); await again.ours(); const other = token("a", { accessToken: "reconnected", connectedAt: "2026-06-01" }); assert.equal((await ask(async () => upsertTokens([other])))!.accessToken, "reconnected"); assert.equal((await again.saved())[0].accessToken, "reconnected");
  const plain = await two([old]); await plain.ours(); assert.equal((await ask(async () => undefined))!.accessToken, "new"); assert.equal((await plain.saved())[0].refreshToken, "r2");
});
test("an account removed in another copy is not used here; accounts that cannot be read: nothing goes out on that visit", async () => {
  const w = await two([token("a"), token("b")]), removed = await w.asOther(() => removeToken("x", "a")); let down = false; const sent: string[] = [];
  const rows = { ...w.rows, read: async (k: string) => { if (down && k === "tokens") throw new Error("db"); return w.rows.read(k); } };
  await hydrateSocialHub(["state", "tokens"], rows);
  const at = Date.parse("2026-06-01T10:00:00Z"), hub = new SocialHub({ store: persistentSocialHubStore(), credentials: oauthCredentialStore({ get: async () => null }), publishingEnabled: true, now: () => new Date(at),
    providers: { x: { network: "x", publish: async (_p, t) => { sent.push(t.accountId); if (t.accountId === "b") await w.rows.write("tokens", removed); return { externalId: "1" }; } } } });
  const make = (...ids: string[]) => hub.create({ brand: "b", caption: "c", mediaKind: "none", mediaUrls: [], createdBy: "robert", publishAt: new Date(at - 60_000).toISOString(), targets: ids.map((accountId) => ({ network: "x" as const, accountId })) });
  const post = make("a"); down = true; await assert.rejects(hub.runDue()); await assert.rejects(hub.publishNow(post.id)); assert.deepEqual(sent, []); assert.equal(hub.get(post.id)!.status, "scheduled"); assert.equal(hub.get(post.id)!.results[0].attempts, 0); down = false;
  await w.rows.write("tokens", removed); assert.ok(loadTokens().some((t) => t.accountId === "a"), "this copy still remembers it");
  await hub.runDue(); assert.deepEqual(sent, []); assert.match(hub.get(post.id)!.results[0].error!, /no conectada/);
  upsertTokens([token("a")]); await kvFlush(); const both = make("b", "a"); await hub.runDue(); assert.deepEqual(sent, ["b"], "removed while the first network was answering"); assert.equal(hub.get(both.id)!.status, "partially_published");
  process.env.SOCIAL_HUB_TOKEN_KEY = "z".repeat(32); try { const p = make("b"); await assert.rejects(hub.runDue(), /descifrar/); assert.equal(hub.get(p.id)!.status, "scheduled"); assert.deepEqual(sent, ["b"]); } finally { process.env.SOCIAL_HUB_TOKEN_KEY = "k".repeat(32); }
});
test("reading the accounts again is not skipped because something else is being saved", async () => {
  const w = await two([token("a")]), removed = await w.asOther(() => removeToken("x", "a")); let busy = true;
  await hydrateSocialHub(["tokens"], { ...w.rows, read: async (k) => { const v = await w.rows.read(k); if (busy) { busy = false; kvSet("other", "1"); } return v; } });
  busy = true; await w.rows.write("tokens", removed); await kvRefresh("tokens"); assert.deepEqual(loadTokens(), []);
});
