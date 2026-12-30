import assert from "node:assert/strict";
import test from "node:test";
import { applyKongWatchSignals, openKongWatchAlerts, parseKongWatchState, type KongWatchState } from "../shared/kong-watch-alerts";
import { kongTechHealthSchema, readKongHealth, type KongHealthState, type KongTechHealth } from "../shared/kong-watch-health";
import { kongDailyNumbersSchema, readKongNumbers, type KongNumber } from "../shared/kong-watch-numbers";
import { KONG_DOORS, readKongDoors } from "../shared/kong-watch-security";
import { probeKongDoors } from "../server/kong-watch-security";
import { isSecurityChange, kongReleaseSchema, readKongRelease, type KongPull } from "../shared/kong-watch-release";
import { emptyKongTechState, KONG_TECH_TARGETS, parseKongTechState, type KongTechCheck } from "../shared/kong-tech-team";
import { createKongTechGithub, kongTechNamespace, runKongTechTeam, type KongTechDeps } from "../server/kong-tech-team";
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

// ---- 2. Numbers stuck at zero ----
const numbers = (over: Partial<Record<KongNumber, [number | null, number | null, number | null]>> = {}) => kongDailyNumbersSchema.parse(Object.fromEntries(Object.entries({ signUps: [3, 20, 22], activeUsers: [30, 120, 110], eventViews: [200, 1400, 1300], buyTaps: [5, 40, 38], paidOrders: [0, 2, 1], guestlistEntries: [1, 9, 8], ...over })
  .map(([name, [yesterday, last7Days, previous7Days]]) => [name, { yesterday, last7Days, previous7Days }])));
const badNumbers = (over: Parameters<typeof numbers>[0]) => bad(readKongNumbers(numbers(over), T0).signals);

test("2. few sales are normal; a week at zero against a normal week is not", () => {
  assert.deepEqual(badNumbers({}), []); assert.deepEqual(badNumbers({ paidOrders: [0, 0, 3] }), [], "three sales the week before prove nothing");
  assert.deepEqual(badNumbers({ paidOrders: [0, 0, 9] }), ["cero:paidOrders"]); assert.deepEqual(badNumbers({ guestlistEntries: [0, 9, 8] }), [], "one quiet day");
  assert.deepEqual(badNumbers({ eventViews: [0, 1200, 1300] }), ["cero:eventViews"], "190 a day and suddenly none");
  assert.deepEqual(badNumbers({ paidOrders: [null, null, 9] }), []); assert.deepEqual(readKongNumbers(null, T0), { state: null, signals: [] });
});

test("2. numbers that contradict each other are a broken counter, not lost sales", () => {
  const out = readKongNumbers(numbers({ buyTaps: [0, 0, 38], paidOrders: [1, 4, 6] }), T0).signals; assert.deepEqual(bad(out), ["medicion:rota"]);
  const text = out.find(row => row.id === "medicion:rota")!.text; assert.match(text, /4 compras pagadas y 0 toques en comprar en 7 días/); assert.match(text, /no significa que bajaran las ventas/);
  assert.deepEqual(badNumbers({ signUps: [0, 0, 20], activeUsers: [0, 0, 110], eventViews: [0, 0, 1300], buyTaps: [0, 0, 38] }), ["medicion:rota"], "everything at once");
});

test("2. both shapes are read and rubbish is 'no medido'", () => {
  assert.deepEqual(kongDailyNumbersSchema.parse({ yesterday: { signUps: 1 }, last7Days: { signUps: 7 }, previous7Days: { signUps: 9 } })!.signUps, { yesterday: 1, last7Days: 7, previous7Days: 9 });
  assert.equal(kongDailyNumbersSchema.parse({ signUps: { yesterday: "3", last7Days: -1 } }), null); assert.equal(kongDailyNumbersSchema.parse({}), null);
});

test("2. a number that stays at zero opens after two rounds and closes when it moves again", async () => {
  let sales: [number, number, number] = [0, 0, 9]; const f = round({ read: () => ({ dailyNumbers: numbers({ paidOrders: sales }) }) });
  await f.run(); f.advance(30 * MIN); await f.run(); assert.deepEqual(openKongWatchAlerts(f.state()).map(row => row.id), ["cero:paidOrders"]);
  sales = [1, 1, 9]; f.advance(30 * MIN); await f.run(); f.advance(30 * MIN); await f.run(); assert.equal(openKongWatchAlerts(f.state()).length, 0);
});

// ---- 3. Security pass ----
const page = `<html><div id="root"></div></html>`, SECRET = "ana@example.test";
const kong = (open: Record<string, () => Response> = {}) => { const calls: RequestInit[] = []; return { calls, fetch: (async (url: string, init: RequestInit) => {
  calls.push(init); const path = url.replace("https://kongnightlife.com", ""); if (open[path]) return open[path]();
  return path.startsWith("/api/") ? Response.json({ error: "no" }, { status: 401 }) : new Response(page, { headers: { "content-type": "text/html" } }); }) as unknown as typeof fetch }; };
const probe = (site: { fetch: typeof fetch }, ids = KONG_DOORS.map(door => door.id)) => probeKongDoors(ids, { fetch: site.fetch, sleep: async () => undefined });

test("3. closed doors and the empty app page are fine; each is asked once with GET and no session", async () => {
  const site = kong(), results = await probe(site); assert.equal(results.length, 13); assert.ok(results.every(row => row.verdict === "cerrada")); assert.equal(site.calls.length, 13);
  for (const init of site.calls) { assert.equal(init.method, "GET"); assert.equal(init.credentials, "omit"); assert.doesNotMatch(JSON.stringify(init.headers), /cookie|authorization/i); }
});

test("3. data without a session is critical, is looked at twice and never stored", async () => {
  const open = { "/api/admin/users": () => Response.json([{ email: SECRET }]), "/.env": () => new Response(`KEY=${SECRET}`), "/.git/HEAD": () => new Response("ref: refs/heads/main"), "/exports/": () => new Response(`<html>Index of ${SECRET}</html>`, { headers: { "content-type": "text/html" } }) };
  const site = kong(open), results = await probe(site), judged = readKongDoors(null, results, "2026-12-30", T0);
  assert.deepEqual(results.filter(row => row.verdict === "abierta").map(row => row.id), ["admin-users", "env-file", "git-file", "exports"]); assert.equal(site.calls.length, 17);
  assert.doesNotMatch(JSON.stringify([results, judged]), new RegExp(SECRET)); assert.ok(judged.signals.filter(row => row.verdict === "bad").every(row => row.severity === "critica"));
  let first = true; const flicker = kong({ "/api/wallet": () => { const now = first; first = false; return now ? Response.json({ balance: 5 }) : Response.json({}, { status: 401 }); } });
  assert.equal((await probe(flicker, ["wallet"]))[0].verdict, "cerrada");
});

test("3. an empty 200 is doubtful, and errors, limits and silence are 'no medida', never 'cerrada'", async () => {
  const of = async (response: () => Response) => (await probe(kong({ "/api/wallet": response }), ["wallet"]))[0].verdict;
  assert.equal(await of(() => Response.json([])), "dudosa"); assert.equal(await of(() => Response.json({ items: [], total: null })), "dudosa"); assert.equal(await of(() => Response.json({ balance: 0 })), "abierta");
  for (const status of [429, 500, 503]) assert.equal(await of(() => new Response("x", { status })), "no medida"); assert.equal(await of(() => { throw Error("down"); }), "no medida");
});

test("3. everything once a day and after a publish; in between only what is not closed", async () => {
  const asked: number[] = []; let open = false, sha = SHA; const f = round({ sha: () => sha, deps: { probeDoors: async ids => { asked.push(ids.length); return ids.map(id => ({ id, status: open && id === "wallet" ? 200 : 401, verdict: open && id === "wallet" ? "abierta" as const : "cerrada" as const })); } } });
  await f.run(); f.advance(30 * MIN); await f.run(); sha = SHA2; open = true; f.advance(30 * MIN); await f.run(); assert.deepEqual(asked, [13, 0, 13]);
  assert.deepEqual(openKongWatchAlerts(f.state()).map(row => [row.id, row.severity]), [["seguridad:wallet", "critica"]]);
  open = false; f.advance(30 * MIN); await f.run(); assert.equal(asked.at(-1), 1); assert.equal(openKongWatchAlerts(f.state()).length, 0);
  f.advance(14 * 60 * MIN); await f.run(); assert.equal(asked.at(-1), 13, "next day");
});

// ---- 4. After every publish ----
const BOOT = iso(T0 - 60 * MIN), before = iso(T0 - 120 * MIN), after = iso(T0 - 5 * MIN);
const compare = (pending: Array<[number, Partial<KongPull>]>, over: Partial<Parameters<typeof readKongRelease>[0]> = {}) => readKongRelease({ runningSha: SHA, bootAt: BOOT, release: null, pending: { numbers: pending.map(row => row[0]), complete: true }, reason: null, branch: "live",
  pulls: new Map(pending.map(([pr, pull]) => [pr, { base: "live", mergedAt: before, security: false, ...pull }])), previous: null, now: T0, ...over });

test("4. a security fix merged before the publish and left out is critical; merged later it is only waiting", () => {
  const out = compare([[685, { security: true }], [686, { security: true }], [690, {}], [691, { mergedAt: after }], [700, { base: "other" }]]);
  assert.deepEqual(bad(out.signals), ["publicacion:seguridad", "publicacion:fuera"]); assert.equal(out.signals[0].severity, "critica");
  assert.match(out.signals[0].text, /no trae 2 arreglos de seguridad.*#685, #686\. Hay que volver a publicar/); assert.match(out.signals[1].text, /#690\.$/); assert.doesNotMatch(JSON.stringify(out), /700/);
  assert.deepEqual(bad(compare([[1, { security: true, mergedAt: after }]]).signals), ["publicacion:espera"]);
  assert.ok(compare([]).signals.every(row => row.verdict === "ok"));
});

test("4. what KONG says it carries is respected only for the same version, and doubt never closes an alert", () => {
  const release = { sha: SHA, startedAt: BOOT, mergedPullRequests: [685] };
  assert.deepEqual(bad(compare([[685, { security: true }]], { release }).signals), []); assert.deepEqual(bad(compare([[685, { security: true }]], { release: { ...release, sha: SHA2 } }).signals), ["publicacion:seguridad"]);
  assert.ok(compare([[5, {}]], { pulls: new Map() }).signals.every(row => row.verdict === "unknown"), "titles not read"); assert.ok(compare([], { pending: { numbers: [], complete: false } }).signals.every(row => row.verdict === "unknown"));
  const none = compare([], { pending: null, reason: "falta indicar qué rama se publica" }); assert.deepEqual([none.signals.length, none.state!.measured], [0, false]);
  const restarted = compare([[8, { mergedAt: after }]], { previous: compare([]).state, bootAt: iso(T0) }); assert.deepEqual(bad(restarted.signals), [], "a restart is not a publish");
});

test("4. the word is found in titles and labels, and titles go nowhere", async () => {
  assert.ok(isSecurityChange(["Seguridad: cerrar códigos"])); assert.ok(isSecurityChange(["x", "security"])); assert.equal(isSecurityChange(["Inseguridades", "insecurity"]), false);
  const github = createKongTechGithub("t", (async (url: string) => Response.json(url.includes("/pulls/") ? { number: 9, title: "Seguridad evil.test", labels: [], base: { ref: "live" }, merged_at: before }
    : { ahead_by: 101, commits: url.endsWith("page=1") ? Array(100).fill({ commit: { message: "wip" } }) : [{ commit: { message: "Merge pull request #9 from a/b\n\nx" } }] })) as unknown as typeof fetch);
  assert.deepEqual(await github.pull!(9), { base: "live", mergedAt: before, security: true });
  const diff = await github.changes(SHA, SHA2); assert.deepEqual([diff.complete, diff.count, diff.changes[0].pr], [true, 1, 9], "beyond the first hundred commits");
});

test("4. a publish between rounds is waited for and checked at once; nothing new keeps the half hour", async () => {
  let sha = SHA, boot = T0 - 86_400_000, answers: boolean[] = [], probes = 0; const waits: number[] = [];
  const f = round({ sha: () => sha, boot: () => boot, deps: { sleep: async ms => { waits.push(ms); }, probeReady: async () => { probes++; const ready = answers.shift() ?? true; return { ready, sha: ready ? sha : null, bootAt: ready ? iso(boot) : null }; } } });
  assert.equal((await f.run()).state, "ran"); f.advance(15 * MIN); assert.equal((await f.run()).state, "not_due"); assert.equal(probes, 1, "the first round has nothing to compare with");
  sha = SHA2; boot = f.now(); answers = [false, false]; f.advance(MIN); assert.equal((await f.run()).state, "ran"); assert.deepEqual(waits, [15_000, 15_000]);
  f.advance(15 * MIN); assert.equal((await f.run()).state, "not_due"); boot = f.now(); f.advance(MIN); assert.equal((await f.run()).state, "ran", "a restart counts too");
  answers = [false, false, false, false]; f.advance(5 * MIN); assert.equal((await f.run()).state, "not_due", "never ready: the ordinary round will say it");
  const off = round({ env: { KONG_TECH_WATCH_V2: "false" }, deps: { probeReady: async () => { throw Error("must not ask"); } } }); await off.run(); off.advance(MIN); assert.equal((await off.run()).state, "not_due");
});

test("4. end to end: today's case, a release without two security fixes", async () => {
  const github = { branchHead: async () => SHA2, changes: async () => ({ count: 2, headSha: SHA2, complete: true, changes: [{ pr: 685, title: "Seguridad" }, { pr: 686, title: "Seguridad" }] }), pull: async () => ({ base: "live", mergedAt: iso(T0 - 48 * 60 * MIN), security: true }) };
  const f = round({ env: { KONG_RELEASE_BRANCH: "live" }, deps: { github } }); await f.run();
  assert.deepEqual(openKongWatchAlerts(f.state()).map(row => [row.id, row.severity]), [["publicacion:seguridad", "critica"]]); assert.deepEqual(f.state().release!.missing.map(row => row.pr), [685, 686]);
});

// ---- 5. Messages, report and base ----
const messages = { KONG_TECH_TEAM_MESSAGES_ENABLED: "true" };
test("5. an open private door is announced once even when the day's messages are spent, and without what it showed", async () => {
  let open = false; const f = round({ env: messages, deps: { probeDoors: async ids => ids.map(id => ({ id, status: 200, verdict: open && ["wallet", "friends"].includes(id) ? "abierta" as const : "cerrada" as const })) } });
  await f.run(); const spent = f.first(); spent.messages = [1, 2, 3].map(index => ({ key: `critico:x${index}:1`, group: `critico:x${index}`, kind: "urgente" as const, state: "sent" as const, claim: `c${index}`, at: iso(f.now()) })); f.store.rows.set(kongTechNamespace("o"), JSON.stringify(spent));
  const state = f.state(); state.security!.day = "2026-12-29"; f.store.rows.set(kongWatchNamespace("o"), JSON.stringify(state)); open = true;
  for (let index = 0; index < 6; index++) { f.advance(30 * MIN); await f.run(); }
  assert.equal(f.sent.length, 1); assert.match(f.sent[0], /URGENTE: seguridad\n- .*lista de amigos.*\n- .*billetera/);
});

test("5. a second incomplete publish is a new message, and only critical alerts interrupt", async () => {
  const github = { branchHead: async () => SHA2, changes: async () => ({ count: 1, headSha: SHA2, complete: true, changes: [{ pr: 685, title: "paga en evil.test" }] }), pull: async () => ({ base: "live", mergedAt: iso(T0 - 48 * 60 * MIN), security: true }) };
  const f = round({ env: { ...messages, KONG_RELEASE_BRANCH: "live" }, deps: { github }, read: now => ({ techHealth: health(now, { restartsLastHour: 9 }), dailyNumbers: numbers({ paidOrders: [0, 0, 9] }) }) });
  for (let index = 0; index < 3; index++) { await f.run(); f.advance(30 * MIN); }
  assert.equal(f.sent.length, 1); assert.match(f.sent[0], /no trae un arreglo de seguridad que ya estaba fusionado: #685\. Hay que volver a publicar/); assert.doesNotMatch(f.sent[0], /evil/);
  const report = f.first().reports.at(-1)!; assert.equal(report.quiet, false); assert.match(report.text, /compras pagadas, 0 en los últimos 7 días/); assert.match(report.text, /arrancó 9 veces/); assert.match(report.text, /Seguridad: no medido/); assert.doesNotMatch(report.text, /evil/);
});

test("5. with the flag off the report and messages are exactly the old ones; a failed second watch is said", async () => {
  const text = async (env: Record<string, string>, ruin = false) => { const f = round({ env }); if (ruin) f.store.rows.set(kongWatchNamespace("o"), "{}"); await f.run(); return f.first().reports.at(-1)!; };
  const off = await text({ KONG_TECH_WATCH_V2: "false" }); assert.doesNotMatch(off.text, /Seguridad|Errores internos/); assert.equal(off.quiet, true);
  assert.match((await text({})).text, /Errores internos: no medido[\s\S]*Seguridad: no medido/); const failed = await text({}, true); assert.match(failed.text, /segunda vigilancia falló/); assert.equal(failed.quiet, false);
});

test("5. an outdated base says what it lacks and what to do", async () => {
  const flow = async (env: Record<string, string>, behind: number[], ahead: number[]) => { const changes = async (base: string) => { const list = base === SHA ? ahead : behind; return { count: list.length, headSha: SHA2, complete: true, changes: list.map(pr => ({ pr, title: "x" })) }; };
    const f = round({ env, deps: { github: { branchHead: async () => SHA2, changes } } }); await f.run(); return f.first().flow!.blockers.find(row => /BASE|UNPUBLISHED/.test(row.code))!; };
  assert.match((await flow({}, [1, 2, 3], [])).text, /Cambios ya publicados que le faltan: 3\..*Falta indicar la rama que se publica \(KONG_RELEASE_BRANCH\) y activar KONG_REPAIR_LANE_V2/);
  const lane = { KONG_REPAIR_LANE_V2: "true", KONG_RELEASE_BRANCH: "live" }, waiting = await flow(lane, [], [7, 8]); assert.equal(waiting.code, "UNPUBLISHED_CHANGES"); assert.match(waiting.text, /Cambios de KONG sin publicar: 2 \(#7, #8\).*Falta que publiques/);
  const wrong = await flow(lane, [4], [7]); assert.equal(wrong.code, "BASE_OUTDATED"); assert.match(wrong.text, /corregir KONG_RELEASE_BRANCH/);
});

test("the shapes KONG really sends are read (office-health.ts on KONG's side)", () => {
  const view = kongTechHealthSchema.parse({ generatedAt: iso(T0), status: "not_enough_data", lastHour: { measured: false, minutesMeasured: 0, requests: null, errors5xx: null, errorRatePct: null, p95Ms: null }, topRoutes: [], alerts: [], restartsLastHour: 1, dbWaitingMax: null });
  assert.equal(readKongHealth(view, null, iso(T0 - 86_400_000), T0).state!.measured, false);
  const count = (paidOrders: number | null) => ({ signUps: 3, activeUsers: null, eventViews: 50, buyTaps: 5, paidOrders, guestlistEntries: 4 });
  const daily = kongDailyNumbersSchema.parse({ day: "2026-12-29", timeZone: "America/New_York", generatedAt: iso(T0), yesterday: count(0), last7Days: count(2), previous7Days: count(null) })!;
  assert.deepEqual([daily.paidOrders, daily.activeUsers.last7Days], [{ yesterday: 0, last7Days: 2, previous7Days: null }, null]);
  assert.deepEqual(kongReleaseSchema.parse({ sha: SHA, startedAt: BOOT }).mergedPullRequests, []); assert.equal(kongReleaseSchema.parse({ startedAt: BOOT, mergedPullRequests: [64] }).sha, undefined);
  assert.deepEqual(bad(compare([[64, { security: true }]], { release: kongReleaseSchema.parse({ startedAt: BOOT, mergedPullRequests: [64] }) }).signals), ["publicacion:seguridad"], "a list without its version proves nothing");
});

test("1. an open alert is not closed by the thin figures that follow a restart", () => {
  const boot = iso(T0), at = T0 + 12 * MIN, start = readKongHealth(health(at), null, boot, at).state, later = readKongHealth(health(at + 30 * MIN), start, boot, at + 30 * MIN).signals;
  assert.equal(later.find(row => row.id === "interno:errores")!.verdict, "unknown"); assert.equal(later.find(row => row.id === "interno:avisos")!.verdict, "unknown");
});
