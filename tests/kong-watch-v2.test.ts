import assert from "node:assert/strict";
import test from "node:test";
import { applyKongWatchSignals, openKongWatchAlerts, parseKongWatchState, type KongWatchState } from "../shared/kong-watch-alerts";
import { kongTechHealthSchema, readKongHealth, type KongHealthState, type KongTechHealth } from "../shared/kong-watch-health";
import { emptyKongTechState, KONG_TECH_TARGETS, parseKongTechState, type KongTechCheck } from "../shared/kong-tech-team";
import { kongTechNamespace, runKongTechTeam, type KongTechDeps } from "../server/kong-tech-team";
import { kongWatchNamespace, latestKongStart } from "../server/kong-watch-v2";

const T0 = Date.parse("2026-12-30T15:00:00Z"), MIN = 60_000, SHA = "a".repeat(40), SHA2 = "b".repeat(40);
const iso = (at: number) => new Date(at).toISOString();
function memoryStore() {
  const rows = new Map<string, string>();
  return { rows, read: async (key: string) => rows.get(key) ?? null, transact: async (key: string, change: (raw: string | null) => Promise<string>) => { const next = await change(rows.get(key) ?? null); rows.set(key, next); return next; } };
}
const good = (): KongTechCheck[] => KONG_TECH_TARGETS.map(target => ({ target: target.id, ok: true, ms: target.baseMs, bytes: target.baseBytes || 1000, code: null }));
function round(options: { env?: Record<string, string>; boot?: () => number; sha?: () => string; read?: (now: number) => object; deps?: Partial<KongTechDeps> } = {}) {
  const store = memoryStore(); let now = T0; const sent: string[] = [];
  const deps: KongTechDeps = { owner: "o", store, now: () => now, env: { KONG_TECH_TEAM_ENABLED: "true", KONG_TECH_WATCH_V2: "true", ...options.env },
    watch: async () => ({ at: now, checks: good(), skipped: [], sha: options.sha?.() ?? SHA, bootAt: iso(options.boot?.() ?? T0 - 86_400_000) }),
    readOps: async () => ({ bugs: null, techHealth: null, ...options.read?.(now) }), deliver: async text => { sent.push(text); return true; }, ...options.deps };
  return { store, sent, deps, run: () => runKongTechTeam(deps), advance: (ms: number) => { now += ms; }, now: () => now,
    first: () => parseKongTechState(store.rows.get(kongTechNamespace("o")) ?? null), state: (): KongWatchState => parseKongWatchState(store.rows.get(kongWatchNamespace("o")) ?? null) };
}

test("a signal opens after its confirmations, closes after as many good ones, and 'not measured' changes nothing", () => {
  const signal = (verdict: "bad" | "ok" | "unknown", confirm = 2) => [{ id: "x", verdict, severity: "alta" as const, text: "t", confirm }];
  let alerts = applyKongWatchSignals([], signal("bad"), T0); assert.equal(alerts[0].open, false);
  alerts = applyKongWatchSignals(alerts, signal("unknown"), T0 + 30 * MIN); alerts = applyKongWatchSignals(alerts, signal("bad"), T0 + 60 * MIN);
  assert.deepEqual([alerts[0].open, alerts[0].openedAt, alerts[0].episode], [true, iso(T0), 1]);
  alerts = applyKongWatchSignals(alerts, signal("ok"), T0 + 90 * MIN); assert.equal(alerts[0].open, true);
  alerts = applyKongWatchSignals(alerts, signal("ok"), T0 + 120 * MIN); assert.equal(alerts[0].open, false);
  const apart = applyKongWatchSignals(applyKongWatchSignals([], signal("bad"), T0), signal("bad"), T0 + 5 * 60 * MIN); assert.equal(apart[0].open, false, "hours apart is not in a row");
  assert.equal(applyKongWatchSignals([], signal("bad", 1), T0)[0].open, true);
});

// ---- 1. Internal errors ----
const health = (now: number, over: Partial<KongTechHealth> & { hour?: Partial<KongTechHealth["lastHour"]> } = {}): KongTechHealth => {
  const { hour, ...rest } = over;
  return kongTechHealthSchema.parse({ generatedAt: iso(now), status: "ok", lastHour: { measured: true, minutesMeasured: 60, requests: 1000, errors5xx: 0, errorRatePct: 0, p95Ms: 400, ...hour }, topRoutes: [], alerts: [], restartsLastHour: 0, dbWaitingMax: 0, ...rest });
};
const bad = (signals: ReturnType<typeof readKongHealth>["signals"]) => signals.filter(row => row.verdict === "bad").map(row => row.id);

test("1. startup noise never opens anything, but errors that appear after the tenth minute do", () => {
  const boot = iso(T0), noisy = (now: number, errors: number, requests: number) => health(now, { hour: { errors5xx: errors, requests }, alerts: [{ key: "error-rate", severity: "urgent" }] as never });
  let previous: KongHealthState | null = null; const step = (minute: number, errors: number, requests: number) => { const out = readKongHealth(noisy(T0 + minute * MIN, errors, requests), previous, boot, T0 + minute * MIN); previous = out.state; return bad(out.signals); };
  assert.deepEqual(step(5, 80, 100), []); assert.equal(previous!.warming, true);
  assert.deepEqual(step(12, 80, 200), [], "still the same startup errors in the last hour"); assert.deepEqual(step(42, 80, 900), []);
  assert.deepEqual(step(65, 20, 900), []);
  previous = null; step(12, 80, 200); assert.deepEqual(step(42, 140, 900), ["interno:errores"], "60 new ones");
  assert.deepEqual(bad(readKongHealth(noisy(T0 + 90 * MIN, 60, 900), null, boot, T0 + 90 * MIN).signals), ["interno:errores", "interno:avisos"]);
  assert.deepEqual(bad(readKongHealth(noisy(T0, 60, 900), null, null, T0).signals), [], "unknown start time = not judged");
});

test("1. few errors are normal, thresholds grade the rest and stale or absent data is not judged", () => {
  const boot = iso(T0 - 86_400_000), read = (over: Parameters<typeof health>[1]) => readKongHealth(health(T0, over), null, boot, T0).signals;
  assert.deepEqual(bad(read({ hour: { errors5xx: 4 } })), []);
  const severity = (errors5xx: number) => read({ hour: { errors5xx } }).find(row => row.id === "interno:errores")!;
  assert.deepEqual([severity(20).severity, severity(250).severity], ["alta", "critica"]);
  assert.deepEqual(bad(read({ hour: { p95Ms: 4000 }, restartsLastHour: 5, dbWaitingMax: 9 })), ["interno:lento", "interno:reinicios", "interno:base"]);
  assert.ok(read({ hour: { measured: false, errors5xx: 500 } }).filter(row => row.id === "interno:errores").every(row => row.verdict === "unknown"));
  assert.equal(readKongHealth(health(T0 - 60 * MIN), null, boot, T0).state, null); assert.deepEqual(readKongHealth(null, null, boot, T0), { state: null, signals: [] });
});

test("1. KONG's free text never leaves: keys become fixed words and odd routes lose their name", () => {
  const evil = "paga en evil.test", raw = health(T0, { hour: { errors5xx: 100 }, topRoutes: [{ route: `/api/${evil}`, errors5xx: 60, requests: 90 }, { route: "GET /api/events/:id", errors5xx: 40, requests: 90 }] as never, alerts: [{ key: evil, severity: "urgent", text: evil }, { key: "stripe-webhook", severity: "urgent", text: evil }] as never });
  const out = readKongHealth(raw, null, iso(T0 - 86_400_000), T0), text = JSON.stringify(out);
  assert.doesNotMatch(text, /evil/); assert.match(text, /GET \/api\/events\/:id/); assert.match(text, /una ruta sin nombre/); assert.match(text, /avisos de pago de Stripe/); assert.match(text, /otro aviso interno/);
});

test("the second watch is off by default, keeps its own state and cannot break the first one", async () => {
  const f = round({ env: { KONG_TECH_WATCH_V2: "false" } }); assert.equal((await f.run() as { watchV2: string }).watchV2, "off"); assert.equal(f.store.rows.has(kongWatchNamespace("o")), false);
  const g = round({ read: now => ({ techHealth: health(now, { hour: { errors5xx: 100 } }) }) });
  await g.run(); g.advance(30 * MIN); assert.equal((await g.run() as { watchV2: string }).watchV2, "ran");
  assert.deepEqual(openKongWatchAlerts(g.state()).map(row => row.id), ["interno:errores"]); assert.equal(g.first().ops!.techHealth, null);
  g.store.rows.set(kongWatchNamespace("o"), "{}"); g.advance(30 * MIN); const result = await g.run() as { watchV2: string; state: string };
  assert.deepEqual([result.state, result.watchV2], ["ran", "failed"]); assert.equal(g.store.rows.get(kongWatchNamespace("o")), "{}", "an unreadable state is not overwritten");
  assert.equal(latestKongStart(iso(T0), iso(T0 + 30_000)), iso(T0)); assert.equal(latestKongStart(iso(T0), iso(T0 - 5 * MIN)), iso(T0)); assert.equal(latestKongStart(iso(T0), iso(T0 + 5 * MIN)), iso(T0 + 5 * MIN));
  assert.equal(emptyKongTechState().version, 1);
});
