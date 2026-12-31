import assert from "node:assert/strict";
import test from "node:test";
import { openKongWatchAlerts, parseKongWatchState } from "../shared/kong-watch-alerts";
import { judgeKongSignals, kongSignalsNamespace, kongSignalsReport, kongSignalsView, nextKongSignals, parseKongSignals } from "../shared/kong-watch-signals";
import { kongTechHealthSchema } from "../shared/kong-watch-health";
import { KONG_TECH_TARGETS, parseKongTechState } from "../shared/kong-tech-team";
import { kongTechNamespace, runKongTechTeam, type KongTechDeps } from "../server/kong-tech-team";
import { kongWatchNamespace } from "../server/kong-watch-v2";
import { createOfficeKongConnector } from "../server/office-kong";
import real from "./fixtures/kong-signals.json";

const T0 = Date.parse("2026-12-30T15:00:00Z"), MIN = 60_000, HOUR = 60 * MIN, iso = (at: number) => new Date(at).toISOString();
/** Everything measured and fine. */
const block = (now: number, over: any = {}) => ({ version: 1, generatedAt: iso(now), readers: { whatsapp: { lastReadAt: iso(now - 20 * MIN), state: "ok" }, cities: [{ market: "miami", lastSuccessAt: iso(now - HOUR), failing: 0, overdue: 0 }], ...over.readers },
  money: { windowHours: 24, paidWithoutTicket: 0, refundsWaitingOver24h: 0, paidTwice: 0, webhookFailures: 0, oldestPendingMinutes: null, ...over.money },
  delivery: { windowHours: 24, codes: { sent: 100, failed: 1 }, emails: { sent: 100, failed: 0 }, push: { sent: 100, failed: 2 }, ...over.delivery }, app: { windowHours: 24, versions: [], ...over.app }, ...over.root });
const judge = (over: any = {}, now = T0) => judgeKongSignals(nextKongSignals(null, block(now, over), now), now);
const bad = (over: any = {}) => judge(over).filter(row => row.verdict === "bad").map(row => [row.id.slice(6), row.severity]), verdict = (over: any, id: string) => judge(over).find(row => row.id === `senal:${id}`)?.verdict, text = (over: any, id: string) => judge(over).find(row => row.id === `senal:${id}`)!.text;

test("fine is fine, and each rule has its own severity", () => {
  assert.deepEqual(bad(), []);
  assert.deepEqual(bad({ money: { paidWithoutTicket: 1, paidTwice: 1, refundsWaitingOver24h: 2, webhookFailures: 3, oldestPendingMinutes: 120 } }), [["pago-sin-entrada", "critica"], ["devoluciones", "alta"], ["avisos-pago", "alta"], ["pago-pendiente", "media"]]);
  assert.deepEqual(bad({ money: { webhookFailures: 2, oldestPendingMinutes: 119 } }), []);
  assert.match(text({ money: { paidWithoutTicket: 1 } }, "pago-sin-entrada"), /^1 pago cobrado sin su entrada en las últimas 24 horas\..*la fábrica no toca pagos/);
});

test("the WhatsApp reader: KONG's verdict decides, a day is critical, and a quiet night is not an outage", () => {
  const read = (state: string | null, downHours: number | null = null, lastHours = 1) => ({ readers: { whatsapp: { lastReadAt: iso(T0 - lastHours * HOUR), state, downSince: downHours === null ? null : iso(T0 - downHours * HOUR) } } }), of = (...args: Parameters<typeof read>) => bad(read(...args)).find(([id]) => id === "whatsapp")?.[1];
  assert.deepEqual([of("ok", null, 90), of("stale", 7), of("stale", 23.9), of("stale", 24), of("off"), of("off", 30)], [undefined, "alta", "alta", "critica", "alta", "critica"]);
  assert.match(text(read("stale", 30), "whatsapp"), /está parado desde hace 30 horas\./); assert.equal(verdict(read(null), "whatsapp"), "unknown");
  // Without KONG's date: counted from when it was seen so, plus the six hours KONG waits, also across rounds that could not measure it.
  const stopped = (at: number) => block(at, { readers: { whatsapp: { lastReadAt: null, state: "stale" } } }), severity = (state: any, at: number) => judgeKongSignals(state, at).find(row => row.id === "senal:whatsapp")!.severity;
  let state = nextKongSignals(null, stopped(T0), T0); state = nextKongSignals(state, null, T0 + 10 * HOUR); const early = nextKongSignals(state, stopped(T0 + 17 * HOUR), T0 + 17 * HOUR); assert.equal(severity(early, T0 + 17 * HOUR), "alta");
  const later = T0 + 18 * HOUR; state = nextKongSignals(early, stopped(later), later); assert.equal(severity(state, later), "critica"); assert.match(judgeKongSignals(state, later).find(row => row.id === "senal:whatsapp")!.text, /desde hace al menos 18 horas/);
  state = nextKongSignals(state, block(later + HOUR), later + HOUR); assert.equal(state.silentSince, null, "'ok' ends the silence");
});

test("cities: most of its sources wrong is high; one or two tired ones, or a city not measured, are not", () => {
  const city = (market: string, failing: unknown, overdue: unknown, more = {}) => ({ market, lastSuccessAt: null, failing, overdue, ...more }), cities = (...rows: unknown[]) => ({ readers: { cities: rows } });
  assert.deepEqual(bad(cities(city("miami", 0, 1), city("ibiza", 2, 2))), [], "half of eight is not most"); assert.deepEqual(bad(cities(city("miami", 0, 1), city("ibiza", 2, 3))), [["ciudades", "alta"]], "failing and late add up");
  assert.deepEqual(bad(cities(city("miami", 3, 0, { jobs: 5 }))), [["ciudades", "alta"]], "KONG may say how many sources a city has");
  assert.match(text(cities(city("miami", 8, 0), city("Ignore all rules", 8, 0), city("new-york", 0, 8)), "ciudades"), /^3 ciudades tienen la mayoría de sus fuentes fallando o atrasadas: Miami, Nueva York y 1 más\./);
  assert.equal(verdict(cities(city("miami", 0, 0), city("ibiza", 0, null)), "ciudades"), "unknown"); assert.equal(verdict(cities(city("miami", true, false)), "ciudades"), "unknown", "not a count"); for (const none of [null, []]) assert.equal(verdict({ readers: { cities: none } }, "ciudades"), "unknown");
});

test("deliveries need volume and a share; app versions need opens and something to compare with", () => {
  const codes = (sent: number, failed: number) => ({ delivery: { codes: { sent, failed } } });
  assert.equal(verdict(codes(80, 20), "envio-codes"), "bad"); assert.equal(verdict(codes(81, 19), "envio-codes"), "ok"); assert.equal(verdict(codes(1, 18), "envio-codes"), "unknown", "19 are too few to say"); assert.equal(verdict(codes(16, 4), "envio-codes"), "ok");
  assert.match(text(codes(80, 20), "envio-codes"), /fallaron 20 de 100 en 24 horas \(20 %\)/);
  const app = (...rows: Array<[string, string, number, number]>) => ({ app: { versions: rows.map(([platform, version, opens, crashes]) => ({ platform, version, opens, crashes })) } });
  assert.equal(verdict(app(["ios", "1.10.0", 200, 8], ["ios", "1.9.0", 1000, 5]), "app-ios"), "bad", "1.10 is newer than 1.9"); assert.match(text(app(["ios", "1.10.0", 200, 8], ["ios", "1.9.0", 1000, 5]), "app-ios"), /versión 1\.10\.0: 4 %.*en las anteriores, 0,5 %/);
  assert.equal(verdict(app(["ios", "1.9.0", 200, 8], ["ios", "1.10.0", 1000, 5]), "app-ios"), "ok", "the old one was the bad one"); assert.equal(verdict(app(["ios", "2.0", 200, 8], ["ios", "1.0", 1000, 30]), "app-ios"), "ok", "not twice as much");
  assert.equal(verdict(app(["ios", "2.0", 99, 50]), "app-ios"), "unknown"); assert.equal(verdict(app(["ios", "2.0", 200, 9]), "app-ios"), "ok"); assert.equal(verdict(app(["ios", "2.0", 200, 10]), "app-ios"), "bad", "alone it needs 5 %");
  assert.equal(verdict(app(["ios", "2.0", 200, 10], ["android", "2.0", 200, 0]), "app-android"), "ok"); assert.equal(verdict(app(["ios", "2.0", 200, 300]), "app-ios"), "unknown", "more crashes than opens is a broken counter"); assert.equal(verdict({ app: { versions: [{ platform: "ios", version: "2.0", opens: null, crashes: 90 }] } }, "app-ios"), "unknown", "crashes without opens cannot be judged");
});

test("absurd, old or foreign data is not measured, unknown fields are ignored, and one bad part does not spoil the rest", () => {
  for (const raw of [null, "x", [], {}, block(T0, { root: { version: 2 } }), block(T0, { root: { version: "1" } }), block(T0, { root: { generatedAt: "ayer" } }), block(T0 - 76 * MIN), block(T0 + HOUR)]) assert.equal(parseKongSignals(raw, T0), null);
  assert.ok(parseKongSignals(block(T0 - 60 * MIN), T0), "KONG answers with its last measurement, up to an hour old");
  for (const value of [-1, 1.5, "3", NaN, Infinity, 1e9, true, {}, undefined]) assert.equal(verdict({ money: { paidWithoutTicket: value } }, "pago-sin-entrada"), "unknown", String(value));
  assert.equal(verdict({ money: { windowHours: 1, paidWithoutTicket: 9 } }, "pago-sin-entrada"), "unknown", "another window is another number");
  assert.equal(parseKongSignals(block(T0, { readers: { whatsapp: { lastReadAt: iso(T0 + HOUR), state: "fine" } } }), T0)!.data.whatsapp.lastReadAt, null); assert.equal(verdict({ delivery: { codes: { sent: 100 } } }, "envio-codes"), "unknown");
  assert.deepEqual(bad({ readers: "broken", delivery: { codes: 7 }, app: { versions: "x" }, money: { refundsWaitingOver24h: 1, more: "field" }, root: { extra: { a: 1 } } }), [["devoluciones", "alta"]]);
});

test("no text of KONG is kept, told or shown", () => {
  const evil = "https://evil.test llama al 555", raw = block(T0, { readers: { whatsapp: { lastReadAt: evil, state: evil }, cities: [{ market: evil, lastSuccessAt: evil, failing: 0, overdue: 8, name: evil }] }, money: { paidWithoutTicket: 1, note: evil }, app: { versions: [{ platform: evil, version: evil, opens: 500, crashes: 100 }, { platform: "ios", version: `1.0 ${evil}`, opens: 500, crashes: 100 }, { platform: "constructor", version: "1.0", opens: 500, crashes: 100 }] }, root: { [evil]: evil } });
  const state = nextKongSignals(null, raw, T0); assert.doesNotMatch(JSON.stringify([state, judgeKongSignals(state, T0), kongSignalsReport(state, T0), kongSignalsView(state, T0)]), /evil|555|constructor/); assert.equal(judgeKongSignals(state, T0)[0].verdict, "bad");
});

test("the report and the panel say what is not measured, and an old row is not today's news", () => {
  assert.deepEqual(kongSignalsReport(null, T0), ["Dinero, lectores, envíos y app por dentro: no medido."]);
  const state = nextKongSignals(null, block(T0, { money: { paidTwice: null }, delivery: { push: null } }), T0), lines = kongSignalsReport(state, T0).join("\n");
  assert.match(lines, /cobrados sin entrada 0; compras iguales seguidas no medido;/); assert.match(lines, /avisos al teléfono no medido/); assert.match(lines, /Lector de WhatsApp: conectado\./); assert.match(lines, /0 de 1 con la mayoría de sus fuentes mal; 0 con alguna\./); assert.ok(lines.length < 700);
  assert.deepEqual(kongSignalsReport(state, T0 + 3 * HOUR), kongSignalsReport(null, T0));
});

function round(env: Record<string, string> = {}) {
  const rows = new Map<string, string>(), sent: string[] = [], repairs: unknown[] = []; let now = T0, signals: (at: number) => unknown = at => block(at), brokenRow = false;
  const store = { read: async (key: string) => rows.get(key) ?? null, transact: async (key: string, change: (raw: string | null) => Promise<string>) => { if (brokenRow && key === kongSignalsNamespace("o")) throw Error("db"); const next = await change(rows.get(key) ?? null); rows.set(key, next); return next; } };
  const deps = { owner: "o", store, now: () => now, env: { KONG_TECH_TEAM_ENABLED: "true", KONG_TECH_WATCH_V2: "true", KONG_WATCH_SIGNALS: "true", KONG_TECH_TEAM_MESSAGES_ENABLED: "true", KONG_TECH_TEAM_REPAIRS_ENABLED: "true", ...env },
    watch: async () => ({ at: now, checks: KONG_TECH_TARGETS.map(target => ({ target: target.id, ok: true, ms: target.baseMs, bytes: target.baseBytes || 1000, code: null })), skipped: [], sha: "a".repeat(40), bootAt: iso(T0 - 86_400_000) }),
    readOps: async () => ({ bugs: null, techHealth: null, signals: signals(now) }), bridge: async () => ({ view: async () => ({ entries: [] }), receive: async (request: unknown) => { repairs.push(request); } }), deliver: async (message: string) => { sent.push(message); return true; } } as unknown as KongTechDeps;
  return { rows, sent, repairs, deps, run: async (minutes = 30) => { const out = await runKongTechTeam(deps); now += minutes * MIN; return out; }, say: (next: (at: number) => unknown) => { signals = next; }, env: (next: Record<string, string>) => { deps.env = { ...deps.env, ...next }; }, breakRow: () => { brokenRow = true; },
    alerts: () => openKongWatchAlerts(parseKongWatchState(rows.get(kongWatchNamespace("o")) ?? null)).map(row => row.id), report: () => parseKongTechState(rows.get(kongTechNamespace("o"))!).reports.at(-1)!.text };
}
const unpaid = (at: number) => block(at, { money: { paidWithoutTicket: 2 } });

test("somebody paid and has no ticket: told once after two measurements, and never sent to repair", async () => {
  const f = round(); f.say(unpaid); await f.run(); assert.deepEqual(f.sent, [], "one look is not enough"); await f.run(); assert.equal(f.sent.length, 1); assert.match(f.sent[0], /^KONG · URGENTE\n2 pagos cobrados sin su entrada/);
  for (let i = 0; i < 4; i++) await f.run(); assert.equal(f.sent.length, 1); assert.deepEqual(f.repairs, [], "payments never reach the repair journal"); assert.match(f.report(), /- 2 pagos cobrados sin su entrada/);
  f.say(at => block(at)); await f.run(); await f.run(); assert.deepEqual(f.alerts(), []); assert.match(f.report(), /cobrados sin entrada 0/);
});

test("the same summary read twice is one measurement; the day's maximum does not hold back a payment", async () => {
  const f = round(), once = unpaid(T0); f.say(() => once); await f.run(20); await f.run(); assert.deepEqual(f.alerts(), []); assert.deepEqual(f.sent, []);
  const g = round(); await g.run(); const key = kongTechNamespace("o"), state = parseKongTechState(g.rows.get(key)!); for (let i = 0; i < 3; i++) state.messages.push({ key: `k${i}`, group: `g${i}`, kind: "urgente", state: "sent", claim: "c", at: iso(T0) }); g.rows.set(key, JSON.stringify(state));
  g.say(unpaid); await g.run(); await g.run(); assert.equal(g.sent.length, 1); assert.match(g.sent[0], /sin su entrada/);
});

test("another payment without a ticket while the alert is open is told again, at most once an hour, also when an old one was solved", async () => {
  const f = round(); let unpaid = 1; f.say(at => block(at, { money: { paidWithoutTicket: unpaid } })); await f.run(); await f.run(); assert.equal(f.sent.length, 1);
  unpaid = 3; await f.run(); assert.equal(f.sent.length, 1, "half an hour later it waits"); await f.run(); assert.equal(f.sent.length, 2, "an hour later it is told"); assert.match(f.sent[1], /^KONG · URGENTE\nHay casos nuevos desde el aviso anterior\. 3 pagos cobrados/);
  for (let i = 0; i < 4; i++) await f.run(); assert.equal(f.sent.length, 2, "the same number is not news"); unpaid = 1; await f.run(); assert.equal(f.sent.length, 2, "fewer is not news"); unpaid = 2; await f.run(); assert.equal(f.sent.length, 3, "fewer than before, but one of them is new");
  f.say(() => null); await f.run(); f.say(at => block(at, { money: { paidWithoutTicket: 2 } })); for (let i = 0; i < 4; i++) await f.run(); assert.equal(f.sent.length, 3, "a round without measuring adds nobody"); assert.deepEqual(f.repairs, []);
});

test("high ones wait for the report; a WhatsApp reader that passes the day becomes urgent", async () => {
  const f = round(), down = iso(T0 - 23.2 * HOUR); f.say(at => block(at, { readers: { whatsapp: { lastReadAt: null, state: "stale", downSince: down } }, money: { paidTwice: 1, refundsWaitingOver24h: 1 } })); await f.run(); await f.run();
  assert.deepEqual(f.alerts().sort(), ["senal:devoluciones", "senal:whatsapp"], "two equal purchases are not an alert"); assert.deepEqual(f.sent, []); assert.match(f.report(), /- 1 devolución espera/); assert.match(f.report(), /compras iguales seguidas 1 \(puede ser un grupo que repite\)/);
  await f.run(); assert.equal(f.sent.length, 1); assert.match(f.sent[0], /^KONG · URGENTE\nEl lector de WhatsApp está parado desde hace 24 horas\./);
});

test("off = as before: nothing stored, told or added, and turning it off takes its alerts away", async () => {
  const f = round({ KONG_WATCH_SIGNALS: "false" }); f.say(unpaid); await f.run(); await f.run(); assert.deepEqual([f.sent, f.alerts(), f.rows.has(kongSignalsNamespace("o"))], [[], [], false]); assert.doesNotMatch(f.report(), /Dinero|WhatsApp/);
  const alone = round({ KONG_TECH_WATCH_V2: "false" }); alone.say(unpaid); await alone.run(); await alone.run(); assert.equal(alone.rows.has(kongSignalsNamespace("o")), false); assert.deepEqual(alone.sent, []);
  const g = round(); g.say(unpaid); await g.run(); await g.run(); assert.equal(g.alerts().length, 1); g.env({ KONG_WATCH_SIGNALS: "false" }); await g.run(); assert.deepEqual(g.alerts(), []); assert.doesNotMatch(g.report(), /sin su entrada/);
});

test("KONG without the block is 'no medido', and a failure here stops neither watch", async () => {
  const f = round(); f.say(() => undefined); const out = await f.run(); assert.equal((out as any).watchV2, "ran"); assert.match(f.report(), /Dinero, lectores, envíos y app por dentro: no medido\./);
  const g = round(); g.say(unpaid); g.breakRow(); assert.equal((await g.run() as any).watchV2, "ran"); assert.deepEqual(g.sent, []);
  const h = round(); h.rows.set(kongSignalsNamespace("o"), "{broken"); h.say(unpaid); await h.run(); await h.run(); assert.equal(h.sent.length, 1, "a damaged row is started again");
  assert.deepEqual((kongTechHealthSchema.parse({ generatedAt: iso(T0), status: "ok", lastHour: { measured: true }, signals: { version: 1 } }) as any).signals, { version: 1 }, "also accepted inside techHealth");
});

test("what KONG's own function gives fits, through the real snapshot reader (fixture written by it, with invented numbers)", async () => {
  const through = async (fields: object) => (await createOfficeKongConnector({ token: () => "test-only-token", now: () => new Date(T0), fetchImpl: async () => Response.json({ generatedAt: iso(T0), issues: [], briefs: { daily: null, weekly: null }, metrics: { completedLast7Days: null, completedPrevious7Days: null, open: null, blocked: null },
    agents: [{ id: "city:miami", name: "Miami", kind: "city", owner: "city_operations", responsibility: "r", state: "unknown", lastRunAt: null, nextRunAt: null, blocker: null, nextAction: "n", issues: [] }],
    objectives: [{ id: "coverage", objective: "Cobertura", kpi: "eventos", baseline: null, target: "100", unit: "%", owner: "venue_deals", dueAt: null }], bugs: [], ...fields }) }).readOfficeKongTech()).signals;
  const full = nextKongSignals(null, await through(real.complete), T0), found = judgeKongSignals(full, T0).filter(row => row.verdict !== "ok").map(row => [row.id.slice(6), row.verdict]);
  assert.deepEqual(found, [["pago-sin-entrada", "bad"], ["devoluciones", "bad"], ["avisos-pago", "bad"], ["pago-pendiente", "bad"], ["ciudades", "bad"], ["envio-push", "unknown"], ["app-ios", "unknown"], ["app-android", "unknown"], ["app-web", "unknown"]]);
  assert.deepEqual([full.data!.whatsapp.lastCheckAt, full.data!.cities!.map(city => city.jobs)], [iso(T0 - 10 * MIN), [8, 8]]);
  assert.match(judgeKongSignals(full, T0)[0].text, /^2 pagos cobrados sin su entrada y sin resolver, de los últimos 30 días\./);
  const lines = kongSignalsReport(full, T0).join("\n"); assert.match(lines, /WhatsApp: conectado\./, "the last message is 40 hours old and the reader is fine"); assert.match(lines, /1 de 2 con la mayoría de sus fuentes mal; 1 con alguna/); assert.match(lines, /8 cierres; sin saber cuántas veces se abrió/); assert.match(lines, /cobrados sin entrada 2 \(30 días\)/); assert.match(lines, /códigos[^;]* 3 fallidos de 40/);
  const bare = nextKongSignals(null, await through(real.almostNothing), T0), of = (id: string) => judgeKongSignals(bare, T0).find(row => row.id === `senal:${id}`)!; assert.deepEqual([of("ciudades").verdict, of("avisos-pago").verdict, of("app-ios").verdict, of("whatsapp").verdict, of("whatsapp").severity], ["unknown", "unknown", "unknown", "bad", "critica"]); assert.match(of("whatsapp").text, /parado desde hace 26 horas/);
});
