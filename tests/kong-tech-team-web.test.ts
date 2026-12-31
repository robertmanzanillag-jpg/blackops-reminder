import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { KONG_TECH_TARGETS, parseKongTechState } from "../shared/kong-tech-team";
import { kongTechNamespace, runKongTechTeam, type KongTechDeps } from "../server/kong-tech-team";
import { createKongRepairBridge, KONG_REPAIR_REPOSITORY, repairKey, type KongRepairPayload } from "../server/kong-repair-bridge";
import { kongTechWebEnabled, startConfiguredKongTechTeam, stopConfiguredKongTechTeam } from "../server/kong-tech-team-web";
import { KONG_ROUND_LIMIT_MS, runKongRound } from "../server/kong-round";

const HALF = 30 * 60_000, SHA = "a".repeat(40), NIGHT = Date.parse("2026-12-31T03:01:00Z"); // 22:01 in Miami
/** One writer at a time per row, like the advisory lock of the real store, with a pause so that rounds really overlap. */
function sharedStore() {
  const rows = new Map<string, string>(), turns = new Map<string, Promise<unknown>>();
  return { rows, read: async (key: string) => { await new Promise(setImmediate); return rows.get(key) ?? null; },
    transact: (key: string, change: (raw: string | null) => Promise<string>) => {
      const next = (turns.get(key) ?? Promise.resolve()).then(async () => { await new Promise(setImmediate); const raw = await change(rows.get(key) ?? null); rows.set(key, raw); return raw; });
      turns.set(key, next.catch(() => undefined)); return next;
    } };
}
/** Both take the shared turn of server/kong-round.ts; what each one answers is told as the round itself says it. */
async function shared(deps: KongTechDeps): Promise<{ state: string; messagesSent?: number }> {
  const { kongTech, ...rest } = await runKongRound({ owner: deps.owner, store: deps.store, env: deps.env, now: deps.now, team: async store => ({ ...deps, store }) }); return { state: kongTech, ...rest };
}
/** Replit and the GitHub job: separate processes (own bridge, own claims) over the same rows, both with everything on. */
function runners(failing: string[] = []) {
  const store = sharedStore(), clock = { now: NIGHT }, sent: string[] = [];
  const make = (name: string, over: Partial<KongTechDeps> = {}): KongTechDeps => {
    const bridge = createKongRepairBridge({ owner: "o", store, now: () => clock.now, createHandoff: async () => { throw Error("must not create issues"); }, readProof: async () => { throw Error("unused"); }, readPaidState: async () => "unavailable" });
    return { owner: "o", store, now: () => clock.now, bridge: async () => bridge, env: { KONG_TECH_TEAM_ENABLED: "true", KONG_TECH_WATCH_V2: "true", KONG_TECH_TEAM_REPAIRS_ENABLED: "true", KONG_TECH_TEAM_MESSAGES_ENABLED: "true" },
      watch: async () => ({ at: clock.now, skipped: [], sha: SHA, checks: KONG_TECH_TARGETS.map(target => { const ok = !failing.includes(target.id); return { target: target.id, ok, ms: target.baseMs, bytes: target.baseBytes || 1000, code: ok ? null : "HTTP_500" }; }) }),
      deliver: async text => { sent.push(`${name}: ${text}`); return true; }, ...over };
  };
  return { store, clock, sent, make, state: () => parseKongTechState(store.rows.get(kongTechNamespace("o")) ?? null) };
}

test("Replit and the GitHub job starting at the same instant: one round and one nightly report", async () => {
  const f = runners(), results = await Promise.all([shared((f.make("web"))), shared(f.make("job"))]);
  assert.deepEqual(results.map(row => row.state).sort(), ["busy", "ran"]); assert.equal(f.sent.length, 1);
  for (let index = 0; index < 4; index++) { f.clock.now += HALF; await Promise.all([shared(f.make("job")), shared((f.make("web")))]); }
  assert.equal(f.sent.length, 1);
});

test("two rounds that really overlap (one from a version without the shared turn) still send each report, alert and incident once", async () => {
  const f = runners(["events", "venues", "promo-tables"]);
  f.clock.now -= HALF; await shared(f.make("job")); f.clock.now += HALF; // first failure: noise, before 22:00
  assert.equal(f.sent.length, 0);
  let release!: () => void, reached!: () => void; const wait = new Promise<void>(resolve => { release = resolve; }), inside = new Promise<void>(resolve => { reached = resolve; });
  // The job stops after its watch, past the half-hour claim, while the web does a whole round of its own.
  const slow = runKongTechTeam(f.make("job", { readAcademy: async () => { reached(); await wait; return null; } })); await inside;
  f.clock.now += HALF; const web = shared((f.make("web"))); release();
  assert.deepEqual((await Promise.all([slow, web])).map(row => row.state), ["ran", "ran"]);
  assert.equal(f.sent.filter(text => /URGENTE/.test(text)).length, new Set(f.sent.filter(text => /URGENTE/.test(text)).map(text => text.slice(text.indexOf(":")))).size);
  const messages = f.state().messages; assert.ok(messages.some(row => row.kind === "urgente")); assert.equal(messages.filter(row => row.kind === "diario").length, 1);
  assert.equal(f.sent.length, messages.length); assert.equal(new Set(messages.map(row => row.key)).size, messages.length);
  const entries = (await (await f.make("web").bridge!())!.view()).entries; assert.ok(entries.length > 0); assert.equal(new Set(entries.map(row => row.payload.sourceTaskId)).size, entries.length);
});

test("the same repair handed off by both runners at once opens one issue", async () => {
  const store = sharedStore(); let issues = 0;
  const make = () => createKongRepairBridge({ owner: "o", store, now: () => NIGHT, readProof: async () => { throw Error("unused"); }, readPaidState: async () => "unavailable",
    createHandoff: async () => { issues++; await new Promise(setImmediate); return { repository: KONG_REPAIR_REPOSITORY, issueUrl: `https://github.com/${KONG_REPAIR_REPOSITORY}/issues/${issues}` }; } });
  const payload: KongRepairPayload = { company: "kong", repository: KONG_REPAIR_REPOSITORY, sourceTaskId: "t1", errorId: "e1", fingerprint: "b".repeat(64), generation: 1, summary: "Fallo", reportedAt: new Date(NIGHT).toISOString(),
    evidence: { errorClass: "TypeError", message: "x is undefined", locations: [{ filePath: "client/screens/Home.tsx", lineNumber: 3 }] } };
  const key = repairKey(payload), web = make(), job = make();
  const receive = (bridge: ReturnType<typeof make>) => bridge.receive({ schemaVersion: "1", eventType: "software_repair_request", eventId: randomUUID(), correlationId: "t1:1", taskId: "t1", issuedAt: new Date(NIGHT).toISOString(), expiresAt: new Date(NIGHT + 300_000).toISOString(), nonce: randomUUID(), idempotencyKey: key, payload });
  await Promise.all([receive(web), receive(job)]); await Promise.all([web.dispatch(key), job.dispatch(key), web.dispatch(key)]);
  const { entries } = await web.view(); assert.equal(entries.length, 1); assert.equal(entries[0].status, "handoff_created"); assert.equal(issues, 1);
});

test("a machine paused in the middle neither invents a failure nor loses the report", async () => {
  const f = runners(), paused = f.make("web"), watch = paused.watch;
  await assert.rejects(shared({ ...paused, watch: async () => { const pass = await watch(); f.clock.now += KONG_ROUND_LIMIT_MS + 1; return pass; } }), { code: "KONG_ROUND_TIMEOUT" });
  assert.equal(f.state().lastPassAt, null); assert.equal(f.sent.length, 0);
  // Its half hour is given back: the next one, a quarter of an hour later, does the round and sends the report.
  f.clock.now += HALF / 2; assert.equal((await shared(f.make("job"))).state, "ran"); assert.equal(f.sent.length, 1); assert.match(f.sent[0], /^job: /);
});

test("only the published app with its switch starts rounds", async () => {
  const on = { REPLIT_DEPLOYMENT: "1", KONG_TECH_TEAM_ENABLED: "true", KONG_TECH_TEAM_WEB_ENABLED: "true" }; let runs = 0;
  for (const key of Object.keys(on)) { assert.equal(kongTechWebEnabled({ ...on, [key]: undefined }), false); assert.equal(startConfiguredKongTechTeam({ ...on, [key]: undefined }, async () => { runs++; }), false); }
  assert.equal(startConfiguredKongTechTeam(on, async () => { runs++; }), true); assert.equal(startConfiguredKongTechTeam(on, async () => { runs++; }), false);
  await new Promise(setImmediate); assert.equal(runs, 1); stopConfiguredKongTechTeam();
});

/** 21:00 to 09:00 in Miami, both every 15 minutes, with the job always first: it takes every turn. */
async function wholeNight(jobMessages: boolean, failing: string[] = []) {
  const f = runners(failing), counts = { job: 0, web: 0 }; f.clock.now = NIGHT - 61 * 60_000;
  const quiet = { env: { ...f.make("job").env, KONG_TECH_TEAM_MESSAGES_ENABLED: String(jobMessages) } }, times: number[] = [];
  for (let index = 0; index < 48; index++) {
    if ((await shared(f.make("job", quiet))).state === "ran") counts.job++;
    f.clock.now += 60_000; const before = f.sent.length;
    if ((await shared((f.make("web")))).state === "ran") counts.web++;
    if (f.sent.length > before) times.push(f.clock.now);
    f.clock.now += 14 * 60_000;
  }
  return { ...f, counts, times };
}
test("the job measures all night with its messages off: the web still sends the 22:00 report, once", async () => {
  const f = await wholeNight(false);
  assert.deepEqual(f.counts, { job: 24, web: 0 }); assert.equal(f.sent.length, 1); assert.match(f.sent[0], /^web: /);
  assert.equal(new Date(f.times[0]).toISOString(), "2026-12-31T03:01:00.000Z");
  assert.deepEqual(f.state().messages.map(row => [row.key, row.state]), [["diario:2026-12-30", "sent"]]);
});
test("urgent notices found by a runner with its messages off are sent by the other one, once", async () => {
  const f = await wholeNight(false, ["events", "venues", "promo-tables"]), messages = f.state().messages;
  assert.equal(f.counts.web, 0); assert.ok(messages.some(row => row.kind === "urgente")); assert.equal(messages.filter(row => row.kind === "diario").length, 1);
  assert.equal(f.sent.length, messages.length); assert.ok(f.sent.every(text => text.startsWith("web: ")));
});
test("with both senders on, a whole night gives exactly one report", async () => {
  assert.equal((await wholeNight(true)).sent.length, 1);
  // Also when both deliver the same stored report at the same instant.
  const f = runners(), off = { env: { ...f.make("job").env, KONG_TECH_TEAM_MESSAGES_ENABLED: "false" } }; await shared(f.make("job", off)); f.clock.now += 60_000;
  const both = await Promise.all([shared(f.make("job")), shared((f.make("web")))]);
  assert.deepEqual(both.map(row => row.state).sort(), ["busy", "not_due"]); assert.equal(f.sent.length, 1);
});
test("a report written before 22:00 waits for the round that finishes it", async () => {
  const f = runners(), off = { env: { ...f.make("job").env, KONG_TECH_TEAM_MESSAGES_ENABLED: "false" } }; f.clock.now = NIGHT - 5 * 60_000; await shared(f.make("job", off));
  f.clock.now = NIGHT; await shared(f.make("web")); assert.equal(f.sent.length, 0);
  f.clock.now += HALF; await shared(f.make("job", off)); await shared(f.make("web")); assert.equal(f.sent.length, 1);
});
