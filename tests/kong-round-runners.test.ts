import assert from "node:assert/strict";
import test from "node:test";
import { configuredKongSigns, KONG_RUNNER_FRESH_MS, KONG_RUNNERS_ROW, kongRunnersProblem, signKongRunner, type KongRunnerSigns } from "../server/kong-round-runners";
import { kongLastNight, kongLastNightText } from "../server/kong-last-night";
import { runKongRound, readKongRound } from "../server/kong-round";
import { kongTechNamespace, type KongTechDeps } from "../server/kong-tech-team";
import { emptyKongTechState, KONG_TECH_TARGETS, parseKongTechState, type KongTechState } from "../shared/kong-tech-team";

const T0 = Date.parse("2026-12-30T15:00:00Z"), MIN = 60_000, HOUR = 60 * MIN, iso = (at: number) => new Date(at).toISOString();
const memory = () => { const rows = new Map<string, string>(); return { rows, read: async (key: string) => rows.get(key) ?? null, transact: async (key: string, change: (raw: string | null) => Promise<string>) => { const next = await change(rows.get(key) ?? null); rows.set(key, next); return next; } }; };
const on = { KONG_TECH_TEAM_MESSAGES_ENABLED: "true" }, off = { KONG_TECH_TEAM_MESSAGES_ENABLED: "false" };
const quiet: KongRunnerSigns = { heartbeat: async () => null, githubRun: async () => null };
const ask = async (store: ReturnType<typeof memory>, over: Partial<KongRunnerSigns> = {}, now = T0, env: object = on, owner = "o") => (await kongRunnersProblem(store, { owner, env: env as Record<string, string>, now, ...quiet, ...over })).map(item => item.code);

test("the same database and owner, and messages in one place only: the app may do the round", async () => {
  const store = memory(); await signKongRunner(store, { by: "github", owner: "o", env: off, now: T0 }); assert.deepEqual(await ask(store), []);
  const both = memory(); await signKongRunner(both, { by: "github", owner: "o", env: on, now: T0 }); assert.deepEqual(await ask(both), ["MESSAGES_ON_IN_BOTH"]); assert.deepEqual(await ask(both, {}, T0, off), []);
  await signKongRunner(both, { by: "github", owner: "o", env: off, now: T0 + 15 * MIN }); assert.deepEqual(await ask(both, {}, T0 + 16 * MIN), [], "a quarter of an hour after it was put right");
  assert.doesNotMatch(both.rows.get(KONG_RUNNERS_ROW)!, /"o"/, "the owner is not written down");
});
test("another owner, or another database, is found out and refused with its reason", async () => {
  const store = memory(); await signKongRunner(store, { by: "github", owner: "somebody", env: off, now: T0 }); assert.deepEqual(await ask(store), ["OWNER_NOT_SHARED"]);
  const apart = memory(); assert.deepEqual(await ask(apart, { githubRun: async () => T0 - 10 * MIN }), ["DATABASE_NOT_SHARED"]);
  const [told] = await kongRunnersProblem(apart, { owner: "o", env: on, now: T0, ...quiet, githubRun: async () => T0 }); assert.match(told.text, /DATABASE_URL/);
  assert.deepEqual(await ask(apart, { githubRun: async () => T0 - 10 * MIN, heartbeat: async () => T0 - 5 * MIN }), [], "the office job signs in the same database although its team switch is off");
});
test("GitHub gone, or not answering: the watch goes on once the database was proven, and waits while it never was", async () => {
  const fails = { githubRun: async () => { throw Error("down"); } }, store = memory(); assert.deepEqual(await ask(store, fails), ["DATABASE_NOT_PROVEN"]); assert.deepEqual(await ask(store), [], "GitHub says that it does not work any more");
  await ask(store, { heartbeat: async () => T0 }); assert.deepEqual(await ask(store, fails, T0 + 5 * KONG_RUNNER_FRESH_MS), []); assert.deepEqual(await ask(store, fails, T0 + 5 * KONG_RUNNER_FRESH_MS, on, "other"), ["DATABASE_NOT_PROVEN"], "proven for that owner only");
  const signs = (answer: () => Response) => configuredKongSigns((async (_url: string, init: RequestInit) => { assert.equal(JSON.stringify(init.headers).includes("uthorization"), false); return answer(); }) as unknown as typeof fetch).githubRun();
  assert.equal(await signs(() => Response.json({ workflow_runs: [{ updated_at: iso(T0) }] })), T0); assert.equal(await signs(() => Response.json({ workflow_runs: [] })), null); await assert.rejects(signs(() => new Response("", { status: 403 }))); await assert.rejects(signs(() => Response.json({})));
});
test("a refused round touches nothing", async () => {
  const store = memory(); assert.deepEqual(await runKongRound({ owner: "o", store, env: { KONG_TECH_TEAM_ENABLED: "true" }, now: () => T0, gate: async () => ["OWNER_NOT_SHARED"], team: async () => { throw Error("must not run"); } }), { kongTech: "refused", reasons: ["OWNER_NOT_SHARED"] }); assert.equal(store.rows.size, 0);
});

// 22:00 in Miami is 03:00 UTC of the next day.
const morning = Date.parse("2026-12-31T14:00:00Z"), since = iso(T0), said = (state: string): KongTechState => ({ ...emptyKongTechState(), messages: [{ key: "diario:2026-12-30", group: "diario", kind: "diario", state: state as "sent", claim: "c", at: iso(T0) }] });
test("last night: told only when it can no longer go out, and only if somebody was in charge", () => {
  const none = emptyKongTechState(); assert.deepEqual(kongLastNight(none, since, morning, true), { day: "2026-12-30", state: "missing", written: false });
  assert.equal(kongLastNight(none, since, Date.parse("2026-12-31T13:59:00Z"), true), null, "8:59: it can still go out"); assert.equal(kongLastNight(none, null, morning, true), null); assert.equal(kongLastNight(none, "2026-12-31T03:00:00.000Z", morning, true), null, "switched on at ten that night"); assert.notEqual(kongLastNight(none, "2026-12-31T02:59:00.000Z", morning, true), null);
  assert.equal(kongLastNight(said("sent"), since, morning, true)!.state, "sent"); assert.equal(kongLastNight(said("unavailable"), since, morning, true)!.state, "missing"); assert.equal(kongLastNight(said("unknown"), since, morning, true)!.state, "unsure"); assert.equal(kongLastNight(said("sending"), since, morning, true)!.state, "unsure");
  // Without the second watch, a quiet night has no report on purpose: only one that had news and did not leave is missing.
  const wrote = (quiet: boolean) => ({ ...none, reports: [{ day: "2026-12-30", text: "x", quiet, builtAt: iso(T0) }] }); assert.equal(kongLastNight(none, since, morning, false), null); assert.equal(kongLastNight(wrote(true), since, morning, false), null); assert.equal(kongLastNight(wrote(false), since, morning, false)!.state, "missing"); assert.equal(kongLastNight(said("unknown"), since, morning, false)!.state, "unsure");
  assert.match(kongLastNightText({ day: "x", state: "missing", written: false }), /Anoche no salió el informe de las 10\nNadie despertó/); assert.match(kongLastNightText({ day: "x", state: "missing", written: true }), /estaba escrito, pero no salió/);
});
test("in the rounds: a night without a clock is told once the next morning; a night with its report is not", async () => {
  const go = async (awake: boolean, answers: Array<boolean | "lost"> = [], second = "true", news = true) => {
    const store = memory(), sent: string[] = []; let now = T0; const env = { KONG_TECH_TEAM_ENABLED: "true", KONG_TECH_WATCH_V2: second, ...on }; store.rows.set(kongTechNamespace("o"), JSON.stringify({ ...emptyKongTechState(), sha: (news ? "b" : "a").repeat(40) }));
    const round = () => runKongRound({ owner: "o", store, env, now: () => now, team: async limited => ({ owner: "o", store: limited, env, now: () => now, deliver: async text => { const answer = answers.shift() ?? true; if (answer === "lost") throw Error("no answer"); if (answer) sent.push(text); return answer; }, watch: async () => ({ at: now, skipped: [], sha: "a".repeat(40), checks: KONG_TECH_TARGETS.map(target => ({ target: target.id, ok: true, ms: target.baseMs, bytes: target.baseBytes || 1000, code: null })) }) } as KongTechDeps) });
    await round(); if (awake) for (now = Date.parse("2026-12-31T03:05:00Z"); now < Date.parse("2026-12-31T04:00:00Z"); now += 30 * MIN) await round();
    for (now = Date.parse("2026-12-31T14:10:00Z"); now < Date.parse("2026-12-31T20:00:00Z"); now += 30 * MIN) await round();
    return { sent, missing: sent.filter(text => /Anoche no salió/.test(text)), seen: await readKongRound(store, "o", env, now), state: parseKongTechState(store.rows.get(kongTechNamespace("o"))!) };
  };
  const slept = await go(false); assert.equal(slept.missing.length, 1); assert.equal(slept.seen.lastNight!.state, "missing");
  const quiet = await go(false, [], "false", false); assert.equal(quiet.missing.length, 0, "no report on purpose"); assert.equal(quiet.seen.lastNight, null); assert.equal((await go(false, [], "false")).missing.length, 1, "that night had news");
  const fine = await go(true); assert.equal(fine.missing.length, 0); assert.equal(fine.seen.lastNight!.state, "sent");
  assert.equal((await go(false, [false, false])).missing.length, 1, "certainly not delivered: tried again"); assert.equal((await go(false, ["lost"])).sent.length, 0, "without an answer it is not repeated");
});
