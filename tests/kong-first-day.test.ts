// What went wrong in the rehearsal of the first day, each with the test that failed before. Everything here is invented.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { emptyKongTechState } from "../shared/kong-tech-team";
import { kongLastNight } from "../server/kong-last-night";

const quiet = async <T,>(answer: () => Promise<Response>, use: () => Promise<T>) => {
  const real = globalThis.fetch, error = console.error; globalThis.fetch = answer as typeof fetch; console.error = () => undefined;
  try { return await use(); } finally { globalThis.fetch = real; console.error = error; }
};
test("a message that Telegram itself refused certainly did not leave; only a lost or odd answer is unknown", async () => {
  const { sendTelegramMessage, sendTelegramMessageOutcome } = await import("../server/telegram"), say = () => sendTelegramMessageOutcome("bot", "1", "x");
  const no = (status: number, ok: unknown = false) => async () => Response.json({ ok, error_code: status }, { status });
  for (const status of [400, 401, 403, 404, 429]) assert.equal(await quiet(no(status), say), "refused", String(status));
  for (const answer of [no(408), no(500), no(502), no(200), no(401, null), async () => new Response("<html>", { status: 403 }), async () => { throw Error("reset"); }]) assert.equal(await quiet(answer, say), "unknown");
  assert.equal(await quiet(no(200, true), say), "sent"); assert.equal(await quiet(no(200, true), () => sendTelegramMessage("bot", "1", "x")), true); assert.equal(await quiet(no(401), () => sendTelegramMessage("bot", "1", "x")), false);
});
test("the owner's channel: refused = try again later; unknown = never again", async () => {
  const { storage } = await import("../server/storage"), { ownerDelivery } = await import("../server/kong-repair-release"), before = process.env.TELEGRAM_BOT_TOKEN, config = storage.getTelegramConfig;
  process.env.TELEGRAM_BOT_TOKEN = "invented"; storage.getTelegramConfig = (async () => ({ enabled: true, chatId: "1" })) as unknown as typeof config;
  try {
    const go = (answer: () => Promise<Response>) => quiet(answer, () => ownerDelivery("o", "hola", "t"));
    assert.equal(await go(async () => Response.json({ ok: false, error_code: 401 }, { status: 401 })), false); assert.equal(await go(async () => Response.json({ ok: true })), true);
    await assert.rejects(go(async () => { throw Error("reset"); }), /OWNER_DELIVERY_UNKNOWN/); await assert.rejects(go(async () => Response.json({ ok: false }, { status: 502 })), /OWNER_DELIVERY_UNKNOWN/);
  } finally { storage.getTelegramConfig = config; if (before === undefined) delete process.env.TELEGRAM_BOT_TOKEN; else process.env.TELEGRAM_BOT_TOKEN = before; }
});
test("switched on after ten at night: a report that was tried and not confirmed is still told in the morning", () => {
  const since = "2027-01-01T03:10:00.000Z", morning = Date.parse("2027-01-01T14:30:00Z"), none = emptyKongTechState();
  assert.equal(kongLastNight(none, since, morning, true), null, "nobody was in charge at ten");
  const tried = { ...none, messages: [{ key: "diario:2026-12-31", group: "diario", kind: "diario" as const, state: "unknown" as const, claim: "c", at: since }] };
  assert.equal(kongLastNight(tried, since, morning, true)?.state, "unsure");
});
test("GitHub's job, which measures without messages, wakes the office with the call that the office accepts", async () => {
  const { wakeKongOffice } = await import("../server/kong-round-wake"), { kongRoundCaller, KONG_WAKE_HEADER } = await import("../server/kong-round-routes");
  const now = Date.parse("2027-01-01T06:30:00Z"), env = { GITHUB_ACTIONS: "true", KONG_TECH_TEAM_ENABLED: "true", KONG_OFFICE_READ_TOKEN: "r".repeat(40), KONG_ROUND_OFFICE_URL: "https://office.example" }, asked: Array<[string, RequestInit]> = [];
  const answer = (status: number) => (async (url: string, init: RequestInit) => { asked.push([url, init]); return new Response("{}", { status }); }) as unknown as typeof fetch;
  assert.equal(await wakeKongOffice(env, answer(202), () => now), "awake"); const [url, init] = asked[0]; assert.equal(url, "https://office.example/api/integrations/kong/round");
  const signature = (init.headers as Record<string, string>)[KONG_WAKE_HEADER]; assert.equal(kongRoundCaller({ KONG_OFFICE_READ_TOKEN: env.KONG_OFFICE_READ_TOKEN }, { authorization: undefined, signature, raw: Buffer.from(String(init.body)), body: {} }, now), "clock");
  assert.doesNotMatch(JSON.stringify(init), /rrrr/, "the token never travels"); assert.equal(await wakeKongOffice(env, answer(503), () => now), "http_503"); assert.equal(await wakeKongOffice(env, (async () => { throw Error("private"); }) as unknown as typeof fetch, () => now), "no_answer");
  const before = asked.length; for (const off of [{ GITHUB_ACTIONS: "" }, { KONG_TECH_TEAM_ENABLED: "false" }, { KONG_TECH_TEAM_MESSAGES_ENABLED: "true" }, { KONG_OFFICE_READ_TOKEN: "short" }, { KONG_ROUND_OFFICE_URL: "off" }, { KONG_ROUND_OFFICE_URL: "http://office.example" }, { KONG_ROUND_OFFICE_URL: "" }]) assert.equal(await wakeKongOffice({ ...env, ...off }, answer(200), () => now), "off");
  assert.equal(asked.length, before);
  assert.match(readFileSync(new URL("../script/kong-tech-team.ts", import.meta.url), "utf8"), /finally \{[^\n]*wakeKongOffice\(process\.env\)/);
});
function memory() { const rows = new Map<string, string>(); return { rows, read: async (key: string) => rows.get(key) ?? null, transact: async (key: string, change: (raw: string | null) => Promise<string>) => { const next = await change(rows.get(key) ?? null); rows.set(key, next); return next; } }; }
test("rounds that are stopped here are told once on the phone, not at the first stumble, and again only after they were solved", async () => {
  const { kongStopMissing, kongStopResult, tellKongStopped } = await import("../server/kong-round-stopped"), MIN = 60_000, store = memory(), sent: string[] = [], env = { KONG_TECH_TEAM_MESSAGES_ENABLED: "true" }; let now = 1e12, takes = true;
  const go = (stops: Parameters<typeof tellKongStopped>[1], own: Record<string, string> = env) => tellKongStopped({ owner: "o", store, env: own, now, deliver: async text => { if (takes) sent.push(text); return takes; } }, stops);
  assert.equal(await go([]), false); assert.equal(store.rows.size, 0, "a healthy app writes nothing");
  const owner = [{ code: "OWNER_NOT_SHARED", text: "GitHub y Replit tienen dueños distintos." }]; assert.equal(await go(owner), false); now += 9 * MIN; assert.equal(await go(owner), false); now += MIN;
  takes = false; assert.equal(await go(owner), false); takes = true; assert.equal(await go(owner), true, "refused by the channel = tried again"); now += 600 * MIN; assert.equal(await go(owner), false); assert.equal(sent.length, 1); assert.match(sent[0], /está parado en Replit\nGitHub y Replit tienen dueños distintos\.\nMientras tanto no te llegan/);
  const missing = kongStopMissing(["KONG_RELEASE_BRANCH"]); assert.equal(await go(missing), false); now += 15 * MIN; assert.equal(await go(missing), true); assert.match(sent[1], /Falta en los ajustes de Replit: KONG_RELEASE_BRANCH\./);
  assert.equal(await go([]), false); assert.equal(await go(missing), false); now += 15 * MIN; assert.equal(await go(missing), false, "the same cause, never twice in a day"); now += 24 * 60 * MIN; assert.equal(await go(missing, {}), false, "no messages from here"); assert.equal(await go(missing), true); assert.equal(sent.length, 3);
  assert.match((await import("../server/kong-round-stopped")).kongStoppedText([{ code: "MESSAGES_ON_IN_BOTH", text: "x" }]), /los manda GitHub/);
  assert.deepEqual([kongStopMissing([]), kongStopResult("ran"), kongStopResult("github_not_connected").length], [[], [], 1]);
});
test("a cause that comes and goes, or several servers at once, never fill the phone; a refused one only takes back its own mark", async () => {
  const { tellKongStopped } = await import("../server/kong-round-stopped"), MIN = 60_000, env = { KONG_TECH_TEAM_MESSAGES_ENABLED: "true" }, x = [{ code: "X", text: "x" }], y = [{ code: "Y", text: "y" }], sent: string[] = []; let store = memory(), now = 1e12;
  const go = (stops: typeof x, deliver = async (text: string) => { sent.push(text); return true; }) => tellKongStopped({ owner: "o", store, env, now, deliver }, stops);
  for (let hour = 0; hour < 48; hour++) for (let visit = 0; visit < 4; visit++) { await go([x, y, []][hour % 3]); now += 15 * MIN; }
  assert.equal(sent.length, 4, "two causes, two days");
  // PostgreSQL does one change at a time for each row.
  const plain = memory(); let tail: Promise<unknown> = Promise.resolve(); store = { ...plain, transact: (key, change) => { const job = tail.then(() => plain.transact(key, change)); tail = job.catch(() => undefined); return job; } }; sent.length = 0;
  await go(x); now += 11 * MIN; await Promise.all([go(x), go(x), go(x)]); assert.equal(sent.length, 1);
  // While X is being refused, another server tells Y.
  now += 48 * 60 * MIN; await go([]); await go(x); now += 11 * MIN; sent.length = 0;
  assert.equal(await go(x, async () => { await go(y); now += 11 * MIN; await go(y); return false; }), false); await go(y); assert.equal(sent.length, 1, "Y is not repeated");
  await go(x); now += 11 * MIN; assert.equal(await go(x), true, "X is still told later");
});
test("the panel says why it is stopped, also before its first round, and that messages cannot leave", async () => {
  const { registerKongTechTeamRoutes, KONG_NO_CHANNEL } = await import("../server/kong-tech-team-routes"), names = ["REPLIT_DEPLOYMENT", "KONG_TECH_TEAM_WEB_ENABLED", "KONG_TECH_TEAM_ENABLED", "KONG_TECH_TEAM_MESSAGES_ENABLED"], before = names.map(name => process.env[name]);
  const ask = async (state: object, stopped: () => Promise<string[]>) => { let handler: any, out: any; registerKongTechTeamRoutes({ get: (_: string, run: any) => { handler = run; } } as any, { read: async () => JSON.stringify(state), owner: () => true, enabled: () => true, watchEnabled: () => false, signalsEnabled: () => false, areasEnabled: () => false, differs: async () => [], stopped }); await handler({}, { set() {}, status() { return this; }, json: (body: any) => { out = body; } }); return out; };
  const message = { key: "diario:x", group: "diario", kind: "diario", state: "unavailable", claim: "c", at: "2027-01-01T03:10:00.000Z" }, none = emptyKongTechState();
  try { names.forEach(name => { process.env[name] = name === "REPLIT_DEPLOYMENT" ? "1" : "true"; });
    assert.deepEqual((await ask(none, async () => ["Falta x."])).stopped, ["Falta x."]); assert.equal("stopped" in await ask(none, async () => []), false);
    assert.deepEqual((await ask({ ...none, messages: [message] }, async () => { throw Error("private"); })).stopped, [KONG_NO_CHANNEL]); assert.equal("stopped" in await ask({ ...none, messages: [{ ...message, state: "sent" }] }, async () => []), false);
  } finally { names.forEach((name, index) => { if (before[index] === undefined) delete process.env[name]; else process.env[name] = before[index]; }); }
  assert.match(readFileSync(new URL("../client/src/pages/kong-crew.tsx", import.meta.url), "utf8"), /data\.stopped\.map/);
});
test("sign-in, payments, promo codes and points are never handed over, and do not take the three places of the rest", async () => {
  const { createKongRepairBridge, repairKey, KONG_REPAIR_REPOSITORY } = await import("../server/kong-repair-bridge"), { kongPersonOnly } = await import("../server/kong-repair-runtime"), { randomUUID } = await import("node:crypto");
  const store = memory(), cloud = { KONG_CLOUD_WORKER_ENABLED: "true" }, orders: string[] = []; let rule = true, day = Date.parse("2027-01-01T05:00:00Z");
  const make = () => createKongRepairBridge({ owner: "o", store, now: () => day, createHandoff: async entry => { orders.push(entry.payload.evidence!.locations[0].filePath); return { repository: KONG_REPAIR_REPOSITORY, issueUrl: `https://github.com/${KONG_REPAIR_REPOSITORY}/issues/${orders.length}` }; }, readProof: async () => { throw Error("unused"); }, readPaidState: async () => "unavailable", ...(rule ? { personOnly: (entry: any) => kongPersonOnly(entry, cloud) } : {}) });
  const add = async (filePath: string) => { const payload = { company: "kong" as const, repository: KONG_REPAIR_REPOSITORY, sourceTaskId: randomUUID(), errorId: randomUUID(), fingerprint: "a".repeat(64), generation: 1, summary: "Invented", regressionScenario: "unsupported" as const, reportedAt: new Date(day).toISOString(), evidence: { route: "/quux", httpMethod: "GET" as const, httpStatus: 500, errorClass: "TypeError", message: "x is not a function", locations: [{ filePath, lineNumber: 3 }] } } as any;
    const key = repairKey(payload); await make().receive({ schemaVersion: "1", eventType: "software_repair_request", eventId: randomUUID(), correlationId: randomUUID(), taskId: payload.sourceTaskId, issuedAt: new Date(day).toISOString(), expiresAt: new Date(day + 300_000).toISOString(), nonce: randomUUID(), idempotencyKey: key, payload }); return (await make().dispatch(key)).status; };
  const claim = async () => { const entry = await make().worker({ schemaVersion: "1", eventType: "software_repair_worker_claim", eventId: randomUUID(), correlationId: randomUUID(), taskId: randomUUID(), nonce: randomUUID(), idempotencyKey: randomUUID(), issuedAt: new Date(day).toISOString(), expiresAt: new Date(day + 300_000).toISOString(), payload: { workerId: "invented" } } as any); return entry?.payload.evidence?.locations[0].filePath ?? null; };
  // Handed over before this rule existed: three that nobody will ever take.
  rule = false; for (const file of ["server/quuxLogin.ts", "server/quuxPayment.ts", "server/quuxPromoCode.ts"]) assert.equal(await add(file), "handoff_created");
  day += 86_400_000; assert.equal(await add("server/quuxMap.ts"), "blocked_handoff_capacity", "one of them stops everything for good"); orders.length = 0;
  rule = true; for (const file of ["server/quuxPoints.ts", "client/quux/SignIn.tsx", "server/quuxCheckout.ts", "shared/promo-codes.ts", "server/routes.ts"]) assert.equal(await add(file), "queued", file); assert.deepEqual(orders, []); assert.equal(await claim(), null, "what was handed over before is not taken either");
  assert.equal(await add("server/quuxMapTwo.ts"), "handoff_created"); assert.deepEqual(orders, ["server/quuxMapTwo.ts"]); const view = await make().view(); assert.equal(view.entries.length, 10); assert.equal((view as { personOnly?: string[] }).personOnly?.length, 8); assert.equal(await claim(), "server/quuxMapTwo.ts", "an ordinary one is taken");
  const { kongTechRepairText } = await import("../shared/kong-tech-team"); assert.match(kongTechRepairText("person_only"), /la tiene que hacer una persona/);
  assert.equal(kongPersonOnly({ payload: { evidence: { locations: [{ filePath: "server/routes.ts", lineNumber: 1 }] } } } as any, {}), false); assert.equal(kongPersonOnly({ payload: {} } as any, cloud), false);
});
