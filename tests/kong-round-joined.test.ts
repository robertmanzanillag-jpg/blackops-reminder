// What only exists once the shared round, the cities and KONG's own signals live together. Everything here is invented.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { KONG_TECH_TARGETS, parseKongTechState } from "../shared/kong-tech-team";
import { kongTechNamespace, type KongTechDeps } from "../server/kong-tech-team";
import { kongRoundNamespace, readKongRound, runKongRound, type KongRoundResult } from "../server/kong-round";
import { buildKongCrew } from "../shared/kong-crew";
import { registerKongTechTeamRoutes } from "../server/kong-tech-team-routes";
import { kongCrewFixture } from "./fixtures/kong-crew";
import { kongAreasNamespace, runKongAreas } from "../server/kong-watch-areas";

const T0 = Date.parse("2026-12-30T15:00:00Z"), MIN = 60_000, NIGHT = Date.parse("2026-12-31T03:05:00Z"), iso = (at: number) => new Date(at).toISOString();
const SIGNALS = JSON.parse(readFileSync(new URL("./fixtures/kong-signals.json", import.meta.url), "utf8")).complete.signals;
const ALL = { KONG_TECH_TEAM_ENABLED: "true", KONG_TECH_WATCH_V2: "true", KONG_WATCH_AREAS: "true", KONG_WATCH_SIGNALS: "true" }, TELLS = { KONG_TECH_TEAM_MESSAGES_ENABLED: "true" };
function world() {
  const rows = new Map<string, string>(), tails = new Map<string, Promise<unknown>>(), sent: string[] = [], order: string[] = []; let now = T0, unpaid = 0, down = false, hang: Promise<void> | null = null, refuse = 0;
  const store = { read: async (key: string) => rows.get(key) ?? null, transact: (key: string, change: (raw: string | null) => Promise<string>) => { const job = (tails.get(key) ?? Promise.resolve()).then(async () => { const next = await change(rows.get(key) ?? null); rows.set(key, next); return next; }); tails.set(key, job.catch(() => undefined)); return job; } };
  const site = (async (input: string) => { const url = new URL(String(input)); if (hang) await hang; if (down && url.searchParams.get("market") === "miami") return new Response("", { status: 502 }); return Response.json([1, 2, 3].map(id => ({ id, name: `x${id}`, title: `x${id}`, startDate: iso(now + 86_400_000), venueName: "Club", coverImage: null, minPrice: null, latitude: null }))); }) as unknown as typeof fetch;
  const visit = (env: Record<string, string>, limitMs?: number) => runKongRound({ owner: "o", store, env, now: () => now, limitMs, team: async (limited): Promise<KongTechDeps> => ({ owner: "o", store: limited, env, now: () => now,
    watch: async () => ({ at: now, skipped: [], sha: "a".repeat(40), bootAt: iso(T0 - 86_400_000), checks: KONG_TECH_TARGETS.map(target => ({ target: target.id, ok: true, ms: target.baseMs, bytes: target.baseBytes || 1000, code: null })) }),
    readOps: async () => ({ bugs: null, techHealth: null, signals: { ...SIGNALS, generatedAt: iso(now - MIN), money: { ...SIGNALS.money, paidWithoutTicket: unpaid } } }), deliver: async text => { if (refuse > 0) { refuse--; return false; } sent.push(text); order.push(text.split("\n")[1] || text.split("\n")[0]); return true; },
    ...(env.KONG_WATCH_AREAS === "true" ? { readAreas: async (until: number) => { order.push("cities"); return runKongAreas({ owner: "o", store: limited, now: () => now, fetch: site, sleep: async () => undefined, until }); } } : {}) }) }) as Promise<KongRoundResult>;
  return { rows, store, now: () => now, sent, order, visit, github: (extra = {}) => visit({ ...ALL, GITHUB_ACTIONS: "true", ...extra }), web: (extra = {}, limitMs?: number) => visit({ ...ALL, ...TELLS, REPLIT_DEPLOYMENT: "1", ...extra }, limitMs), advance: (ms: number) => { now += ms; }, set: (at: number) => { now = at; }, unpaid: (n: number) => { unpaid = n; }, down: (is: boolean) => { down = is; }, refuse: (n: number) => { refuse = n; }, hang: (is: Promise<void> | null) => { hang = is; }, state: () => parseKongTechState(rows.get(kongTechNamespace("o")) ?? null) };
}
const paid = (text: string) => /sin su entrada/.test(text), city = (text: string) => /ciudad sin servicio/.test(text);

test("one side measures with its messages off, the other tells the payment and the city, each of them once", async () => {
  const w = world(); await w.github(); w.advance(30 * MIN); w.unpaid(1); w.down(true); for (let turn = 0; turn < 16; turn++) { await w.github(); w.advance(5 * MIN); const other = await w.web(); assert.equal(other.kongTech, "not_due"); w.advance(25 * MIN); }
  assert.equal(w.sent.filter(paid).length, 1, w.sent.join("\n---\n")); assert.equal(w.sent.filter(city).length, 1); assert.ok(w.sent.every(text => paid(text) || city(text)));
  // The one that tells takes a whole turn: the same case has the same name, so nothing is repeated. A new one is news.
  assert.equal((await w.web()).kongTech, "ran"); assert.equal(w.sent.length, 2); w.unpaid(2); for (let turn = 0; turn < 3; turn++) { w.advance(30 * MIN); await w.github(); w.advance(5 * MIN); await w.web(); } assert.equal(w.sent.filter(paid).length, 2);
});
test("urgent first, then the cities, then the report of the night, and only one", async () => {
  const w = world(); w.set(NIGHT - 70 * MIN); await w.web(); w.advance(35 * MIN); w.unpaid(1); await w.web(); w.set(NIGHT); w.order.length = 0; await w.web(); assert.match(w.order[0], /sin su entrada/); assert.equal(w.order[1], "cities"); assert.match(w.order[2], /^KONG|^$/); assert.equal(w.order.length, 3);
  const report = w.sent.at(-1)!; assert.match(report, /^KONG: /); assert.match(report, /^Ciudades: .*Sus fuentes, según KONG: /m); assert.match(report, /sin su entrada/); w.advance(30 * MIN); await w.web(); assert.equal(w.sent.filter(text => text.startsWith("KONG: ")).length, 1);
});
test("a round that runs out of time while it reads the cities writes nothing late, leaves its report and the next one sends it once", async () => {
  const w = world(); await w.web(); w.set(NIGHT); let open = () => {}; w.hang(new Promise<void>(resolve => { open = resolve; })); await assert.rejects(w.web({}, 60), { code: "KONG_ROUND_TIMEOUT" });
  assert.equal(w.state().reports.at(-1)!.day, "2026-12-30"); assert.equal(Date.parse(w.state().reports.at(-1)!.builtAt), NIGHT); const cities = w.rows.get(kongAreasNamespace("o")), tech = w.rows.get(kongTechNamespace("o")); w.hang(null); open(); await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(w.rows.get(kongAreasNamespace("o")), cities, "the cities use the store of the round"); assert.equal(w.rows.get(kongTechNamespace("o")), tech); assert.equal(w.sent.length, 0); w.advance(MIN); await w.web(); await w.web(); assert.equal(w.sent.length, 1);
});
test("both switches off: neither side reads, stores or says anything of the cities or the signals", async () => {
  const off = { KONG_WATCH_AREAS: "", KONG_WATCH_SIGNALS: "" }, w = world(); w.unpaid(3); w.down(true); w.set(NIGHT - 60 * MIN); await w.web(off); w.set(NIGHT); await w.web(off); assert.equal(w.sent.length, 1); assert.doesNotMatch(w.sent[0], /Ciudades:|Dinero|sin su entrada/); assert.ok(!w.order.includes("cities")); assert.ok(![...w.rows.keys()].some(key => /areas|signals/.test(key)));
  const other = await w.github(); assert.equal(other.kongTech, "not_due"); w.advance(MIN); const mixed = await w.web(off); assert.equal(mixed.kongTech, "settings_differ"); assert.deepEqual((mixed.differs as string[]).sort(), ["KONG_WATCH_AREAS", "KONG_WATCH_SIGNALS"]);
});
test("a whole night with the two sides set differently: the app measures nothing, and still tells the payment, the report, what differs and the morning after", async () => {
  // GitHub has everything on and no messages; the app has the messages and lacks the two new switches.
  const lacks = { KONG_WATCH_AREAS: "", KONG_WATCH_SIGNALS: "" }, w = world(), told = (what: RegExp) => w.sent.filter(text => what.test(text)); w.set(NIGHT - 4 * 3_600_000); await w.github();
  for (; w.now() < NIGHT + 3 * 3_600_000; w.advance(10 * MIN)) { if (w.now() >= NIGHT - 2 * 3_600_000) w.unpaid(1); w.advance(20 * MIN); await w.github(); const measured = w.state().lastCheckAt; w.advance(2 * MIN); const mine = await w.web(lacks); assert.equal(mine.kongTech, "settings_differ"); assert.equal(w.state().lastCheckAt, measured, "never measures"); assert.equal((await readKongRound(w.store, "o")).last!.by, "github"); }
  assert.equal(told(/sin su entrada/).filter(text => text.startsWith("KONG · URGENTE")).length, 1); assert.equal(told(/^KONG: /).length, 1); assert.equal(told(/no vigilan lo mismo/).length, 1); assert.match(told(/no vigilan lo mismo/)[0], /Distinto: KONG_WATCH_AREAS, KONG_WATCH_SIGNALS\./); assert.equal(w.sent.length, 3, w.sent.join("\n---\n"));
  // Equal again and different again: that is news.
  w.advance(MIN); await w.web(); w.advance(MIN); await w.github(); w.advance(MIN); await w.web(lacks); assert.equal(told(/no vigilan lo mismo/).length, 2);
});
test("set differently, the morning after a night without report is told once; one that was not delivered is tried again", async () => {
  const lacks = { KONG_WATCH_AREAS: "" }, w = world(); await w.github(); w.advance(MIN); await w.web(lacks); w.set(NIGHT + 11 * 3_600_000 + 5 * MIN); await w.github(); for (let turn = 0; turn < 4; turn++) { w.advance(10 * MIN); await w.web(lacks); }
  assert.equal(w.sent.filter(text => /Anoche no salió/.test(text)).length, 1); w.sent.length = 0; const x = world(); await x.github(); x.refuse(1); x.advance(MIN); await x.web(lacks); assert.equal(x.sent.length, 0); await x.web(lacks); await x.web(lacks); assert.equal(x.sent.filter(text => /no vigilan lo mismo/.test(text)).length, 1);
});
test("set differently and without messages it takes no turn; when GitHub has them, GitHub says it", async () => {
  const w = world(), lacks = { KONG_WATCH_AREAS: "", KONG_TECH_TEAM_MESSAGES_ENABLED: "" }; await w.github(TELLS); w.advance(MIN); const before = JSON.parse(w.rows.get(kongRoundNamespace("o"))!).holder, mine = await w.web(lacks); assert.deepEqual(mine, { kongTech: "settings_differ", differs: ["KONG_WATCH_AREAS"], messagesSent: 0 }); assert.equal(JSON.parse(w.rows.get(kongRoundNamespace("o"))!).holder, before); assert.equal(w.sent.length, 0);
  w.advance(MIN); await w.github(TELLS); w.advance(30 * MIN); await w.github(TELLS); assert.equal(w.sent.filter(text => /no vigilan lo mismo/.test(text)).length, 1);
});
test("the panel: Vigilante says which names differ, and nothing changes when none does", async () => {
  const ask = async (differs: () => Promise<string[]>) => { let handler: any, out: any; registerKongTechTeamRoutes({ get: (_: string, run: any) => { handler = run; } } as any, { read: async () => JSON.stringify(kongCrewFixture("good", T0).state), owner: () => true, enabled: () => true, watchEnabled: () => false, signalsEnabled: () => false, areasEnabled: () => false, differs, now: () => T0 }); await handler({}, { set() {}, status() { return this; }, json(body: any) { out = body; } }); return { out, post: buildKongCrew(out, T0).posts[0] }; };
  const same = await ask(async () => []); assert.equal("differs" in same.out, false); assert.equal(same.post.state, "trabajando"); const unread = await ask(async () => { throw Error("x"); }); assert.equal("differs" in unread.out, false);
  const other = await ask(async () => ["KONG_WATCH_AREAS"]); assert.equal(other.post.state, "problema"); assert.match(other.post.result, /no vigilan lo mismo: KONG_WATCH_AREAS/); assert.equal(buildKongCrew(other.out, T0).kong.state, "up", "KONG itself is fine");
});
test("set differently, a round that is due waits for GitHub: this side does not take it", async () => {
  const w = world(); await w.github(); const measured = w.state().lastCheckAt; w.order.length = 0; w.advance(50 * MIN); const mine = await w.web({ KONG_WATCH_SIGNALS: "" }); assert.equal(mine.kongTech, "settings_differ"); assert.equal(w.state().lastCheckAt, measured); assert.ok(!w.order.includes("cities")); assert.equal((await w.github()).kongTech, "ran");
});
