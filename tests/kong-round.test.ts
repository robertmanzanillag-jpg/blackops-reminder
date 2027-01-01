import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { emptyKongTechState, KONG_TECH_TARGETS, parseKongTechState } from "../shared/kong-tech-team";
import { kongTechNamespace, type KongTechDeps } from "../server/kong-tech-team";
import { kongGithubToken, KONG_ROUND_LIMIT_MS, KONG_ROUND_TURN_MS, kongRoundBy, kongRoundNamespace, readKongRound, runKongRound, type KongRoundDeps, type KongRoundResult } from "../server/kong-round";
import { KONG_ROUND_BUSY_LOOKS, KONG_ROUND_BUSY_MS, KONG_ROUND_HOLD_MS, KONG_ROUND_PATH, KONG_ROUND_SELF_CALLS, kongRoundCaller, kongRoundMissing, kongWakeKey, registerKongRoundRoutes } from "../server/kong-round-routes";
import { stopConfiguredKongTechTeam } from "../server/kong-tech-team-web";
import { isPublicApiRequest, requireAppUser } from "../server/user-context";

const ROWS = { version: 1, holder: "x", until: 0, open: false, last: null, claims: [], begun: [], retried: [], settings: {}, messagesSince: null, missedTold: null, differsTold: null };
const T0 = Date.parse("2026-12-30T15:00:00Z"), MIN = 60_000, ROW = kongRoundNamespace("o"), TECH = kongTechNamespace("o");
/** Like PostgreSQL: one change at a time for each row, and none is lost. */
function memoryStore() {
  const rows = new Map<string, string>(), tails = new Map<string, Promise<unknown>>();
  return { rows, read: async (key: string) => rows.get(key) ?? null, transact: (key: string, change: (raw: string | null) => Promise<string>) => {
    const job = (tails.get(key) ?? Promise.resolve()).then(async () => { const next = await change(rows.get(key) ?? null); rows.set(key, next); return next; });
    tails.set(key, job.catch(() => undefined)); return job; } };
}
function fixture(over: { watch?: () => Promise<void>; deliver?: KongTechDeps["deliver"]; env?: Record<string, string>; store?: ReturnType<typeof memoryStore> } = {}) {
  const store = over.store ?? memoryStore(); let now = T0, passes = 0;
  const env = { KONG_TECH_TEAM_ENABLED: "true", ...over.env };
  const round = (extra: Partial<KongRoundDeps> = {}) => runKongRound({ owner: "o", store, env, now: () => now, team: async limited => ({ owner: "o", store: limited, env, now: () => now, deliver: over.deliver,
    watch: async () => { passes++; await over.watch?.(); return { at: now, skipped: [], sha: "a".repeat(40), checks: KONG_TECH_TARGETS.map(target => ({ target: target.id, ok: true, ms: target.baseMs, bytes: target.baseBytes || 1000, code: null })) }; } }), ...extra });
  return { store, round, passes: () => passes, advance: (ms: number) => { now += ms; }, set: (at: number) => { now = at; }, state: () => parseKongTechState(store.rows.get(TECH) ?? null), row: () => JSON.parse(store.rows.get(ROW)!) };
}
const gate = () => { let open = () => {}; const wait = new Promise<void>(resolve => { open = resolve; }); return { wait, open }; };
const soon = () => new Promise(resolve => setTimeout(resolve, 15));

test("two clocks at once do one round; the other is told that it is busy", async () => {
  const door = gate(), f = fixture({ watch: () => door.wait });
  const first = f.round(), second = await Promise.race([f.round(), soon().then(() => soon())]) as KongRoundResult;
  assert.equal(second.kongTech, "busy"); door.open();
  assert.equal((await first).kongTech, "ran"); assert.equal(f.passes(), 1);
  assert.equal((await f.round()).kongTech, "not_due", "the other clock, a moment later"); assert.equal(f.passes(), 1);
});

test("a machine that dies in the middle: its turn ends by itself and the round is given back at the next call", async () => {
  const door = gate(), f = fixture({ watch: () => door.wait });
  const dead = f.round({ limitMs: 2 ** 30 }).catch(() => undefined); await soon();
  assert.ok(f.state().lastCheckAt, "the dead round had used up its half hour");
  const alive = fixture({ store: f.store });
  alive.advance(KONG_ROUND_TURN_MS - 1); assert.equal((await alive.round()).kongTech, "busy");
  alive.advance(15 * MIN - KONG_ROUND_TURN_MS + 1); assert.equal((await alive.round()).kongTech, "ran", "not half an hour later");
  alive.advance(15 * MIN); assert.equal((await alive.round()).kongTech, "not_due", "only a lost round is given back");
  door.open(); await dead;
});

test("a round over its time writes nothing more, and does not send twice", async () => {
  const door = gate(), sent: string[] = [], f = fixture({ watch: () => door.wait, deliver: async text => { sent.push(text); return true; }, env: { KONG_TECH_TEAM_MESSAGES_ENABLED: "true" } });
  f.store.rows.set(TECH, JSON.stringify({ ...emptyKongTechState(), sha: "b".repeat(40) })); // a new version, so that there is something to tell
  f.set(Date.parse("2026-12-31T03:05:00Z")); // five past ten at night in Miami
  await assert.rejects(f.round({ limitMs: 20 }), { code: "KONG_ROUND_TIMEOUT" });
  const before = f.store.rows.get(TECH); door.open(); await soon();
  assert.equal(f.store.rows.get(TECH), before, "the late half of the round is refused"); assert.equal(sent.length, 0);
  f.advance(MIN); assert.equal((await f.round()).messagesSent, 1); f.advance(30 * MIN); await f.round();
  assert.equal(sent.length, 1, "one report a night");
});

test("a paused machine that wakes up after the limit is refused by the clock, not only by the timer", async () => {
  const door = gate(), f = fixture({ watch: () => door.wait }); const paused = f.round(); await soon();
  const before = f.store.rows.get(TECH); f.advance(KONG_ROUND_LIMIT_MS + 1); door.open();
  await assert.rejects(paused, { code: "KONG_ROUND_TIMEOUT" }); assert.equal(f.store.rows.get(TECH), before);
  assert.ok(KONG_ROUND_TURN_MS > KONG_ROUND_LIMIT_MS);
});

test("off touches nothing; an unreadable state stops the round and is not overwritten, also when the last one was lost", async () => {
  const off = fixture({ env: { KONG_TECH_TEAM_ENABLED: "false" } }); assert.deepEqual(await off.round(), { kongTech: "disabled" }); assert.equal(off.store.rows.size, 0);
  const f = fixture(); f.store.rows.set(TECH, '{"version":1}');
  f.store.rows.set(ROW, JSON.stringify({ ...ROWS, open: true }));
  await assert.rejects(f.round()); assert.equal(f.store.rows.get(TECH), '{"version":1}'); assert.equal(f.row().last.result, "STATE_INVALID"); assert.equal(f.row().open, false);
});

test("the reading of errors goes first and never stops the round; the row says who did it", async () => {
  const lines: unknown[] = [], f = fixture(); f.store.rows.set(TECH, JSON.stringify(emptyKongTechState()));
  assert.equal((await f.round({ pull: async () => { throw Error("private text"); }, log: line => lines.push(line) })).kongTech, "ran");
  assert.deepEqual(lines, [{ kongRead: "failed" }]); assert.deepEqual((await readKongRound(f.store, "o")).last, { at: new Date(T0).toISOString(), by: "other", result: "ran" });
  assert.deepEqual([kongRoundBy({ GITHUB_ACTIONS: "true" }), kongRoundBy({ REPLIT_DEPLOYMENT: "1" })], ["github", "web"]);
});

test("the GitHub job goes through the same turn, and off needs no database", () => {
  assert.match(readFileSync("script/kong-tech-team.ts", "utf8"), /runConfiguredKongRound\(process\.env/);
  const { DATABASE_URL: _database, ...env } = process.env, run = spawnSync(process.execPath, ["--import", "tsx", "script/kong-tech-team.ts"], { env: { ...env, KONG_TECH_TEAM_ENABLED: "false" }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr); assert.equal(run.stdout.trim(), '{"kongTech":"disabled"}');
});

test("a call that finds nothing to do does not sign the last round", async () => {
  const f = fixture(); await f.round(); f.advance(MIN); assert.equal((await f.round({ env: { KONG_TECH_TEAM_ENABLED: "true", GITHUB_ACTIONS: "true" } })).kongTech, "not_due");
  assert.deepEqual((await readKongRound(f.store, "o")).last, { at: new Date(T0).toISOString(), by: "other", result: "ran" });
});

test("a database that hangs at the first question does not hold the round for ever, and what wakes up late does nothing", async () => {
  const f = fixture(), door = gate(), real = f.store.transact; let hang = true;
  f.store.transact = async (key, change) => { if (hang) await door.wait; return real(key, change); };
  await assert.rejects(f.round({ limitMs: 20, endMs: 20 }), { code: "KONG_ROUND_TIMEOUT" }); hang = false; door.open(); await soon();
  assert.equal(f.store.rows.size, 0); assert.equal(f.passes(), 0); assert.equal((await f.round()).kongTech, "ran");
});

const NIGHT = Date.parse("2026-12-31T03:05:00Z"), telling = { KONG_TECH_TEAM_MESSAGES_ENABLED: "true" };
const newVersion = (f: ReturnType<typeof fixture>) => f.store.rows.set(TECH, JSON.stringify({ ...emptyKongTechState(), sha: "b".repeat(40) }));
/** The machine dies in the round's own row, at the write where `when` says so: the database undoes it and nobody hears an answer. */
function dieAt(f: ReturnType<typeof fixture>, when: (row: any) => boolean) {
  const real = f.store.transact; let dead = false;
  f.store.transact = async (key, change) => { if (dead) return new Promise<string>(() => undefined); try { return await real(key, async raw => { const next = await change(raw); if (key === ROW && when(JSON.parse(next))) { dead = true; throw Error("dead"); } return next; }); } catch (error) { if (dead) return new Promise<string>(() => undefined); throw error; } };
}
test("a report that dies after being claimed and before its sending began is sent once more, and only once", async () => {
  const sent: string[] = [], f = fixture({ env: telling, deliver: async text => { sent.push(text); return true; } }); f.set(NIGHT); newVersion(f);
  const dead = fixture({ store: { ...f.store }, env: telling, deliver: async () => { throw Error("must not send"); } }); dead.set(NIGHT);
  dieAt(dead, row => row.begun.length > 0); // the mark is never written
  await assert.rejects(dead.round({ limitMs: 60, endMs: 20 }), { code: "KONG_ROUND_TIMEOUT" });
  assert.equal(f.state().messages.at(-1)!.state, "sending"); f.advance(15 * MIN);
  assert.equal((await f.round()).messagesSent, 1); assert.equal(sent.length, 1); assert.equal(f.state().messages.at(-1)!.state, "sent");
  for (let index = 0; index < 4; index++) { f.advance(30 * MIN); await f.round(); } assert.equal(sent.length, 1);
  // The same message again: it already had its second chance.
  const row = f.row(), key = f.state().messages.at(-1)!.key; row.claims = [{ claim: "again", tag: row.retried[0] }]; row.begun = []; f.store.rows.set(ROW, JSON.stringify(row));
  const state = f.state(); state.messages = [{ ...state.messages.at(-1)!, key, claim: "again", state: "sending" }]; f.store.rows.set(TECH, JSON.stringify(state)); f.advance(30 * MIN); await f.round(); assert.equal(sent.length, 1);
});
test("a report whose sending began, or that another version claimed, is never repeated", async () => {
  const sent: string[] = [], f = fixture({ env: telling, deliver: async text => { sent.push(text); return new Promise<boolean>(() => undefined); } }); f.set(NIGHT); newVersion(f);
  await assert.rejects(f.round({ limitMs: 60, endMs: 20 }), { code: "KONG_ROUND_TIMEOUT" }); assert.equal(sent.length, 1); f.advance(15 * MIN);
  assert.equal((await f.round()).messagesSent, 0); assert.equal(sent.length, 1);
  const old = fixture({ env: telling, deliver: async text => { sent.push(text); return true; } }); old.set(NIGHT); newVersion(old);
  const state = old.state(); state.messages = [{ key: "diario:2026-12-30", group: "diario", kind: "diario", state: "sending", claim: "unknown", at: new Date(NIGHT - MIN).toISOString() }]; old.store.rows.set(TECH, JSON.stringify(state)); old.store.rows.set(ROW, JSON.stringify({ ...ROWS, until: NIGHT - 1, open: true }));
  assert.equal((await old.round()).messagesSent, 0); assert.equal(sent.length, 1);
});

test("two clocks that watch different things: the server waits, says what differs, and stops waiting when GitHub is gone", async () => {
  const f = fixture(), web = { KONG_TECH_TEAM_ENABLED: "true", REPL_ID: "x" }, github = { KONG_TECH_TEAM_ENABLED: "true", GITHUB_ACTIONS: "true", KONG_WATCH_AREAS: "true", KONG_WATCH_PRIVATE_DOORS: "/private-example", KONG_TECH_TEAM_MESSAGES_ENABLED: "true" };
  assert.equal((await f.round({ env: github })).kongTech, "ran"); f.advance(45 * MIN);
  assert.deepEqual(await f.round({ env: web }), { kongTech: "settings_differ", differs: ["KONG_WATCH_AREAS", "KONG_WATCH_PRIVATE_DOORS"], messagesSent: 0 }); assert.equal(f.passes(), 1); assert.doesNotMatch(f.store.rows.get(ROW)!, /private-example/);
  assert.equal((await f.round({ env: { ...github, GITHUB_ACTIONS: "", REPL_ID: "x", KONG_TECH_TEAM_MESSAGES_ENABLED: "false" } })).kongTech, "ran", "messages may be on in one place only");
  f.advance(2 * 60 * MIN); assert.equal((await f.round({ env: web })).kongTech, "ran");
});

test("KONG's code is read without a new secret where there is a connection; GitHub's job never uses it", async () => {
  assert.equal(await kongGithubToken({ KONG_FACTORY_GITHUB_TOKEN: " own " }, async () => "other"), "own"); assert.equal(await kongGithubToken({}, async () => "connection"), "connection");
  assert.equal(await kongGithubToken({ GITHUB_ACTIONS: "true" }, async () => "connection"), null); assert.equal(await kongGithubToken({}, async () => { throw Error("private"); }), null);
  assert.deepEqual(kongRoundMissing({ ...ready, KONG_FACTORY_GITHUB_TOKEN: "", REPL_IDENTITY: "x", REPLIT_CONNECTORS_HOSTNAME: "y" }), []);
});

// ---- The door ----
const TOKEN = "t".repeat(40);
const ready = { REPLIT_DEPLOYMENT: "1", KONG_TECH_TEAM_WEB_ENABLED: "true", KONG_ROUND_CLOCK_TOKEN: TOKEN, PUBLIC_BASE_URL: "https://office.example", KONG_TECH_TEAM_ENABLED: "true", DEFAULT_USER_ID: "o", DATABASE_URL: "x", KONG_OFFICE_READ_TOKEN: "r".repeat(40), KONG_FACTORY_GITHUB_TOKEN: "x", KONG_REPAIR_BRIDGE_ENABLED: "true", KONG_RELEASE_BRANCH: "live",
  KONG_TECH_WATCH_V2: "true", KONG_TECH_TEAM_MESSAGES_ENABLED: "false", KONG_TECH_TEAM_REPAIRS_ENABLED: "false", KONG_API_CHECKS_ENABLED: "false" };
async function door(options: Parameters<typeof registerKongRoundRoutes>[1], use: (call: (init?: { token?: string; body?: string; query?: string }) => Promise<{ status: number; body: any }>, base: string) => Promise<void>) {
  const app = express(); app.use(express.json({ verify: (req, _res, raw) => { (req as any).rawBody = raw; } })); app.use(requireAppUser); registerKongRoundRoutes(app, { overlapMs: 1, ...options });
  const server = app.listen(0, "127.0.0.1"); await new Promise(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try { await use(async ({ token = TOKEN, body = "{}", query = "" } = {}) => { const response = await fetch(base + KONG_ROUND_PATH + query, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body }); return { status: response.status, body: await response.json() }; }, base); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

test("off, no token, a wrong one or a half-configured server never start a round", async () => {
  let runs = 0; const run = async () => { runs++; return { kongTech: "ran" }; };
  await door({ env: {}, run }, async call => assert.deepEqual(await call(), { status: 503, body: { code: "KONG_ROUND_DISABLED" } }));
  await door({ env: ready, run }, async call => { for (const token of ["", "wrong", TOKEN + "x"]) assert.equal((await call({ token })).status, 401); assert.equal((await call({ query: "?a=1" })).status, 401); });
  for (const name of ["PUBLIC_BASE_URL", "DEFAULT_USER_ID", "DATABASE_URL", "KONG_OFFICE_READ_TOKEN", "KONG_FACTORY_GITHUB_TOKEN", "KONG_REPAIR_BRIDGE_ENABLED", "KONG_RELEASE_BRANCH"]) {
    assert.deepEqual(kongRoundMissing({ ...ready, [name]: "" }), [name]);
    await door({ env: { ...ready, [name]: "" }, run }, async call => assert.deepEqual(await call(), { status: 503, body: { code: "KONG_ROUND_NOT_CONFIGURED" } }));
  }
  for (const name of ["REPLIT_DEPLOYMENT", "KONG_TECH_TEAM_WEB_ENABLED", "KONG_TECH_TEAM_ENABLED"]) await door({ env: { ...ready, [name]: "" }, run }, async call => assert.equal((await call()).body.code, "KONG_ROUND_DISABLED"));
  assert.deepEqual(kongRoundMissing({ ...ready, KONG_ROUND_CLOCK_TOKEN: "short" }), [], "KONG needs no token of its own"); assert.equal(runs, 0);
  await door({ env: ready, run }, async call => assert.deepEqual(await call(), { status: 200, body: { state: "ended", kongTech: "ran" } })); assert.equal(runs, 1);
});

test("a long round keeps one call open until it ends, starts once, and following never starts one", async () => {
  const long = gate(), asked: Array<[string, unknown, unknown]> = []; let runs = 0;
  const fake = (async (url: string, init: RequestInit) => { asked.push([url, (init.headers as Record<string, string>).Authorization, init.body]); return new Response("{}"); }) as unknown as typeof fetch;
  await door({ env: ready, holdMs: 250, fetch: fake, run: async () => { runs++; await long.wait; return { kongTech: "ran" }; } }, async call => {
    assert.deepEqual(await call({ body: '{"follow":true}' }), { status: 200, body: { state: "idle" } }); assert.equal(runs, 0);
    assert.deepEqual(await call(), { status: 202, body: { state: "running" } }); assert.deepEqual(asked, [["https://office.example" + KONG_ROUND_PATH, `Bearer ${TOKEN}`, '{"follow":true}']]);
    assert.equal((await call()).status, 202); assert.equal(runs, 1);
    const last = call({ body: '{"follow":true}' }); setTimeout(long.open, 60); assert.equal((await last).body.state, "ended"); assert.equal(asked.length, 2);
  });
  assert.ok(KONG_ROUND_HOLD_MS + 1_500 + 15_000 < 30_000, "also after a cold start");
});

test("a round or a repair that hangs for ever: one chain of calls, a fixed number of them, and then silence", async () => {
  for (const hanging of ["round", "steps"]) {
    let calls = 0, open = 0, most = 0, base = "", steps = 0;
    const self = (async (_url: string, init: RequestInit) => { calls++; most = Math.max(most, ++open); try { return await fetch(base + KONG_ROUND_PATH, init); } finally { open--; } }) as unknown as typeof fetch, never = () => new Promise<never>(() => undefined);
    await door({ env: { ...ready, KONG_ROUND_REPAIRS_HERE: "true" }, holdMs: 15, overlapMs: 5, roundMs: 150, stepsMs: 150, fetch: self, run: hanging === "round" ? never : async () => ({ kongTech: "ran" }), steps: async () => { steps++; return never(); } }, async (call, own) => {
      base = own; await Promise.all(Array.from({ length: 8 }, () => call())); await new Promise(resolve => setTimeout(resolve, 400));
      const total = calls; assert.ok(total >= 2 && total <= 25, `${hanging}: ${total}`); assert.ok(most <= 2, `${hanging}: ${most} at once`);
      await new Promise(resolve => setTimeout(resolve, 150)); assert.equal(calls, total, "silence");
      const again = await call(); assert.equal(again.status, hanging === "round" ? 202 : 200, "the next one starts"); assert.equal(steps, hanging === "round" ? 0 : 1, "a hanging repair is not started twice");
    });
  }
  assert.ok(KONG_ROUND_SELF_CALLS <= 120);
});

const READ = "s".repeat(40), SECRET = kongWakeKey(READ)!, sign = (body: string, secret = SECRET) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
const wake = (over: object = {}, at = Date.now()) => JSON.stringify({ schemaVersion: "1", eventType: "kong_round_wake", issuedAt: new Date(at).toISOString(), expiresAt: new Date(at + 300_000).toISOString(), ...over });
test("KONG wakes it with a key from the read token that both already have: no new secret, and the token itself opens nothing", async () => {
  const env = { ...ready, KONG_ROUND_CLOCK_TOKEN: "", KONG_OFFICE_READ_TOKEN: READ }, asked: RequestInit[] = []; let runs = 0; assert.deepEqual(kongRoundMissing(env), []);
  await door({ env, holdMs: 20, fetch: (async (_url: string, init: RequestInit) => { asked.push(init); return new Response("{}"); }) as unknown as typeof fetch, run: async () => { runs++; await new Promise(resolve => setTimeout(resolve, 60)); return { kongTech: "ran" }; } }, async (_call, base) => {
    const post = async (body: string, signature: string) => (await fetch(base + KONG_ROUND_PATH, { method: "POST", headers: { "Content-Type": "application/json", "x-kong-round-signature": signature }, body })).status;
    const now = Date.now();
    for (const [why, body, signature] of [["other secret", wake(), sign(wake(), "x".repeat(40))], ["the token itself", wake(), sign(wake(), READ)], ["changed", wake({ eventType: "kong_round_follow" }), sign(wake())], ["old", wake({}, now - 400_000), ""], ["too long", wake({ expiresAt: new Date(now + 700_000).toISOString() }), ""], ["future", wake({}, now + 60_000), ""], ["another event", wake({ eventType: "software_repair_request" }), ""], ["extra", wake({ x: 1 }), ""], ["empty", "{}", ""]] as const)
      assert.equal(await post(body, signature || sign(body)), 401, why);
    assert.equal(runs, 0); const body = wake(); assert.equal(await post(body, sign(body)), 202); assert.equal(runs, 1);
    const own = String(asked[0].body), header = (asked[0].headers as Record<string, string>)["x-kong-round-signature"]; assert.equal(JSON.parse(own).eventType, "kong_round_follow"); assert.equal(header, sign(own)); assert.doesNotMatch(JSON.stringify(asked[0]), new RegExp(`${SECRET}|${READ}`));
    await new Promise(resolve => setTimeout(resolve, 80)); assert.equal(await post(own, header), 200); assert.equal(runs, 1, "following never starts one");
  });
  assert.equal(kongRoundCaller({}, { authorization: "Bearer ", signature: sign(""), raw: Buffer.from(""), body: {} }, 0), null);
});

test("the published app's own timer runs the same round, keeps itself awake for it, and stays quiet when something is missing", async () => {
  let runs = 0; const asked: string[] = [], options = { timer: true, holdMs: 20, fetch: (async (_url: string, init: RequestInit) => { asked.push(String(init.body)); return new Response("{}"); }) as unknown as typeof fetch, run: async () => { runs++; await new Promise(resolve => setTimeout(resolve, 50)); return { kongTech: "ran" }; } };
  try {
    await door({ ...options, env: { ...ready, REPLIT_DEPLOYMENT: "" } }, async () => { await soon(); assert.equal(runs, 0, "not in the editor"); });
    await door({ ...options, env: { ...ready, DATABASE_URL: "" } }, async () => { await soon(); assert.equal(runs, 0); }); stopConfiguredKongTechTeam();
    await door({ ...options, env: ready }, async () => { await new Promise(resolve => setTimeout(resolve, 100)); assert.equal(runs, 1); assert.ok(asked.length >= 1); });
  } finally { stopConfiguredKongTechTeam(); }
});

test("busy at ten: this server looks again soon, the report that GitHub's job left goes out once, and it does not look for ever", async () => {
  const free = gate(), started = gate(), store = memoryStore(), sent: string[] = [], runs: string[] = []; let now = Date.parse("2026-12-30T22:00:00Z"), hold = false;
  const go = (own: Record<string, string>, ok: boolean) => { const env = { KONG_TECH_TEAM_ENABLED: "true", ...own }; return runKongRound({ owner: "o", store, env, now: () => now, team: async limited => ({ owner: "o", store: limited, env, now: () => now, deliver: async text => { sent.push(text); return true; },
    watch: async () => { if (hold) { started.open(); await free.wait; } return { at: now, skipped: [], sha: "a".repeat(40), checks: KONG_TECH_TARGETS.map(target => ({ target: target.id, ok, ms: target.baseMs, bytes: target.baseBytes || 1000, code: ok ? null : "HTTP_500" })) }; } }) }); };
  const job = { GITHUB_ACTIONS: "true" }, web = { REPLIT_DEPLOYMENT: "1", KONG_TECH_TEAM_MESSAGES_ENABLED: "true" };
  for (const ok of [false, false, false, true, true, true]) { await go(job, ok); now += 31 * MIN; } await go(web, true); sent.length = 0;
  // 22:03 in Miami: GitHub's job is writing the report.
  now = Date.parse("2026-12-31T03:03:00Z"); hold = true; const measuring = go(job, true); await started.wait;
  const fake = (async () => new Response("{}")) as unknown as typeof fetch, run = async () => { const result = await go(web, true); runs.push(result.kongTech); return result; };
  await door({ env: ready, busyMs: 40, fetch: fake, run }, async call => {
    assert.equal((await call()).body.kongTech, "busy"); assert.equal(sent.length, 0); free.open(); await measuring; await new Promise(resolve => setTimeout(resolve, 200));
    assert.deepEqual(runs, ["busy", "not_due"]); assert.equal(sent.length, 1); await call(); await new Promise(resolve => setTimeout(resolve, 80)); assert.equal(sent.length, 1, "once"); assert.equal(runs.length, 3);
  });
  let looks = 0; await door({ env: ready, busyMs: 5, fetch: fake, run: async () => { looks++; return { kongTech: "busy" }; } }, async call => { await call(); await new Promise(resolve => setTimeout(resolve, 200)); assert.equal(looks, 1 + KONG_ROUND_BUSY_LOOKS); });
  assert.ok(KONG_ROUND_BUSY_MS * KONG_ROUND_BUSY_LOOKS > KONG_ROUND_TURN_MS, "they outlast the longest turn");
});

test("a repair that hangs is given up after a while, without a restart", async () => {
  let steps = 0; await door({ env: { ...ready, KONG_ROUND_REPAIRS_HERE: "true" }, holdMs: 200, stepsMs: 10, forgetMs: 60, fetch: (async () => new Response("{}")) as unknown as typeof fetch, run: async () => ({ kongTech: "ran" }), steps: async () => { steps++; return new Promise<never>(() => undefined); } }, async call => {
    await call(); await call(); assert.equal(steps, 1); await new Promise(resolve => setTimeout(resolve, 80)); await call(); assert.equal(steps, 2);
  });
});

test("the same clock gives the Social Hub its visit: after KONG's round, whatever the round did, and never in its way", async () => {
  const on = { ...ready, SOCIAL_HUB_SCHEDULER: "on" }, order: string[] = [], quiet = (async () => new Response("{}")) as unknown as typeof fetch, never = () => new Promise<never>(() => undefined), rest = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const hub = async () => { order.push("hub"); return {}; };
  // After, not during; and KONG's answer does not wait for a hub that hangs.
  await door({ env: on, fetch: quiet, run: async () => { order.push("round"); await rest(30); order.push("sent"); return { kongTech: "ran" }; }, hub: async () => { order.push("hub"); return never(); }, hubMs: 40, forgetMs: 60 }, async call => {
    const from = Date.now(); assert.deepEqual(await call(), { status: 200, body: { state: "ended", kongTech: "ran" } }); assert.ok(Date.now() - from < 1_000); assert.deepEqual(order, ["round", "sent", "hub"]);
    await call(); assert.deepEqual(order.slice(3), ["round", "sent"], "a hanging visit is not started twice, and the next round starts"); await rest(80); await call(); assert.equal(order.at(-1), "hub", "nor does it stop the hub for ever");
  });
  // A round that fails, is not due or hangs; a hub that fails.
  for (const run of [async () => { throw Error("x"); }, async () => ({ kongTech: "not_due" }), never]) { order.length = 0; await door({ env: on, fetch: quiet, holdMs: 60, roundMs: 20, run: run as never, hub }, async call => { await call(); await rest(10); assert.deepEqual(order, ["hub"]); }); }
  await door({ env: on, fetch: quiet, run: async () => ({ kongTech: "ran" }), hub: async () => { throw Error("postgres://secret"); } }, async call => { for (let i = 0; i < 2; i++) assert.equal((await call()).status, 200); });
  // KONG half configured: same answer as always, and the hub still gets its visit. A stranger gives it nothing; switched off, neither.
  order.length = 0; await door({ env: { ...on, KONG_RELEASE_BRANCH: "" }, fetch: quiet, run: never, hub }, async call => { assert.equal((await call({ token: "wrong" })).status, 401); assert.deepEqual(order, []); assert.deepEqual(await call(), { status: 503, body: { code: "KONG_ROUND_NOT_CONFIGURED" } }); assert.deepEqual(order, ["hub"]); });
  order.length = 0; await door({ env: ready, run: async () => ({ kongTech: "ran" }), hub }, async call => { await call(); assert.deepEqual(order, []); });
});

test("Scouts KONG and Redes KONG with the hub each get their own visit of the same call, and the server stays awake for both", async () => {
  const quiet = (async () => Response.json({})) as unknown as typeof fetch, rest = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  for (const env of [{ ...ready, SOCIAL_HUB_SCHEDULER: "on" }, { ...ready, KONG_SOCIAL_ENABLED: "true" }]) for (const kongTech of ["ran", "not_due", "busy"]) { const seen: string[] = [];
    await door({ env, fetch: quiet, run: async () => ({ kongTech }), scouts: async () => { seen.push("scouts"); return {}; }, hub: async () => { seen.push("hub"); return {}; } }, async call => { await call(); await rest(20); assert.deepEqual(seen.sort(), ["hub", "scouts"], kongTech); }); }
  // Whichever is still working keeps it open; a hanging one does not stop the other at the next call.
  for (const slow of ["scouts", "hub"]) { const seen: string[] = []; const work = (name: string) => () => { seen.push(name); return name === slow ? new Promise<never>(() => undefined) : Promise.resolve({}); };
    await door({ env: { ...ready, SOCIAL_HUB_SCHEDULER: "on" }, holdMs: 15, overlapMs: 1, fetch: quiet, scoutsMs: 5_000, hubMs: 5_000, run: async () => ({ kongTech: "ran" }), scouts: work("scouts"), hub: work("hub") }, async call => { await call(); await rest(5); assert.deepEqual(await call({ body: '{"follow":true}' }), { status: 202, body: { state: "running" } }, slow); await call(); await rest(5); assert.deepEqual(seen.sort(), slow === "hub" ? ["hub", "scouts", "scouts"] : ["hub", "hub", "scouts"]); }); }
});
test("busy turns: the looks after them give the hub no visit of their own, and the hub does not stop or slow them", async () => {
  const on = { ...ready, SOCIAL_HUB_SCHEDULER: "on" }, quiet = (async () => new Response("{}")) as unknown as typeof fetch, rest = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const never = () => new Promise<never>(() => undefined), broken = async () => { throw Error("x"); };
  for (const work of [async () => ({}), broken, never]) { let looks = 0, hubs = 0; const hub = () => { hubs++; return work() as Promise<unknown>; };
    await door({ env: on, busyMs: 5, fetch: quiet, forgetMs: 1, hubMs: 400, run: async () => { looks++; return { kongTech: "busy" }; }, hub }, async call => {
      assert.equal((await call()).body.kongTech, "busy"); await rest(200); assert.equal(looks, 1 + KONG_ROUND_BUSY_LOOKS); assert.equal(hubs, 1, "one call of the clock, one visit");
      await call(); await rest(200); assert.equal(looks, 2 * (1 + KONG_ROUND_BUSY_LOOKS)); assert.equal(hubs, 2, "the next call gives it the next one");
    }); }
  // The look that finds the turn free does the round; the hub got its visit before, with the busy answer.
  const order: string[] = []; await door({ env: on, busyMs: 20, fetch: quiet, run: async () => { const first = !order.length; order.push("round"); return { kongTech: first ? "busy" : "ran" }; }, hub: async () => { order.push("hub"); } }, async call => { await call(); await rest(120); assert.deepEqual(order, ["round", "hub", "round"]); });
  // A call that arrives while a look is working joins it, and the hub gets that call's visit when it ends.
  const free = gate(), seen: string[] = []; let rounds = 0; await door({ env: on, busyMs: 5, holdMs: 500, fetch: quiet, run: async () => { if (++rounds === 2) { seen.push("look"); await free.wait; } return { kongTech: rounds === 1 ? "busy" : "not_due" }; }, hub: async () => { seen.push("hub"); } }, async call => {
    await call(); await rest(60); assert.deepEqual(seen, ["hub", "look"]); const joined = call(); await rest(20); free.open(); await joined; await rest(20); assert.deepEqual(seen, ["hub", "look", "hub"]); assert.equal(rounds, 2); });
});

test("a long hub visit keeps the server awake with the same single chain, and then silence", async () => {
  let calls = 0, open = 0, most = 0, base = "";
  const self = (async (_url: string, init: RequestInit) => { calls++; most = Math.max(most, ++open); try { return await fetch(base + KONG_ROUND_PATH, init); } finally { open--; } }) as unknown as typeof fetch;
  for (const env of [ready, { ...ready, KONG_RELEASE_BRANCH: "" }]) { calls = 0; await door({ env: { ...env, SOCIAL_HUB_SCHEDULER: "on" }, holdMs: 15, overlapMs: 5, hubMs: 150, fetch: self, run: async () => ({ kongTech: "ran" }), hub: () => new Promise<never>(() => undefined) }, async (call, own) => {
    base = own; await call(); await new Promise(resolve => setTimeout(resolve, 300)); const total = calls; assert.ok(total >= 3 && total <= 25, String(total)); assert.ok(most <= 2, String(most)); await new Promise(resolve => setTimeout(resolve, 100)); assert.equal(calls, total);
  }); }
});

test("a failure is a fixed code, never its text", async () => {
  await door({ env: ready, run: async () => { throw Object.assign(Error("postgres://user:pass@host"), { code: "ECONNREFUSED" }); } }, async call => assert.deepEqual(await call(), { status: 500, body: { state: "failed", code: "ECONNREFUSED" } }));
  await door({ env: ready, run: async () => { throw Error("postgres://user:pass@host"); } }, async call => assert.deepEqual((await call()).body, { state: "failed", code: "UNEXPECTED" }));
});

test("only this exact POST skips the session, and the state is for the signed-in owner", async () => {
  const request = (method: string, originalUrl: string, query = {}) => ({ method, originalUrl, query, path: originalUrl.split("?")[0] }) as never;
  assert.equal(isPublicApiRequest(request("POST", KONG_ROUND_PATH)), true);
  for (const [method, url, query] of [["GET", KONG_ROUND_PATH, {}], ["POST", `${KONG_ROUND_PATH}?a=1`, { a: "1" }], ["POST", `${KONG_ROUND_PATH}/x`, {}], ["GET", "/api/kong-round", {}]] as const) assert.equal(isPublicApiRequest(request(method, url, query)), false);
  await door({ env: { ...ready, DATABASE_URL: "" }, last: async () => ({ last: null, differs: [], lastNight: null }), problems: async () => [] }, async (_call, base) => assert.equal((await fetch(`${base}/api/kong-round`)).status, 401));
  const app = express(); let owner = false; registerKongRoundRoutes(app, { env: { ...ready, DATABASE_URL: "" }, last: async () => ({ last: null, differs: [], lastNight: null }), problems: async () => [], owner: () => owner });
  const server = app.listen(0, "127.0.0.1"); await new Promise(resolve => server.once("listening", resolve));
  const read = async () => { const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/kong-round`); return [response.status, await response.json()]; };
  assert.equal((await read())[0], 403); owner = true; const seen = await read(); server.closeAllConnections(); server.close();
  assert.deepEqual(seen, [200, { enabled: true, missing: ["DATABASE_URL"], stepsMissing: [], notMeasured: ["KONG_WATCH_PRIVATE_DOORS"], running: false, refused: [], last: null, differs: [], lastNight: null }]); assert.doesNotMatch(JSON.stringify(seen), new RegExp(TOKEN));
});
