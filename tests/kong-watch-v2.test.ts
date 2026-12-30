import assert from "node:assert/strict";
import test from "node:test";
import { applyKongWatchSignals, openKongWatchAlerts, parseKongWatchState, type KongWatchState } from "../shared/kong-watch-alerts";
import { kongTechHealthSchema, readKongHealth, type KongTechHealth } from "../shared/kong-watch-health";
import { kongDailyNumbersSchema, readKongNumbers, type KongNumber } from "../shared/kong-watch-numbers";
import { readKongDoors } from "../shared/kong-watch-security";
import { configuredKongDoors, probeKongDoors } from "../server/kong-watch-security";
import { isSecurityChange, isUndo, kongReleaseSchema, proveKongChange, readKongRelease, type KongPending, type KongProof, type KongPull, type KongTree } from "../shared/kong-watch-release";
import { kongScreenGapText, readKongScreens } from "../shared/kong-watch-screens";
import { kongScreensNamespace } from "../shared/kong-screens";
import { createKongWatchGithub, type KongWatchGithub } from "../server/kong-watch-github";
import { kongWatchNotices, kongWatchReport, kongWatchView } from "../shared/kong-watch-view";
import { emptyKongTechState, kongTechDay, KONG_TECH_TARGETS, nextKongTechNotice, parseKongTechState, type KongTechCheck } from "../shared/kong-tech-team";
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

test("1. an hour is judged only when all of it comes after the tenth minute of the start", () => {
  const at = (minute: number, errors5xx: number, requests: number) => bad(readKongHealth(health(T0 + minute * MIN, { hour: { errors5xx, requests }, alerts: [{ key: "error-rate", severity: "urgent" }] as never }), iso(T0), T0 + minute * MIN).signals);
  for (const minute of [0, 5, 12, 42, 65, 69]) assert.deepEqual(at(minute, 80, 200), []);
  assert.deepEqual(at(70, 60, 900), ["interno:errores", "interno:avisos"]);
  assert.deepEqual(bad(readKongHealth(health(T0, { hour: { errors5xx: 60 } }), null, T0).signals), [], "unknown start time = not judged");
});

test("1. impossible rates are a broken counter: not judged and never shown", () => {
  const out = readKongHealth(health(T0, { hour: { errors5xx: 55, requests: 5, errorRatePct: 1100 } }), iso(T0 - 86_400_000), T0);
  assert.equal(out.signals.find(row => row.id === "interno:errores")!.verdict, "unknown"); assert.deepEqual([out.state!.measured, out.state!.ratePct], [false, null]); assert.doesNotMatch(JSON.stringify(out), /1100/);
});

test("6. a server that keeps dying is always young and must still alert", async () => {
  const f = round({ boot: () => f.now() - 2 * MIN, read: now => ({ techHealth: health(now, { restartsLastHour: 12, hour: { errors5xx: 90, requests: 100 } }) }), env: { KONG_TECH_TEAM_MESSAGES_ENABLED: "true" } });
  await f.run(); f.advance(30 * MIN); await f.run(); assert.deepEqual(openKongWatchAlerts(f.state()).map(row => [row.id, row.severity]), [["interno:reinicios", "critica"]]); assert.equal(f.sent.length, 1); assert.match(f.sent[0], /arrancó 12 veces/);
});

test("1. few errors are normal, thresholds grade the rest and stale or absent data is not judged", () => {
  const boot = iso(T0 - 86_400_000), read = (over: Parameters<typeof health>[1]) => readKongHealth(health(T0, over), boot, T0).signals;
  assert.deepEqual(bad(read({ hour: { errors5xx: 4 } })), []);
  const severity = (errors5xx: number) => read({ hour: { errors5xx } }).find(row => row.id === "interno:errores")!;
  assert.deepEqual([severity(20).severity, severity(250).severity], ["alta", "critica"]);
  assert.deepEqual(bad(read({ hour: { p95Ms: 4000 }, restartsLastHour: 5, dbWaitingMax: 9 })), ["interno:lento", "interno:reinicios", "interno:base"]);
  assert.ok(read({ hour: { measured: false, errors5xx: 500 } }).filter(row => row.id === "interno:errores").every(row => row.verdict === "unknown"));
  assert.equal(readKongHealth(health(T0 - 60 * MIN), boot, T0).state, null); assert.deepEqual(readKongHealth(null, boot, T0), { state: null, signals: [] });
});

test("1. KONG's free text never leaves: keys become fixed words and odd routes lose their name", () => {
  const evil = "paga en evil.test", raw = health(T0, { hour: { errors5xx: 100 }, topRoutes: [{ route: `/api/${evil}`, errors5xx: 60, requests: 90 }, { route: "GET /api/events/:id", errors5xx: 40, requests: 90 }] as never, alerts: [{ key: evil, severity: "urgent", text: evil }, { key: "stripe-webhook", severity: "urgent", text: evil }] as never });
  const out = readKongHealth(raw, iso(T0 - 86_400_000), T0), text = JSON.stringify(out);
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
const numbers = (over: Partial<Record<KongNumber, [number | null, number | null, number | null]>> = {}) => kongDailyNumbersSchema.parse({ day: "2026-12-29", ...Object.fromEntries(Object.entries({ signUps: [3, 20, 22], activeUsers: [30, 120, 110], eventViews: [200, 1400, 1300], buyTaps: [5, 40, 38], paidOrders: [0, 2, 1], guestlistEntries: [1, 9, 8], ...over })
  .map(([name, [yesterday, last7Days, previous7Days]]) => [name, { yesterday, last7Days, previous7Days }])) });
const badNumbers = (over: Parameters<typeof numbers>[0]) => bad(readKongNumbers(numbers(over), "2026-12-29", T0).signals);

test("2. few sales are normal; a week at zero against a normal week is not", () => {
  assert.deepEqual(badNumbers({}), []); assert.deepEqual(badNumbers({ paidOrders: [0, 0, 3] }), [], "three sales the week before prove nothing");
  assert.deepEqual(badNumbers({ paidOrders: [0, 0, 9] }), ["cero:paidOrders"]); assert.deepEqual(badNumbers({ guestlistEntries: [0, 9, 8] }), [], "one quiet day");
  assert.deepEqual(badNumbers({ eventViews: [0, 1200, 1300] }), ["cero:eventViews"], "190 a day and suddenly none");
  assert.deepEqual(badNumbers({ paidOrders: [null, null, 9] }), []); assert.deepEqual(readKongNumbers(null, "2026-12-29", T0), { state: null, signals: [] });
});

test("2. numbers that contradict each other are a broken counter, not lost sales", () => {
  const out = readKongNumbers(numbers({ buyTaps: [0, 0, 38], paidOrders: [1, 4, 6] }), "2026-12-29", T0).signals; assert.deepEqual(bad(out), ["medicion:rota"]);
  const text = out.find(row => row.id === "medicion:rota")!.text; assert.match(text, /4 compras pagadas y 0 toques en comprar en 7 días/); assert.match(text, /no significa que bajaran las ventas/);
  assert.deepEqual(badNumbers({ signUps: [0, 0, 20], activeUsers: [0, 0, 110], eventViews: [0, 0, 1300], buyTaps: [0, 0, 38] }), ["medicion:rota"], "everything at once");
});

test("2. both shapes are read and rubbish is 'no medido'", () => {
  assert.deepEqual(kongDailyNumbersSchema.parse({ day: "2026-12-29", yesterday: { signUps: 1 }, last7Days: { signUps: 7 }, previous7Days: { signUps: 9 } })!.values.signUps, { yesterday: 1, last7Days: 7, previous7Days: 9 });
  assert.equal(kongDailyNumbersSchema.parse({ day: "2026-12-29", signUps: { yesterday: "3", last7Days: -1 } }), null); assert.equal(kongDailyNumbersSchema.parse({}), null);
});

test("2. somebody who taps before midnight and pays after it does not break the counter", () => {
  assert.deepEqual(badNumbers({ paidOrders: [1, 2, 1], buyTaps: [0, 4, 3] }), []); assert.deepEqual(badNumbers({ paidOrders: [1, 1, 1], buyTaps: [0, 0, 3] }), []); assert.deepEqual(badNumbers({ paidOrders: [1, 3, 1], buyTaps: [0, 0, 3] }), ["medicion:rota"]);
});

test("2. numbers of another day are not read as yesterday, and without a day they are not read", () => {
  assert.deepEqual(readKongNumbers(numbers({ paidOrders: [0, 0, 9] }), "2026-12-30", T0), { state: null, signals: [] });
  assert.equal(kongDailyNumbersSchema.parse({ signUps: { yesterday: 1, last7Days: 7, previous7Days: 9 } }), null);
});

test("2. a number that stays at zero opens after two rounds and closes when it moves again", async () => {
  let sales: [number, number, number] = [0, 0, 9]; const f = round({ read: () => ({ dailyNumbers: numbers({ paidOrders: sales }) }) });
  await f.run(); f.advance(30 * MIN); await f.run(); assert.deepEqual(openKongWatchAlerts(f.state()).map(row => row.id), ["cero:paidOrders"]);
  sales = [1, 1, 9]; f.advance(30 * MIN); await f.run(); f.advance(30 * MIN); await f.run(); assert.equal(openKongWatchAlerts(f.state()).length, 0);
});

// ---- 3. Security pass (every private address here is invented) ----
const page = `<html><div id="root"></div></html>`, SECRET = "ana@example.test", LIST = JSON.stringify([{ path: "/zz/uno", label: "cosas uno" }, { path: "/zz/dos", label: "cosas dos" }, { path: "/zz/bajar/", label: "carpeta inventada", file: true }]);
const DOORS = configuredKongDoors({ KONG_WATCH_PRIVATE_DOORS: LIST }), byPath = (path: string) => DOORS.doors.filter(door => door.path === path), idOf = (path: string) => byPath(path)[0].id;
const kong = (open: Record<string, () => Response> = {}) => { const calls: RequestInit[] = []; return { calls, fetch: (async (url: string, init: RequestInit) => {
  calls.push(init); const path = url.replace("https://kongnightlife.com", ""); if (open[path]) return open[path]();
  return path.startsWith("/zz/") && !path.endsWith("/") ? Response.json({ error: "no" }, { status: 401 }) : new Response(page, { headers: { "content-type": "text/html" } }); }) as unknown as typeof fetch }; };
const probe = (site: { fetch: typeof fetch }, doors = DOORS.doors) => probeKongDoors(doors, { fetch: site.fetch, sleep: async () => undefined });
const of = async (response: () => Response, path = "/zz/uno") => (await probe(kong({ [path]: response }), byPath(path)))[0].verdict;
const html = (body: string, status = 200, headers = {}) => () => new Response(body, { status, headers: { "content-type": "text/html", ...headers } });

test("3. the private addresses come only from the environment; without a good list they are 'no medido' and nothing is printed", async () => {
  assert.equal(DOORS.doors.length, 5); assert.equal(DOORS.privateList, true); const printed: unknown[] = [], real = { log: console.log, error: console.error, warn: console.warn }; Object.assign(console, { log: (...all: unknown[]) => printed.push(all), error: (...all: unknown[]) => printed.push(all), warn: (...all: unknown[]) => printed.push(all) });
  try { for (const raw of [undefined, "", " ", "not json /zz/uno", "{}", "[]", JSON.stringify([{ path: "https://x.test/a", label: "x" }]), JSON.stringify([{ path: "/a?b=c", label: "x" }]), JSON.stringify([{ path: "/a/../b", label: "x" }]), JSON.stringify([{ path: "/a", label: "x" }, { path: "/a", label: "y" }]), JSON.stringify(Array.from({ length: 17 }, (_, index) => ({ path: `/a${index}`, label: "x" })))]) {
    const found = configuredKongDoors({ KONG_WATCH_PRIVATE_DOORS: raw }); assert.deepEqual([found.privateList, found.doors.map(door => door.path)], [false, ["/.env", "/.git/HEAD"]], raw); } } finally { Object.assign(console, real); }
  assert.deepEqual(printed, []); const f = round({ deps: { probeDoors: async doors => doors.map(door => ({ id: door.id, status: 200, verdict: "cerrada" as const })) } }); await f.run();
  assert.match(f.first().reports.at(-1)!.text, /las 2 puertas revisadas están cerradas\. Direcciones privadas: no medido\./); assert.equal(kongWatchView(f.state(), T0)!.privateDoors, false);
});

test("3. closed doors and the empty app page are fine; each is asked once with GET and no session", async () => {
  const site = kong(), results = await probe(site); assert.equal(results.length, 5); assert.ok(results.every(row => row.verdict === "cerrada")); assert.equal(site.calls.length, 5);
  for (const init of site.calls) { assert.equal(init.method, "GET"); assert.equal(init.credentials, "omit"); assert.doesNotMatch(JSON.stringify(init.headers), /cookie|authorization/i); }
});

test("3. data without a session is critical, is looked at twice, and neither the data nor the address is stored", async () => {
  const site = kong({ "/zz/uno": () => Response.json([{ email: SECRET }]), "/.env": () => new Response(`KEY=${SECRET}`), "/.git/HEAD": () => new Response("ref: refs/heads/main"), "/zz/bajar/": html(`<title>Index of ${SECRET}</title>`) }), results = await probe(site), judged = readKongDoors({ ...DOORS, previous: null, results, day: "2026-12-30", now: T0 });
  assert.deepEqual(results.filter(row => row.verdict === "abierta").map(row => row.id), ["env", "git", idOf("/zz/uno"), idOf("/zz/bajar/")]); assert.equal(site.calls.length, 9);
  assert.doesNotMatch(JSON.stringify([results, judged]), new RegExp(`${SECRET}|/zz/`)); assert.ok(judged.signals.filter(row => row.verdict === "bad").every(row => row.severity === "critica"));
  let first = true; assert.equal(await of(() => { const now = first; first = false; return now ? Response.json({ balance: 5 }) : Response.json({}, { status: 401 }); }), "cerrada", "a flicker");
});

test("3. an empty 200 is doubtful, and errors, limits and silence are 'no medida', never 'cerrada'", async () => {
  for (const empty of [[], { items: [], total: null }, { items: [], total: 0 }, { ok: true, message: "hi" }]) assert.equal(await of(() => Response.json(empty)), "dudosa"); assert.equal(await of(() => Response.json({ balance: 5 })), "abierta");
  for (const status of [429, 500, 503]) assert.equal(await of(() => new Response("x", { status })), "no medida"); assert.equal(await of(() => { throw Error("down"); }), "no medida");
});

test("3. inside a list, 'code', 'status', 'limit' or 'message' are somebody's record, not words about the answer", async () => {
  for (const data of [[{ code: "VIP", status: "active", limit: 5 }], [{ message: "help me" }], { items: [{ message: "help me" }], total: 1 }, { total: 1, rows: [{ status: "open" }] }]) assert.equal(await of(() => Response.json(data)), "abierta", JSON.stringify(data));
  assert.equal(await of(() => Response.json({ errors: [{ message: "Unauthorized" }] })), "cerrada");
});

test("3. a door is open only with data in sight and closed only when KONG itself says no", async () => {
  assert.equal(await of(html("<title>Just a moment...</title>")), "no medida"); assert.equal(await of(html("<title>Welcome</title>")), "no medida");
  assert.equal(await of(() => Response.json({ error: "Unauthorized" })), "cerrada"); assert.equal(await of(() => Response.json({ error: "Database busy" })), "no medida");
  assert.equal(await of(html("<title>Attention Required! | Cloudflare</title>", 403)), "no medida"); assert.equal(await of(() => Response.json({}, { status: 403, headers: { "cf-mitigated": "challenge" } })), "no medida"); assert.equal(await of(() => Response.json({}, { status: 403 })), "cerrada");
  const to = (location: string) => () => new Response(null, { status: 302, headers: { location } });
  assert.equal(await of(to("https://elsewhere.test/login")), "no medida"); assert.equal(await of(to("/login?next=x")), "cerrada"); assert.equal(await of(to("/zz/uno/")), "no medida");
  assert.equal(await of(html("<title>Just a moment...</title>"), "/.env"), "no medida"); assert.equal(await of(() => new Response("hello"), "/.env"), "no medida"); assert.equal(await of(() => new Response("hello"), "/.git/HEAD"), "no medida"); assert.equal(await of(html("<p>Hi</p>"), "/zz/bajar/"), "no medida");
  assert.equal(await of(() => Response.json(Array(5000).fill({ email: "x@example.test" }))), "abierta", "longer than what is read");
});

test("3. everything once a day and after a publish; in between only what is not closed", async () => {
  const asked: number[] = []; let open = false, sha = SHA; const f = round({ env: { KONG_WATCH_PRIVATE_DOORS: LIST }, sha: () => sha, deps: { probeDoors: async doors => { asked.push(doors.length); return doors.map(door => ({ id: door.id, status: 401, verdict: open && door.path === "/zz/uno" ? "abierta" as const : "cerrada" as const })); } } });
  await f.run(); f.advance(30 * MIN); await f.run(); sha = SHA2; open = true; f.advance(30 * MIN); await f.run(); assert.deepEqual(asked, [5, 0, 5]);
  assert.deepEqual(openKongWatchAlerts(f.state()).map(row => [row.id, row.severity]), [[`seguridad:${idOf("/zz/uno")}`, "critica"]]);
  open = false; f.advance(30 * MIN); await f.run(); assert.equal(asked.at(-1), 1); assert.equal(openKongWatchAlerts(f.state()).length, 0);
  f.advance(14 * 60 * MIN); await f.run(); assert.equal(asked.at(-1), 5, "next day");
});

// ---- 4. After every publish ----
const BOOT = iso(T0 - 60 * MIN), before = iso(T0 - 120 * MIN), after = iso(T0 - 5 * MIN), commit = (index: number) => index.toString(16).padStart(40, "0");
type Case = [number, Partial<KongPull & { proof: KongProof; reverted: boolean }>];
const pendingOf = (rows: Case[], over: Partial<KongPending> = {}): KongPending => ({ related: true, complete: true, headSha: SHA2, direct: 0, changes: rows.map(([pr, row]) => ({ pr, sha: commit(pr), parent: commit(pr + 1000), reverted: !!row.reverted })), ...over });
const older = readKongRelease({ runningSha: "c".repeat(40), startedAt: iso(T0 - 600 * MIN), watching: true, release: null, pending: pendingOf([]), reason: null, branch: "live", pulls: new Map(), proofs: new Map(), tried: new Set(), asked: new Set(), previous: null, now: T0 - 300 * MIN }).state;
const compare = (rows: Case[], over: Partial<Parameters<typeof readKongRelease>[0]> = {}) => readKongRelease({ runningSha: SHA, startedAt: BOOT, watching: true, release: null, pending: pendingOf(rows), reason: null, branch: "live",
  pulls: new Map(rows.map(([pr, row]) => [pr, { base: row.base ?? "live", mergedAt: row.mergedAt === undefined ? before : row.mergedAt, security: row.security ?? false }])), proofs: new Map(rows.map(([pr, row]) => [pr, row.proof ?? "falta"])), tried: new Set(), asked: new Set(), previous: older, now: T0, ...over });
const verdicts = (out: ReturnType<typeof compare>) => out.signals.map(row => row.verdict);

test("4. a security fix merged before the publish and left out is critical; merged around it or later it is only waiting", () => {
  const out = compare([[11, { security: true }], [12, { security: true }], [15, {}], [16, { mergedAt: after }]]);
  assert.deepEqual(bad(out.signals), ["publicacion:seguridad", "publicacion:fuera"]); assert.equal(out.signals[0].severity, "critica");
  assert.match(out.signals[0].text, /no trae 2 arreglos de seguridad.*#11, #12\. Hay que volver a publicar/); assert.match(out.signals[1].text, /#15\.$/);
  for (const minutes of [-5, -14, 1, 30]) assert.deepEqual(bad(compare([[1, { security: true, mergedAt: iso(Date.parse(BOOT) + minutes * MIN) }]]).signals), ["publicacion:espera"], `${minutes}`);
  assert.deepEqual(verdicts(compare([])), ["ok", "ok", "ok"]);
});

test("4. without proof there is no alarm and no all-clear: reverts, rebased branches, short lists, unrelated versions", () => {
  assert.deepEqual(verdicts(compare([[11, { security: true, reverted: true }]])), ["unknown", "unknown", "unknown"]); assert.deepEqual(verdicts(compare([[11, { security: true, proof: "sin probar" }]])), ["unknown", "unknown", "unknown"]);
  assert.deepEqual(verdicts(compare([[5, { security: true, proof: "dentro" }]])), ["ok", "ok", "ok"], "it runs under another commit");
  const other = compare([[11, { security: true }]], { pending: pendingOf([[11, {}]], { related: false }) }); assert.deepEqual([other.signals.length, other.state!.measured, other.state!.missing.length], [0, false, 0]);
  assert.deepEqual(verdicts(compare([], { pending: pendingOf([], { complete: false }) })), ["unknown", "unknown", "unknown"]);
  const carries = { sha: SHA, startedAt: BOOT, mergedPullRequests: [11] }; assert.deepEqual(verdicts(compare([[11, { security: true }]], { release: carries })), ["unknown", "unknown", "unknown"], "KONG and the files disagree");
  assert.deepEqual(bad(compare([[11, { security: true }]], { release: { ...carries, mergedPullRequests: [900, 901] } }).signals), ["publicacion:seguridad"]); assert.deepEqual(bad(compare([[11, { security: true }]], { release: { ...carries, sha: SHA2 } }).signals), ["publicacion:seguridad"]);
  assert.deepEqual(verdicts(compare([[5, {}]], { pulls: new Map() })), ["unknown", "unknown", "unknown"], "titles not read");
  const none = compare([], { pending: null, reason: "falta indicar qué rama se publica" }); assert.deepEqual([none.signals.length, none.state!.measured], [0, false]);
});

test("4. a step of the branch whose number is of another branch, or was closed without merging, is pending and unproved", () => {
  for (const row of [{ base: "other" }, { mergedAt: null }]) { const out = compare([[70, { security: true, ...row }]]); assert.deepEqual(verdicts(out), ["unknown", "unknown", "unknown"]); assert.deepEqual(out.state!.missing.map(item => [item.pr, item.proof, item.security]), [[70, "sin probar", null]]); assert.ok(out.state!.reason); }
  assert.deepEqual(compare([[70, { base: "other", proof: "dentro" }]]).state!.missing, []);
});

test("4. undoing a security change is not a security fix, in either language", () => {
  for (const title of ["Deshacer Seguridad: x", "Revert \"Seguridad: x\"", "Reversión de Seguridad: x", "Anula seguridad de x", "PR: undo security x", "Rollback security"]) assert.equal(isSecurityChange(title), false, title);
  for (const title of ["Backout: Seguridad x", "Back-out security x", "Backs out security x", "Backing out \"Fix y (security)\"", "Deshace Seguridad: x", "Deshago Seguridad: x", "Se deshizo Seguridad: x", "Rolled back security x"]) { assert.equal(isSecurityChange(title), false, title); assert.equal(isUndo(title), true, title); }
  for (const title of ["Anular sesiones robadas (seguridad)", "Reverse proxy: security headers"]) assert.equal(isSecurityChange(title), true, title);
  assert.equal(isSecurityChange("Deshacer x", ["seguridad"]), false); assert.equal(isSecurityChange("Seguridad: revertir sesiones viejas"), true); assert.equal(isSecurityChange("x", ["security"]), true);
});

test("4. 'it was already merged' needs a publish this watch saw; a restart or a first look does not say when", () => {
  for (const over of [{ previous: null }, { watching: false }]) assert.deepEqual(bad(compare([[11, { security: true }]], over).signals), ["publicacion:espera"]);
  const first = compare([]).state; assert.deepEqual(bad(compare([[8, { mergedAt: after }]], { previous: first, startedAt: iso(T0) }).signals), [], "a restart is not a publish");
});

test("4. the proof compares files: before, after, running and tip", () => {
  const tree = (files: Record<string, string>): KongTree => new Map(Object.entries(files)), parent = tree({ a: "1", b: "1", z: "9" }), merged = tree({ a: "2", b: "2", z: "9" }), prove = (running: KongTree, head: KongTree = merged, reverted = false) => proveKongChange({ parent, merged, running, head }, reverted);
  assert.equal(prove(parent), "falta"); assert.equal(prove(merged), "dentro"); assert.equal(prove(tree({ a: "2", b: "2", z: "0" })), "dentro", "rebased: same files, another history");
  assert.equal(prove(tree({ a: "2", b: "1" })), "sin probar", "only a part"); assert.equal(prove(tree({ a: "3", b: "4" })), "sin probar", "changed since"); assert.equal(prove(parent, parent), "sin probar", "undone at the tip"); assert.equal(prove(parent, merged, true), "sin probar");
});

test("4. the branch is walked step by step: numbers, reverts, direct changes, and what is beyond the first page", async () => {
  const step = (sha: string, parents: string[], message: string) => ({ sha, parents: parents.map(sha => ({ sha })), commit: { message } }); let status = "ahead"; const urls: string[] = [];
  const many = Array.from({ length: 100 }, (_, index) => step(commit(5000 + index), [commit(6000)], "wip"));
  const rows = [step(commit(1), [SHA], "Merge pull request #21 from a/b\n\nx"), step(commit(2), [commit(1), commit(50)], "Merge pull request #22 from a/c\n\ny"), step(commit(50), [SHA], "Merge pull request #70 from other/branch"), step(commit(3), [commit(2)], "Hot fix by hand"), step(SHA2, [commit(3)], `Merge pull request #23 from a/revert-21-b\n\nRevert "x"`)];
  const github = createKongWatchGithub("t", (async (url: string, init: RequestInit) => { urls.push(`${init.method} ${url}`); if (url.includes("/git/ref/")) return Response.json({ object: { sha: SHA2 } }); 
    if (url.includes("/pulls/")) return Response.json({ number: 9, title: "Seguridad evil.test", labels: [], base: { ref: "live" }, merged_at: before }); return Response.json({ status, ahead_by: 105, commits: url.endsWith("page=1") ? many : rows }); }) as unknown as typeof fetch);
  const found = await github.pending(SHA, "live"); assert.deepEqual([found.related, found.complete, found.direct, found.headSha], [true, true, 1, SHA2]);
  assert.deepEqual(found.changes.map(row => [row.pr, row.reverted]), [[23, false], [22, false], [21, true]], "newest first, the one that undoes is not undone, and #70 was merged into another branch");
  status = "diverged"; assert.equal((await github.pending(SHA, "live")).related, false); assert.deepEqual(await github.pull(9), { base: "live", mergedAt: before, security: true });
  assert.ok(urls.every(url => url.startsWith("GET ")));
  assert.ok(isSecurityChange("Seguridad: cerrar códigos")); assert.equal(isSecurityChange("Inseguridades", ["insecurity"]), false);
  // Undone without saying the number: found by its name.
  rows[4] = step(SHA2, [commit(3)], "Merge pull request #24 from a/z\n\nDeshacer Portada con mapa nuevo"); rows[1] = step(commit(2), [commit(1), commit(50)], "Merge pull request #22 from a/c\n\nPortada con mapa nuevo"); status = "ahead";
  assert.deepEqual((await github.pending(SHA, "live")).changes.filter(row => row.pr === 22 || row.pr === 21).map(row => [row.pr, row.reverted]), [[22, true], [21, false]]);
});

test("4. a change whose own title says 'anular' or 'revertir' does not mark itself as undone", async () => {
  const step = (sha: string, parent: string, message: string) => ({ sha, parents: [{ sha: parent }], commit: { message } });
  const rows = [step(commit(1), SHA, "Anular sesiones robadas (seguridad) (#12)"), step(commit(2), commit(1), "Merge pull request #13 from a/b\n\nSeguridad: revertir sesiones viejas (#13)"), step(commit(3), commit(2), "Portada (#14)"), step(SHA2, commit(3), 'Revert "Portada (#14)" (#15)')];
  const github = createKongWatchGithub("t", (async (url: string) => Response.json(url.includes("/git/ref/") ? { object: { sha: SHA2 } } : { status: "ahead", ahead_by: 4, commits: rows })) as unknown as typeof fetch);
  assert.deepEqual((await github.pending(SHA, "live")).changes.map(row => [row.pr, row.reverted]), [[15, false], [14, true], [13, false], [12, false]]);
});

test("4. newer changes that cannot be read, or are of another branch, do not hide an older security fix", async () => {
  for (const kind of ["unreadable", "other branch"]) for (const total of [26, 45]) {
    const real = 101, fake = watchGithub(Array.from({ length: total }, (_, index) => [100 + total - index, 100 + total - index === real ? { security: true } : { base: "other" }] as [number, object])), pull = fake.github.pull; let sha = "c".repeat(40);
    if (kind === "unreadable") fake.github.pull = async pr => { const read = await pull(pr); if (pr !== real) throw Error("no"); return read; };
    const f = round({ sha: () => sha, env: { ...messages, KONG_RELEASE_BRANCH: "live" }, deps: { watchGithub: fake.github } }); await f.run(); sha = SHA; for (let index = 0; index < 12; index++) { const reads = fake.read.length; f.advance(30 * MIN); await f.run(); assert.ok(fake.read.length - reads <= 20); }
    assert.ok(f.sent.some(text => text.includes(`#${real}.`)), `${kind} ${total}`);
  }
});

test("4. a publish between rounds is waited for and checked at once; nothing new keeps the half hour", async () => {
  let sha = SHA, boot = T0 - 86_400_000, answers: boolean[] = [], probes = 0; const waits: number[] = [];
  const f = round({ sha: () => sha, boot: () => boot, deps: { sleep: async ms => { waits.push(ms); }, probeReady: async () => { probes++; const ready = answers.shift() ?? true; return { ready, sha: ready ? sha : null, bootAt: ready ? iso(boot) : null }; } } });
  assert.equal((await f.run()).state, "ran"); f.advance(15 * MIN); assert.equal((await f.run()).state, "not_due"); assert.equal(probes, 1, "the first round has nothing to compare with");
  sha = SHA2; boot = f.now(); answers = [false, false]; f.advance(MIN); assert.equal((await f.run()).state, "ran"); assert.deepEqual(waits, [15_000, 15_000]);
  f.advance(15 * MIN); assert.equal((await f.run()).state, "not_due"); boot = f.now(); f.advance(MIN); assert.equal((await f.run()).state, "ran", "a restart counts too");
  const slept = waits.length; answers = [false, false, false]; f.advance(30 * MIN); assert.equal((await f.run()).state, "ran"); assert.equal(waits.length, slept, "an ordinary round never waits"); assert.equal(answers.length, 3);
  f.deps.probeReady = async () => ({ ready: false, answered: false, sha: null, bootAt: null }); f.advance(5 * MIN); assert.equal((await f.run()).state, "not_due"); assert.equal(waits.length, slept, "KONG down: nothing to wait for");
  f.deps.probeReady = async () => ({ ready: false, answered: true, sha: null, bootAt: null }); f.advance(5 * MIN); assert.equal((await f.run()).state, "not_due", "never ready: the ordinary round will say it");
  const off = round({ env: { KONG_TECH_WATCH_V2: "false" }, deps: { probeReady: async () => { throw Error("must not ask"); } } }); await off.run(); off.advance(MIN); assert.equal((await off.run()).state, "not_due");
});

test("4. only the folders that changed are read, each one once, and a new, a deleted and a moved file are seen", async () => {
  const blob = (path: string, sha: string) => ({ path, sha, type: "blob" }), tree = (path: string, sha: string) => ({ path, sha, type: "tree" }), read: string[] = [];
  const folders: Record<string, object[]> = { P: [tree("server", "s1"), tree("client", "c1"), blob("README", "r1")], M: [tree("server", "s2"), tree("client", "c1"), blob("README", "r1"), tree("new", "n1")], R: [tree("server", "s1"), tree("client", "c9"), blob("README", "r2")], H: [tree("server", "s2"), tree("client", "c9"), tree("new", "n1")],
    s1: [blob("a.ts", "a1"), blob("gone.ts", "g1")], s2: [blob("a.ts", "a2")], n1: [blob("b.ts", "b1")] };
  let cut = ""; const make = () => createKongWatchGithub("t", (async (url: string) => { const id = url.split("/").at(-1)!; read.push(id); return Response.json({ truncated: id === cut, tree: folders[id] }); }) as unknown as typeof fetch), commits = { parent: "P", merged: "M", running: "R", head: "H" };
  const files = await make().files(commits); assert.deepEqual([...files.merged], [["server/a.ts", "a2"], ["new/b.ts", "b1"]]); assert.deepEqual([...files.parent], [["server/a.ts", "a1"], ["server/gone.ts", "g1"]]); assert.deepEqual([...files.running], [["server/a.ts", "a1"], ["server/gone.ts", "g1"]]);
  assert.equal(proveKongChange(files, false), "falta"); assert.deepEqual(read.sort(), ["H", "M", "P", "R", "n1", "s1", "s2"], "client and README are the same before and after: not opened");
  assert.equal(proveKongChange(await make().files({ ...commits, running: "M" }), false), "dentro"); cut = "s2"; await assert.rejects(make().files(commits));
});

const watchGithub = (rows: Array<[number, Partial<KongPull>]>, over: Partial<KongPending> = {}) => { const read: number[] = [], trees: string[] = []; const same = (id: string) => new Map([["a", id]]), github: KongWatchGithub = { pending: async () => pendingOf(rows as Case[], over), pull: async pr => { read.push(pr); return { base: "live", mergedAt: iso(T0 - 48 * 60 * MIN), security: false, ...rows.find(row => row[0] === pr)![1] }; },
  files: async commits => { trees.push(commits.merged); return { parent: same("old"), merged: same("new"), running: same("old"), head: same("new") }; } }; return { github, read, trees }; };

test("4. end to end: a release that left merged changes out", async () => {
  let sha = "c".repeat(40); const fake = watchGithub([[11, { security: true }], [12, { security: true }]]), f = round({ sha: () => sha, env: { KONG_RELEASE_BRANCH: "live" }, deps: { watchGithub: fake.github } });
  await f.run(); assert.deepEqual(openKongWatchAlerts(f.state()).map(row => row.id), [], "waiting needs two looks"); sha = SHA; f.advance(30 * MIN); await f.run();
  const critical = openKongWatchAlerts(f.state()).find(row => row.id === "publicacion:seguridad")!; assert.equal(critical.severity, "critica"); assert.deepEqual(f.state().release!.missing.map(row => [row.pr, row.proof]), [[11, "falta"], [12, "falta"]]);
  const reads = fake.read.length, trees = fake.trees.length; f.advance(30 * MIN); await f.run(); assert.deepEqual([fake.read.length, fake.trees.length], [reads, trees], "what was proved is remembered");
});

test("4. five newer changes that can never be proved do not hide an older security fix, nor do unprovable security ones", async () => {
  for (const [total, secureNoise] of [[6, false], [12, true], [30, false]] as const) {
    const real = 101, rows = Array.from({ length: total }, (_, index) => [100 + total - index, { security: secureNoise || 100 + total - index === real }] as [number, object]), fake = watchGithub(rows), files = fake.github.files; let sha = "c".repeat(40);
    fake.github.files = async commits => { if (commits.merged !== commit(real)) { fake.trees.push(commits.merged); throw Error("too large"); } return files(commits); };
    const f = round({ sha: () => sha, env: { ...messages, KONG_RELEASE_BRANCH: "live" }, deps: { watchGithub: fake.github } }); await f.run(); sha = SHA; for (let index = 0; index < 4; index++) { f.advance(30 * MIN); await f.run(); }
    assert.ok(f.sent.some(text => text.includes(`#${real}.`)), `${total}`); assert.ok(fake.trees.length <= 25, "five proofs in each of the five rounds");
    assert.equal(new Set(fake.trees).size, Math.min(total, 20), "every one gets its turn");
  }
});

test("4. the newest pending changes are the ones read", async () => {
  const fake = watchGithub(Array.from({ length: 30 }, (_, index) => [130 - index, {}] as [number, object])), f = round({ env: { KONG_RELEASE_BRANCH: "live" }, deps: { watchGithub: fake.github } }); await f.run();
  assert.deepEqual([Math.max(...fake.read), Math.min(...fake.read), fake.read.length], [130, 111, 20]); assert.equal(f.state().release!.missing.length, 30); assert.equal(f.state().release!.reason, "hay cambios que no pude comprobar"); assert.deepEqual(fake.trees, [130, 129, 128, 127, 126].map(commit));
});

// ---- 5. Messages, report and base ----
const messages = { KONG_TECH_TEAM_MESSAGES_ENABLED: "true" };
test("5. an open private door is announced even when the day's messages are spent; a second one skips the cooldown, one that flickers does not", async () => {
  let open: string[] = []; const f = round({ env: { ...messages, KONG_WATCH_PRIVATE_DOORS: LIST }, deps: { probeDoors: async doors => doors.map(door => ({ id: door.id, status: 200, verdict: open.includes(door.path) ? "abierta" as const : "cerrada" as const })) } });
  await f.run(); const spent = f.first(); spent.messages = [1, 2, 3].map(index => ({ key: `critico:x${index}:1`, group: `critico:x${index}`, kind: "urgente" as const, state: "sent" as const, claim: `c${index}`, at: iso(f.now()) })); f.store.rows.set(kongTechNamespace("o"), JSON.stringify(spent));
  const again = async (doors: string[]) => { open = doors; const state = f.state(); state.security!.day = "2026-12-29"; f.store.rows.set(kongWatchNamespace("o"), JSON.stringify(state)); f.advance(30 * MIN); await f.run(); return f.sent.length; };
  assert.equal(await again(["/zz/uno"]), 1); assert.match(f.sent[0], /URGENTE: seguridad\n- .*cosas uno/); assert.equal(await again(["/zz/uno"]), 1);
  assert.equal(await again(["/zz/uno", "/zz/dos"]), 2); assert.match(f.sent[1], /cosas dos/); assert.equal(await again(["/zz/dos"]), 2, "one was closed: nothing new to say");
  for (let index = 0; index < 4; index++) { await again([]); assert.equal(await again(["/zz/dos"]), 2); }
});

test("5. doors opening one after another: three immediate messages, one that groups the rest, and then tomorrow", async () => {
  const all = Array.from({ length: 16 }, (_, index) => ({ path: `/zz/p${index}`, label: `cosa ${index}` })); let tick = 0;
  const f = round({ env: { ...messages, KONG_WATCH_PRIVATE_DOORS: JSON.stringify(all) }, sha: () => (tick % 2 ? SHA : SHA2), deps: { probeDoors: async doors => doors.map(door => ({ id: door.id, status: 200, verdict: all.findIndex(row => row.path === door.path) % 16 === tick % 16 && door.path.startsWith("/zz/") ? "abierta" as const : "cerrada" as const })) } });
  const days = new Map<string, number>(); for (; tick < 96; tick++) { const before = f.sent.length; await f.run(); const day = kongTechDay(f.now()); days.set(day, (days.get(day) ?? 0) + f.sent.slice(before).filter(text => /seguridad/.test(text)).length); f.advance(30 * MIN); }
  assert.ok([...days.values()].every(count => count <= 4) && [...days.values()].some(count => count === 4), JSON.stringify([...days])); assert.equal(f.sent.filter(text => /último aviso de seguridad de hoy/.test(text)).length >= 1, true);
});

test("5. a publish without a security fix is one message, without its title; the rest waits for the report", async () => {
  let sha = "c".repeat(40); const f = round({ sha: () => sha, env: { ...messages, KONG_RELEASE_BRANCH: "live" }, deps: { watchGithub: watchGithub([[11, { security: true }]]).github }, read: now => ({ techHealth: health(now, { restartsLastHour: 5 }), dailyNumbers: numbers({ paidOrders: [0, 0, 9] }) }) });
  await f.run(); sha = SHA; for (let index = 0; index < 3; index++) { f.advance(30 * MIN); await f.run(); }
  assert.equal(f.sent.length, 1); assert.match(f.sent[0], /no trae un arreglo de seguridad que ya estaba fusionado: #11\. Hay que volver a publicar/);
  const report = f.first().reports.at(-1)!; assert.equal(report.quiet, false); assert.match(report.text, /compras pagadas, 0 en los últimos 7 días/); assert.match(report.text, /arrancó 5 veces/); assert.match(report.text, /Seguridad: no medido/); assert.match(report.text, /Pantallas en el teléfono: no medido/);
});

test("2b. 'todo está publicado' is never said while something without a number, unproved or unread is pending", async () => {
  const line = async (rows: Array<[number, Partial<KongPull>]>, over: Partial<KongPending> = {}) => { const f = round({ env: { KONG_RELEASE_BRANCH: "live" }, deps: { watchGithub: watchGithub(rows, over).github } }); await f.run(); return kongWatchReport(f.state(), T0).lines.at(-1)!; };
  assert.equal(await line([]), "Todo lo fusionado está publicado."); assert.match(await line([], { direct: 2 }), /^Fusionado y sin publicar: 2 cambios sin número\.$/); assert.match(await line([[7, {}]], { direct: 1 }), /1 cambio \(#7\) y 1 cambio sin número/);
  assert.match(await line([], { complete: false }), /no se sabe\. No está comprobado del todo/); assert.match(await line([], { related: false }), /no medido/);
});

test("5b. an alert that is no longer measured is dated, and stops counting the next day", async () => {
  let measured = true; const f = round({ read: now => ({ techHealth: measured ? health(now, { hour: { errors5xx: 100 } }) : null }) }); await f.run(); f.advance(30 * MIN); await f.run(); measured = false;
  for (let index = 0; index < 4; index++) { f.advance(60 * MIN); await f.run(); }
  const today = kongWatchReport(f.state(), f.now()); assert.equal(today.news, true); assert.match(today.lines.join("\n"), /visto por última vez a las 10:30; después no se pudo medir/); assert.equal(kongWatchNotices(f.state(), [], f.now()).length, 0);
  const tomorrow = kongWatchReport(f.state(), f.now() + 24 * 60 * MIN); assert.equal(tomorrow.news, false); assert.doesNotMatch(tomorrow.lines.join("\n"), /falla por dentro/);
  for (let index = 0; index < 9; index++) { f.advance(24 * 60 * MIN); await f.run(); } assert.match(f.first().reports.at(-1)!.text, /No hay fallos abiertos/); assert.doesNotMatch(f.first().reports.at(-1)!.text, /Avisos de hoy/);
});

test("5b. one good measurement is said as such, not as silence", async () => {
  let errors5xx = 100; const f = round({ read: now => ({ techHealth: health(now, { hour: { errors5xx } }) }) }); await f.run(); f.advance(30 * MIN); await f.run(); errors5xx = 0; f.advance(30 * MIN); await f.run();
  const text = kongWatchReport(f.state(), f.now()).lines.join("\n"); assert.match(text, /visto por última vez a las 10:30; la última vez que se midió salió bien, falta confirmarlo/); assert.doesNotMatch(text, /no se pudo medir/);
});

test("7. with the flag off nothing is asked, read or worded differently", async () => {
  const asked: string[] = [], github = { branchHead: async () => { asked.push("head"); return SHA2; }, changes: async () => { asked.push("changes"); return { count: 1, headSha: SHA2, complete: true, changes: [{ pr: 7, title: "x" }] }; } }, never = async () => { throw Error("must not run"); };
  const f = round({ env: { KONG_TECH_WATCH_V2: "false", KONG_RELEASE_BRANCH: "live" }, deps: { github, probeReady: never, probeDoors: never } }); await f.run();
  assert.deepEqual(asked, ["changes", "head"]); assert.equal([...f.store.rows.keys()].length, 1);
  assert.equal(f.first().flow!.blockers[0].text, "El reparador trabaja sobre una copia antigua del código de KONG, distinta de la publicada; ningún arreglo suyo podría publicarse."); assert.doesNotMatch(f.first().reports.at(-1)!.text, /Seguridad|Errores internos|Pantallas/);
  const spent = f.first(); spent.messages = [1, 2, 3].map(index => ({ key: `critico:x${index}:1`, group: `critico:x${index}`, kind: "urgente" as const, state: "sent" as const, claim: `c${index}`, at: iso(T0) }));
  assert.match(nextKongTechNotice(spent, [{ key: "k", group: "g", text: "t" }], T0)!.text, /salvo que KONG se caiga entero\. El detalle/);
  const on = round({}); on.store.rows.set(kongWatchNamespace("o"), "{}"); await on.run(); assert.match(on.first().reports.at(-1)!.text, /segunda vigilancia falló/);
});

test("5. with the second watch, an outdated base says what it lacks and what to do", async () => {
  const flow = async (env: Record<string, string>, behind: number[], ahead: number[]) => { const fake: KongWatchGithub = { pending: async (from: string) => pendingOf((from === SHA ? ahead : behind).map(pr => [pr, {}]), { complete: behind.length < 3 }), pull: async () => { throw Error("x"); }, files: async () => { throw Error("x"); } };
    const f = round({ env, deps: { github: { branchHead: async () => SHA2, changes: async () => ({ count: 0, headSha: SHA2, complete: true, changes: [] }) }, watchGithub: fake } }); await f.run(); return f.first().flow!.blockers.find(row => /BASE|UNPUBLISHED/.test(row.code))!; };
  assert.match((await flow({}, [1, 2, 3], [])).text, /Cambios ya publicados que le faltan: al menos 3 \(#1, #2, #3\)\..*Falta indicar la rama que se publica \(KONG_RELEASE_BRANCH\) y activar KONG_REPAIR_LANE_V2/);
  const lane = { KONG_REPAIR_LANE_V2: "true", KONG_RELEASE_BRANCH: "live" }, waiting = await flow(lane, [], [7, 8]); assert.equal(waiting.code, "UNPUBLISHED_CHANGES"); assert.match(waiting.text, /Cambios de KONG sin publicar: 2 \(#7, #8\).*Falta que publiques/);
  const wrong = await flow(lane, [4], [7]); assert.equal(wrong.code, "BASE_OUTDATED"); assert.match(wrong.text, /corregir KONG_RELEASE_BRANCH/);
});

// ---- Phone screens ----
const screen = (codes: string[], name = "home") => ({ screen: name, device: "iphone", state: codes.some(code => ["SITE_DOWN", "ADDRESS_NOT_BUILT"].includes(code)) ? "not_measured" : codes.length ? "failed" : "ok", codes, contentMs: 900, overflowPx: 0, pageErrors: 0, failedRequests: 0, blockedSends: 0, attempts: 1 });
const TELL = { previous: [], day: "2026-12-30", nextDay: "2026-12-31", due: null, reportsSent: [] };
const runs = (...rows: string[][]) => JSON.stringify({ version: 1, runs: rows.map((codes, index) => ({ at: iso(T0 - (rows.length - 1 - index) * 180 * MIN), ms: 1000, results: [screen(codes)] })) });

test("phone screens: blank in two runs is critical, one run waits, another failure is minor, old or absent is 'no medido'", () => {
  const of = (raw: string | null, now = T0) => readKongScreens(raw, now, TELL).signals.map(row => [row.verdict, row.severity]);
  assert.deepEqual(of(runs(["BLANK"], ["BLANK"])), [["bad", "critica"]]); assert.deepEqual(of(runs(["BLANK"])), [["unknown", "media"]]); assert.deepEqual(of(runs([], ["BLANK"])), [["unknown", "media"]]); assert.deepEqual(of(runs(["BLANK"], ["SITE_DOWN"], ["BLANK"])), [["bad", "critica"]], "a run that could not look does not count");
  assert.deepEqual(of(runs(["SPINNER"], ["BLANK"])), [["bad", "media"]]); assert.deepEqual(of(runs(["BLANK"], ["BLANK"], [])), [["ok", "media"]]); assert.deepEqual(of(runs(["BLANK"], ["BLANK"], ["SITE_DOWN"])), []);
  for (const raw of [null, "{}", "rubbish"]) assert.deepEqual(readKongScreens(raw, T0, TELL), { state: null, signals: [], gaps: [] }); assert.equal(readKongScreens(runs(["BLANK"], ["BLANK"]), T0 + 8 * 60 * MIN, TELL).state, null);
});

test("phone screens: a run with an address that is not built yet does not hide a blank home, and that gap is told in one report", async () => {
  const both = (at: number) => ({ at: iso(at), ms: 1000, results: [screen(["BLANK"]), screen(["ADDRESS_NOT_BUILT"], "venues")] }), f = round({ env: messages }), key = kongScreensNamespace("o");
  const look = (at: number) => f.store.rows.set(key, JSON.stringify({ version: 1, runs: [both(at - 180 * MIN), both(at)] })); look(f.now()); await f.run();
  assert.equal(f.sent.length, 1); assert.match(f.sent[0], /portada en iPhone: sale en blanco/); assert.match(kongWatchView(f.state(), T0)!.screens!.rows[1].detail, /la app todavía no la tiene/);
  const told = () => f.sent.filter(text => /pantallas que la app todavía no tiene: locales/.test(text)).length;
  for (let index = 0; index < 4 * 48; index++) { f.advance(30 * MIN); look(f.now()); await f.run(); if (kongTechDay(f.now()) === "2026-12-30" && f.sent.length > 1 && !told()) assert.fail("the first report tells it"); }
  assert.equal(told(), 1); assert.equal(f.state().gaps[0].told, true);
});

test("phone screens: a gap found after the day's report waits for the next one, and one that was fixed first is not told", () => {
  const gap = (reportsSent: string[], day = "2026-12-30", previous: Parameters<typeof readKongScreens>[2]["previous"] = [], codes = ["ADDRESS_NOT_BUILT"]) => readKongScreens(JSON.stringify({ version: 1, runs: [{ at: iso(T0), ms: 1, results: [screen(codes, "venues")] }] }), T0, { previous, day, nextDay: "2026-12-31", due: null, reportsSent: reportsSent.map(sent => ({ day: sent, text: kongScreenGapText(["venues"]) })) }).gaps;
  assert.deepEqual(gap(["2026-12-30"]), [{ screen: "venues", day: "2026-12-31", told: false }]); const waiting = [{ screen: "venues" as const, day: "2026-12-29", told: false }];
  assert.deepEqual(gap([], "2026-12-30", waiting), [{ screen: "venues", day: "2026-12-30", told: false }], "that report never went out"); assert.equal(gap(["2026-12-29"], "2026-12-30", waiting)[0].told, true); assert.deepEqual(gap([], "2026-12-30", waiting, []), []);
});

test("phone screens: a gap is told exactly once when the channel comes back after midnight, and also when the runs are already old", async () => {
  for (const stale of [false, true]) {
    let channel = stale; const sent: string[] = [], f = round({ env: messages, deps: { deliver: async text => { if (!channel) return false; sent.push(text); return true; } } }), key = kongScreensNamespace("o");
    const look = () => f.store.rows.set(key, JSON.stringify({ version: 1, runs: [{ at: iso(f.now()), ms: 1000, results: [screen(["ADDRESS_NOT_BUILT"], "venues")] }] })); look();
    // 10:00 Miami. The report is due from 22:00; the channel is back at 01:00, or the phone runs stopped at 10:00.
    for (let index = 0; index < 5 * 48; index++) { if (index === 30) channel = true; if (!stale) look(); await f.run(); f.advance(30 * MIN); }
    assert.equal(sent.filter(text => /todavía no tiene: locales/.test(text)).length, 1, `stale=${stale}`); assert.equal(f.state().gaps[0].told, true);
  }
});

test("phone screens: a gap is told the next day when this watch failed in the round of the report", async () => {
  const f = round({ env: messages }), key = kongScreensNamespace("o"), read = f.store.read; let broken = false;
  f.store.read = async name => { if (broken && name === kongWatchNamespace("o")) throw Error("down"); return read(name); };
  // 10:00 Miami; round 24 is the one of 22:00.
  for (let index = 0; index < 3 * 48; index++) { broken = index === 24; f.store.rows.set(key, JSON.stringify({ version: 1, runs: [{ at: iso(f.now()), ms: 1000, results: [screen(["ADDRESS_NOT_BUILT"], "venues")] }] })); await f.run(); f.advance(30 * MIN); }
  assert.match(f.sent[0], /La segunda vigilancia falló/); assert.equal(f.sent.filter(text => /todavía no tiene: locales/.test(text)).length, 1); assert.match(f.sent[1], /todavía no tiene: locales/);
});

test("phone screens: a report that went out without saying the gap does not count as told", () => {
  const out = readKongScreens(null, T0, { previous: [{ screen: "venues", day: "2026-12-29", told: false }], day: "2026-12-30", nextDay: "2026-12-31", due: null, reportsSent: [{ day: "2026-12-29", text: "KONG · Informe" }] }).gaps; assert.deepEqual(out, [{ screen: "venues", day: "2026-12-30", told: false }]);
});

test("phone screens: the round reads the other row, says it once and closes it", async () => {
  const f = round({ env: messages }), key = kongScreensNamespace("o"); f.store.rows.set(key, runs(["BLANK"], ["BLANK"])); await f.run(); f.advance(30 * MIN); await f.run();
  assert.equal(f.sent.length, 1); assert.match(f.sent[0], /pantallas en blanco\n- Pantalla de portada en iPhone: sale en blanco/); assert.match(f.first().reports.at(-1)!.text, /Pantallas en el teléfono: 1 de 1 fallan/);
  f.store.rows.set(key, runs(["BLANK"], ["BLANK"], [])); f.advance(30 * MIN); await f.run(); assert.equal(openKongWatchAlerts(f.state()).length, 0); assert.equal(f.sent.length, 1);
});

test("the shapes KONG really sends are read (office-health.ts on KONG's side)", () => {
  const view = kongTechHealthSchema.parse({ generatedAt: iso(T0), status: "not_enough_data", lastHour: { measured: false, minutesMeasured: 0, requests: null, errors5xx: null, errorRatePct: null, p95Ms: null }, topRoutes: [], alerts: [], restartsLastHour: 1, dbWaitingMax: null });
  assert.equal(readKongHealth(view, iso(T0 - 86_400_000), T0).state!.measured, false);
  const count = (paidOrders: number | null) => ({ signUps: 3, activeUsers: null, eventViews: 50, buyTaps: 5, paidOrders, guestlistEntries: 4 });
  const daily = kongDailyNumbersSchema.parse({ day: "2026-12-29", timeZone: "America/New_York", generatedAt: iso(T0), yesterday: count(0), last7Days: count(2), previous7Days: count(null) })!.values;
  assert.deepEqual([daily.paidOrders, daily.activeUsers.last7Days], [{ yesterday: 0, last7Days: 2, previous7Days: null }, null]);
  assert.deepEqual(kongReleaseSchema.parse({ sha: SHA, startedAt: BOOT }).mergedPullRequests, []); assert.equal(kongReleaseSchema.parse({ startedAt: BOOT, mergedPullRequests: [64] }).sha, undefined);
  assert.deepEqual(bad(compare([[64, { security: true }]], { release: kongReleaseSchema.parse({ startedAt: BOOT, mergedPullRequests: [64] }) }).signals), ["publicacion:seguridad"], "a list without its version proves nothing");
});
