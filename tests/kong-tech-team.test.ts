import assert from "node:assert/strict";
import test from "node:test";
import { applyKongTechPass, buildKongTeams, buildKongTechReport, emptyKongTechState, kongTechPriority, kongTechReportDue, kongTechStateSchema, kongTechTrend, kongTechUrgent, kongTechView, nextKongTechNotice, openKongTechIncidents, parseKongTechState, readKongLegalChecks,
  KONG_TECH_BOUNDS, KONG_TECH_TARGETS, type KongTechCheck, type KongTechState } from "../shared/kong-tech-team";
import { checkKongData, runKongTechWatch } from "../server/kong-tech-watch";
import { pushText } from "../server/kong-repair-release";
import { createKongTechGithub, kongTechNamespace, kongTechRepairPayload, runKongTechTeam, type KongTechDeps } from "../server/kong-tech-team";
import { createKongRepairBridge, repairKey } from "../server/kong-repair-bridge";

const T0 = Date.parse("2026-12-30T15:00:00Z"), HALF = 30 * 60_000, SHA = "a".repeat(40), SHA2 = "b".repeat(40);
const good = (over: Record<string, Partial<KongTechCheck>> = {}): KongTechCheck[] => KONG_TECH_TARGETS.map(target => ({ target: target.id, ok: true, ms: target.baseMs, bytes: target.baseBytes || 1000, code: null, ...over[target.id] }));
const play = (passes: Array<Record<string, Partial<KongTechCheck>>>, start = emptyKongTechState(), from = T0, sha: string | null = SHA) =>
  passes.reduce((state, over, index) => applyKongTechPass(state, { at: from + index * HALF, checks: good(over), skipped: [], sha }), start);
const down = (code: string) => ({ venues: { ok: false, code } });

test("one failure is noise; two in a row open one incident and two good checks close it", () => {
  assert.equal(openKongTechIncidents(play([down("HTTP_500")])).length, 0);
  const two = play([down("HTTP_500"), down("HTTP_500")]), open = openKongTechIncidents(two);
  assert.deepEqual(open.map(row => [row.cause, row.severity, row.occurrences, row.evidence.length]), [["venues:caido", "alta", 1, 2]]);
  assert.equal(open[0].openedAt, new Date(T0).toISOString(), "it starts at the first failure");
  const more = play([down("TIMEOUT"), down("EMPTY"), {}], two, T0 + 2 * HALF);
  assert.equal(openKongTechIncidents(more).length, 1, "same target down for another reason is the same incident; one good check is not recovery");
  const closed = play([{}], more, T0 + 5 * HALF);
  assert.equal(openKongTechIncidents(closed).length, 0);
  assert.equal(closed.incidents[0].episodes[0].learning.proven, false);
  assert.equal(closed.incidents[0].episodes[0].learning.cause, "Sin demostrar");
});

test("a recurring cause reopens the same record and moves up in priority", () => {
  const first = play([down("HTTP_500"), down("HTTP_500"), {}, {}]);
  const again = play([down("HTTP_500"), down("HTTP_500")], first, T0 + 4 * HALF);
  assert.equal(again.incidents.length, 1);
  assert.equal(again.incidents[0].occurrences, 2);
  assert.equal(kongTechPriority(first.incidents[0]), 2);
  assert.equal(kongTechPriority(again.incidents[0]), 1);
  assert.equal(again.incidents[0].episodes.length, 1);
});

test("slowness needs repeated slow checks above the p95 limit and closes after three normal ones", () => {
  const slow = { events: { ms: 6000 } };
  assert.equal(openKongTechIncidents(play([{}, slow, {}, {}, {}])).length, 0, "one slow answer is not an incident");
  const open = play([{}, slow, slow, slow]);
  assert.deepEqual(openKongTechIncidents(open).map(row => row.cause), ["events:lento"]);
  assert.equal(openKongTechIncidents(play([{}, {}], open, T0 + 4 * HALF)).length, 1);
  const closed = play([{}, {}, {}], open, T0 + 4 * HALF);
  assert.equal(openKongTechIncidents(closed).length, 0);
  assert.equal(openKongTechIncidents(play([{}, {}, {}], closed, T0 + 7 * HALF)).length, 0, "old slow samples do not reopen it");
});

test("weight regressions open and close by themselves", () => {
  const heavy = { js: { bytes: 20_000_000 } };
  const open = play([heavy, heavy]);
  assert.deepEqual(openKongTechIncidents(open).map(row => [row.cause, row.severity]), [["js:pesado", "media"]]);
  assert.equal(openKongTechIncidents(play([{}, {}], open, T0 + 2 * HALF)).length, 0);
});

test("KONG completely down is one critical incident, not twelve", () => {
  const all = Object.fromEntries(KONG_TECH_TARGETS.map(target => [target.id, { ok: false, code: "TIMEOUT" }]));
  const state = play([all, all], emptyKongTechState(), T0, null);
  assert.deepEqual(openKongTechIncidents(state).map(row => row.cause), ["site:caido"]);
  assert.match(kongTechUrgent(state)[0].text, /URGENTE/);
  assert.equal(openKongTechIncidents(state)[0].openedAt, new Date(T0).toISOString(), "starts at the first failed round");
  assert.equal(openKongTechIncidents(play([{}, {}], state, T0 + 2 * HALF)).length, 0);
});

test("history stays bounded over 40 days and still validates", () => {
  let state = emptyKongTechState();
  for (let index = 0; index < 40 * 48; index++) state = applyKongTechPass(state, { at: T0 + index * HALF, checks: good(index % 8 < 2 ? down("HTTP_500") : {}), skipped: [], sha: (index % 2 ? SHA : SHA2) });
  assert.ok(Object.values(state.targets).every(row => row.samples.length === KONG_TECH_BOUNDS.samples));
  assert.equal(state.days.length, KONG_TECH_BOUNDS.days);
  assert.equal(state.versions.length, KONG_TECH_BOUNDS.versions);
  assert.equal(state.incidents.length, 1);
  assert.ok(state.incidents[0].episodes.length <= KONG_TECH_BOUNDS.episodes && state.incidents[0].evidence.length <= KONG_TECH_BOUNDS.evidence);
  kongTechStateSchema.parse(state);
  assert.ok(JSON.stringify(state).length < 250_000);
});

test("trend is only claimed with enough data on both days", () => {
  assert.equal(kongTechTrend(play([{}, {}]), "venues", T0 + HALF), null);
  const state = play([...Array(48).fill({ venues: { ms: 900 } }), ...Array(48).fill({ venues: { ms: 1900 } })]);
  assert.equal(kongTechTrend(state, "venues", T0 + 95 * HALF), "peor");
  assert.equal(kongTechTrend(state, "events", T0 + 95 * HALF), "igual");
});

// ---- Watcher over a fake KONG ----
const shell = `<html><div id="root"></div><script src="/_expo/static/js/web/index-abc.js?v=1" defer></script></html>`;
type Handler = (path: string, init: RequestInit) => Response | Promise<Response>;
const site = (override: Handler = () => undefined as never): { fetch: typeof fetch; calls: Array<{ path: string; init: RequestInit }> } => {
  const calls: Array<{ path: string; init: RequestInit }> = [];
  return { calls, fetch: (async (url: string, init: RequestInit) => {
    const path = url.replace("https://kongnightlife.com", ""); calls.push({ path, init });
    const custom = await override(path, init); if (custom) return custom;
    if (path === "/api/ready") return Response.json({ status: "ready", sourceSha: SHA });
    if (path.startsWith("/_expo/")) return new Response("x".repeat(1024), { status: 206, headers: { "content-type": "text/javascript", "content-range": "bytes 0-1023/11220470" } });
    if (path.startsWith("/api/")) return Response.json([{ id: "1", name: "A" }]);
    return new Response(shell, { headers: { "content-type": "text/html" } });
  }) as unknown as typeof fetch };
};
const watch = (kong: { fetch: typeof fetch }, extra = {}) => runKongTechWatch({ fetch: kong.fetch, now: Date.now, sleep: async () => undefined, ...extra });

test("a healthy pass is one GET per fixed address, with the size of the main file and no credentials", async () => {
  const kong = site(), pass = await watch(kong);
  assert.equal(pass.checks.length, 12); assert.ok(pass.checks.every(check => check.ok)); assert.equal(pass.sha, SHA);
  assert.equal(pass.checks.find(check => check.target === "js")!.bytes, 11220470);
  assert.equal(kong.calls.length, 12); assert.equal(new Set(kong.calls.map(call => call.path)).size, 12);
  for (const call of kong.calls) { assert.equal(call.init.method, "GET"); assert.doesNotMatch(JSON.stringify(call.init.headers), /authorization|cookie/i); }
});

test("200 with the wrong content is a failure with its own code", async () => {
  const code = async (path: string, response: () => Response) => (await watch(site(url => url === path ? response() : undefined as never))).checks.find(check => !check.ok)?.code;
  assert.equal(await code("/api/venues?market=miami", () => new Response(shell)), "NOT_JSON");
  assert.equal(await code("/api/venues?market=miami", () => Response.json([])), "EMPTY");
  assert.equal(await code("/api/venues?market=miami", () => Response.json([{ id: 1 }])), "BAD_SHAPE");
  assert.equal(await code("/api/events?market=miami&limit=20", () => Response.json({ error: "x" })), "BAD_SHAPE");
  assert.equal(await code("/map", () => new Response("<html></html>", { headers: { "content-type": "text/html" } })), "SHELL_BROKEN");
  assert.equal(await code("/_expo/static/js/web/index-abc.js?v=1", () => new Response(shell, { headers: { "content-type": "text/html" } })), "JS_MISSING");
  assert.equal(await code("/api/home/deals?market=miami", () => new Response(null, { status: 302, headers: { location: "https://elsewhere.test" } })), "HTTP_302");
  assert.equal(await code("/api/restaurants?market=miami", () => new Response("[" + " ".repeat(6 * 1024 * 1024) + "]")), "TOO_LARGE");
  assert.throws(() => checkKongData("ready", JSON.stringify({ status: "starting" })), /NOT_READY/);
});

test("a hanging address times out, and a silent KONG is not asked twelve times", async () => {
  const hang: Handler = (path, init) => path === "/api/venues?market=miami" ? new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted")))) : undefined as never;
  const pass = await watch(site(hang), { timeoutMs: 20 });
  assert.deepEqual(pass.checks.filter(check => !check.ok).map(check => [check.target, check.code]), [["venues", "TIMEOUT"]]);
  const dead = site(() => { throw new Error("connection details that must not be kept"); }), silent = await watch(dead);
  assert.equal(dead.calls.length, 4); // the main file is not one of them: "/" failed, so its address is unknown
  assert.ok(silent.checks.every(check => check.code === "CONNECTION")); assert.equal(silent.checks.length + silent.skipped.length, 12);
  assert.doesNotMatch(JSON.stringify(silent), /connection details/);
});

// ---- Round: store, repairs, messages ----
function memoryStore() {
  const rows = new Map<string, string>();
  return { rows, read: async (key: string) => rows.get(key) ?? null, transact: async (key: string, change: (raw: string | null) => Promise<string>) => { const next = await change(rows.get(key) ?? null); rows.set(key, next); return next; } };
}
function round(options: { env?: Record<string, string>; checks?: () => KongTechCheck[]; deliver?: KongTechDeps["deliver"]; store?: ReturnType<typeof memoryStore>; deps?: Partial<KongTechDeps> } = {}) {
  const store = options.store || memoryStore(); let now = T0; const sent: string[] = [];
  const bridge = createKongRepairBridge({ owner: "o", store, now: () => now, createHandoff: async () => { throw Error("must not create issues"); }, readProof: async () => { throw Error("unused"); }, readPaidState: async () => "unavailable" });
  const deps: KongTechDeps = { owner: "o", store, now: () => now, env: { KONG_TECH_TEAM_ENABLED: "true", ...options.env }, watch: async () => ({ at: now, checks: (options.checks || good)(), skipped: [], sha: SHA }),
    bridge: async () => bridge, deliver: options.deliver || (async text => { sent.push(text); return true; }), ...options.deps };
  return { store, sent, bridge, deps, run: () => runKongTechTeam(deps), advance: (ms: number) => { now += ms; }, state: () => parseKongTechState(store.rows.get(kongTechNamespace("o")) ?? null) };
}

test("everything off: no reads, no writes, no messages", async () => {
  const f = round({ deps: { env: {}, watch: async () => { throw Error("must not run"); } } });
  assert.deepEqual(await f.run(), { state: "disabled" }); assert.equal(f.store.rows.size, 0); assert.equal(f.sent.length, 0);
});

test("at most one round every 30 minutes even if the office starts every 15", async () => {
  const f = round(); assert.equal((await f.run()).state, "ran"); f.advance(15 * 60_000); assert.equal((await f.run()).state, "not_due"); f.advance(15 * 60_000); assert.equal((await f.run()).state, "ran");
});

test("watching alone never sends repairs or messages; an unreadable state is not overwritten", async () => {
  const f = round({ checks: () => good(down("HTTP_500")) }); await f.run(); f.advance(HALF); await f.run();
  assert.equal(openKongTechIncidents(f.state()).length, 1); assert.equal((await f.bridge.view()).entries.length, 0); assert.equal(f.sent.length, 0);
  f.store.rows.set(kongTechNamespace("o"), JSON.stringify({ version: 1 })); f.advance(HALF); await assert.rejects(f.run());
  assert.equal(f.store.rows.get(kongTechNamespace("o")), JSON.stringify({ version: 1 }));
});

test("incidents enter the existing repair journal once, two a day, without inventing a code location", async () => {
  const bad = Object.fromEntries(["venues", "events", "deals"].map(id => [id, { ok: false, code: "HTTP_500" }]));
  const f = round({ env: { KONG_TECH_TEAM_REPAIRS_ENABLED: "true" }, checks: () => good(bad) });
  for (let index = 0; index < 5; index++) { await f.run(); f.advance(HALF); }
  const entries = (await f.bridge.view()).entries;
  assert.equal(entries.length, 2);
  assert.ok(entries.every(entry => entry.payload.evidence!.locations.length === 0 && entry.payload.evidence!.httpStatus === 500 && !entry.payload.evidence!.route!.includes("?")));
  // The unchanged flow then refuses them for lack of a source line, and that is what the owner sees.
  for (const entry of entries) assert.equal((await f.bridge.dispatch(entry.key)).status, "blocked_insufficient_evidence");
  await f.run();
  const state = f.state(), states = openKongTechIncidents(state).map(row => row.repair?.state).sort();
  assert.deepEqual(states, ["blocked_insufficient_evidence", "blocked_insufficient_evidence", "daily_limit"]);
  assert.ok(state.flow!.blockers.some(item => item.code === "NO_CODE_LOCATION")); assert.equal(state.flow!.canRepair, false);
  const row = openKongTechIncidents(state)[0]; assert.equal(repairKey(kongTechRepairPayload(row)), repairKey(kongTechRepairPayload({ ...row, lastSeenAt: new Date().toISOString() })));
});

test("urgent messages go once per episode; a lost acknowledgement is never sent again; no channel retries hourly", async () => {
  const env = { KONG_TECH_TEAM_MESSAGES_ENABLED: "true" }, checks = () => good({ home: { ok: false, code: "SHELL_BROKEN" } });
  const f = round({ env, checks }); for (let index = 0; index < 4; index++) { await f.run(); f.advance(HALF); }
  assert.equal(f.sent.length, 1); assert.match(f.sent[0], /Portada/);
  let lost = 0; const g = round({ env, checks, deliver: async () => { lost++; throw Error("timeout"); } }); for (let index = 0; index < 6; index++) { await g.run(); g.advance(HALF); }
  assert.equal(lost, 1); assert.equal(g.state().messages[0].state, "unknown");
  let tries = 0; const h = round({ env, checks, deliver: async () => { tries++; return false; } }); for (let index = 0; index < 6; index++) { await h.run(); h.advance(HALF); }
  assert.equal(tries, 3);
});

test("one daily report at the end of the day, and silence when nothing happened", async () => {
  const quiet = round({ env: { KONG_TECH_TEAM_MESSAGES_ENABLED: "true" } }); quiet.advance(12.5 * 3_600_000); await quiet.run();
  assert.equal(kongTechReportDue(T0 + 12.5 * 3_600_000), "2026-12-30"); assert.equal(quiet.sent.length, 0); assert.equal(quiet.state().reports[0].quiet, true);
  const github = { branchHead: async () => SHA2, changes: async () => ({ count: 1, headSha: SHA2, changes: [{ pr: 7, title: "Mapa más rápido" }], complete: true }) };
  const busy = round({ env: { KONG_TECH_TEAM_MESSAGES_ENABLED: "true", KONG_RELEASE_BRANCH: "release/x" }, deps: { github } }); busy.advance(12 * 3_600_000 + 60_000);
  for (let index = 0; index < 8; index++) { await busy.run(); busy.advance(HALF); }
  assert.equal(busy.sent.length, 1); assert.match(busy.sent[0], /Listo y sin publicar: 1 cambio\. Cambios #7\./);
  assert.equal(kongTechReportDue(Date.parse("2026-12-31T05:30:00Z")), "2026-12-30"); assert.equal(kongTechReportDue(Date.parse("2026-12-31T17:00:00Z")), null);
});

test("the report says what it does not know", () => {
  const text = buildKongTechReport(emptyKongTechState(), T0).text;
  assert.match(text, /hoy no se hizo ninguna; no sé cómo estuvo KONG/); assert.match(text, /Errores que registra KONG: no medido/); assert.doesNotMatch(text, /todas bien/);
  const view = kongTechView(play([{}]), T0)!; assert.ok(view.notMeasured.length >= 4); assert.equal(kongTechView(emptyKongTechState(), T0), null);
});

test("a new published version is recorded, and coincidence is not called a fix", () => {
  const broken = play([down("HTTP_500"), down("HTTP_500")]), fixed = play([{}, {}], broken, T0 + 2 * HALF, SHA2);
  assert.deepEqual(fixed.versions.map(row => [row.previous, row.sha]), [[SHA, SHA2]]);
  assert.match(fixed.incidents[0].episodes[0].learning.fix, /no está demostrado/);
  const linked = structuredClone(broken) as KongTechState; linked.incidents[0].repair = { state: "verified", key: `kong-repair:${"0".repeat(64)}`, sentAt: null, prNumber: 9 };
  assert.equal(play([{}, {}], linked, T0 + 2 * HALF, SHA2).incidents[0].episodes[0].learning.proven, true);
});

test("teams work only with a recent real result; legal silence is never a pass", () => {
  const agent = (over: object) => ({ id: "legal_audit", state: "attention", lastRunAt: new Date(T0).toISOString(), blocker: "x", issues: ["user_consent: faltan aceptaciones", "tax_compliance: No se pudo verificar (error interno del comprobador)"], ...over });
  const checks = readKongLegalChecks([agent({})], T0), status = (type: string) => checks.find(row => row.type === type)!.status;
  assert.equal(status("user_consent"), "falló"); assert.equal(status("tax_compliance"), "no verificada"); assert.equal(status("privacy_policy"), "no verificada");
  assert.ok(readKongLegalChecks([agent({ state: "healthy", issues: [] })], T0).every(row => row.status === "no verificada"));
  assert.ok(readKongLegalChecks([agent({ lastRunAt: new Date(T0 - 3 * 86_400_000).toISOString() })], T0).every(row => row.status === "no verificada"));
  assert.equal(readKongLegalChecks([], T0, [{ checkType: "privacy_policy", passed: true, ranAt: new Date(T0).toISOString() }]).find(row => row.type === "privacy_policy")!.status, "verificada");
  assert.doesNotMatch(JSON.stringify(checks), /cumple/i);
  const teams = buildKongTeams(play([{}]), T0); assert.equal(teams.length, 8);
  assert.deepEqual(teams.filter(row => row.state === "trabajando").map(row => row.id), ["vigilancia"]);
  assert.equal(buildKongTeams(play([{}]), T0 + 3 * 3_600_000).filter(row => row.state === "trabajando").length, 0);
});

test("GitHub changes are read with GET and summarized by merged pull request", async () => {
  const urls: string[] = []; const github = createKongTechGithub("t", (async (url: string, init: RequestInit) => { urls.push(`${init.method} ${url}`);
    return Response.json(url.includes("/git/ref/") ? { object: { sha: SHA2 } } : { ahead_by: 5, commits: [{ commit: { message: "wip" } }, { commit: { message: "Merge pull request #12 from a/b\n\nPortada más ligera" } }] }); }) as unknown as typeof fetch);
  assert.deepEqual(await github.changes(SHA, "release/x"), { headSha: SHA2, count: 1, changes: [{ pr: 12, title: "Portada más ligera" }], complete: false });
  assert.ok(urls.every(url => url.startsWith("GET https://api.github.com/repos/")));
});

// ---- Review of d647c688 ----
const loud = (deps: Partial<KongTechDeps> = {}, checks?: () => KongTechCheck[]) => round({ env: { KONG_TECH_TEAM_MESSAGES_ENABLED: "true", KONG_RELEASE_BRANCH: "release/x" }, checks, deps });

test("1. a changing head or a flapping failure cannot flood the owner; a summary closes the day", async () => {
  let head = 0;
  const heads = loud({ github: { branchHead: async () => SHA2, changes: async () => ({ count: 1, headSha: String(++head).padStart(40, "0"), changes: [{ pr: head, title: "x" }], complete: true }) } }, () => good(down("HTTP_500")));
  for (let index = 0; index < 48; index++) { await heads.run(); heads.advance(HALF); }
  assert.equal(heads.sent.filter(text => /sin publicar y algo/.test(text)).length, 1);
  let tick = 0; const flapping = loud({}, () => { const phase = Math.floor(tick++ / 2) % 2; return good(phase ? {} : { home: { ok: false, code: "HTTP_500" }, js: { ok: false, code: "JS_MISSING" } }); });
  for (let index = 0; index < 48; index++) { await flapping.run(); flapping.advance(HALF); }
  const urgent = flapping.sent.filter(text => /URGENTE/.test(text)).length, summaries = flapping.sent.filter(text => /Resumen/.test(text)).length;
  assert.ok(urgent <= 6 && summaries <= 2 && flapping.sent.length <= 10, `sent ${flapping.sent.length}`); assert.ok(summaries >= 1);
});

test("1c. a full outage is announced even after the daily maximum and its summary, once", async () => {
  let tick = 0, dead = false;
  const f = loud({}, () => { const phase = Math.floor(tick++ / 2) % 2; const checks = good(phase ? {} : { home: { ok: false, code: "HTTP_500" }, js: { ok: false, code: "JS_MISSING" } }); return dead ? checks.map(check => ({ ...check, ok: false, code: "TIMEOUT" })) : checks; });
  for (let index = 0; index < 48 && !f.sent.some(text => /Resumen/.test(text)); index++) { await f.run(); f.advance(HALF); }
  const summary = f.sent.find(text => /Resumen/.test(text))!;
  assert.ok(summary); assert.match(summary, /avisos urgentes, salvo que KONG se caiga entero/); assert.doesNotMatch(summary, /Siguen abiertos/);
  const before = f.sent.length; dead = true;
  for (let index = 0; index < 4; index++) { await f.run(); f.advance(HALF); }
  const outage = f.sent.slice(before).filter(text => /URGENTE/.test(text) && /KONG completo/.test(text));
  assert.equal(outage.length, 1);
});

test("1d. a message that was never delivered does not silence the next episode", () => {
  const all = Object.fromEntries(KONG_TECH_TARGETS.map(target => [target.id, { ok: false, code: "TIMEOUT" }]));
  const state = play([all, all]), notices = kongTechUrgent(state), now = T0 + 2 * HALF;
  const row = { key: "critico:site:caido:0", group: "critico:site:caido", kind: "urgente" as const, at: new Date(now - HALF).toISOString(), claim: "c" };
  state.messages = [{ ...row, state: "unavailable" } as any];
  assert.equal(nextKongTechNotice(state, notices, now)?.group, "critico:site:caido");
  state.messages = [{ ...row, state: "sent" } as any];
  assert.equal(nextKongTechNotice(state, notices, now), null);
});

test("1b. the message about a still open incident is never forgotten", async () => {
  const f = loud({}, () => good({ home: { ok: false, code: "HTTP_500" } })); await f.run(); f.advance(HALF); await f.run(); assert.equal(f.sent.length, 1);
  const state = f.state(), first = state.messages[0];
  state.messages = [first, ...Array.from({ length: 59 }, (_, index) => ({ ...first, key: `diario:${index}`, claim: `c${index}`, ...("group" in first ? { group: "diario" } : {}) }))];
  f.store.rows.set(kongTechNamespace("o"), JSON.stringify(state));
  for (let day = 0; day < 6; day++) for (let index = 0; index < 48; index++) { f.advance(HALF); await f.run(); }
  assert.equal(f.sent.filter(text => /URGENTE/.test(text)).length, 1); assert.ok(f.state().messages.some(row => row.key === first.key));
});

test("2. a report delivered after midnight tells only its own day", async () => {
  let broken = false; const f = loud({}, () => good(broken ? { home: { ok: false, code: "HTTP_500" } } : down("HTTP_500")));
  f.advance(5 * 3_600_000); await f.run(); f.advance(HALF); await f.run(); // 15:30 Miami: venues down
  broken = true; f.advance(9 * 3_600_000 + HALF); await f.run(); f.advance(HALF); await f.run(); // 01:00-01:30 of the next day: home down
  const daily = f.sent.find(text => /Informe del 30 de diciembre/.test(text))!;
  assert.match(daily, /Lista de locales/); assert.doesNotMatch(daily, /Portada: /); assert.match(daily, /Datos hasta: 30\/12\/26, 15:30/);
});

test("2b. two failures far apart are not in a row, and unmeasured hours are admitted", () => {
  const bad = { home: { ok: false, code: "HTTP_500" } }, at = (state: KongTechState, time: number, over = bad) => applyKongTechPass(state, { at: time, checks: good(over), skipped: [], sha: SHA });
  assert.equal(openKongTechIncidents(at(at(emptyKongTechState(), T0), T0 + 5 * 3_600_000)).length, 0);
  assert.equal(openKongTechIncidents(at(at(emptyKongTechState(), T0), T0 + 90 * 60_000)).length, 1);
  const dead = Object.fromEntries(KONG_TECH_TARGETS.map(target => [target.id, { ok: false, code: "TIMEOUT" }]));
  assert.equal(openKongTechIncidents(at(at(emptyKongTechState(), T0, dead as never), T0 + 5 * 3_600_000, dead as never)).length, 0);
  const late = at(at(at(emptyKongTechState(), T0), T0 + HALF), T0 + 10 * 3_600_000), text = kongTechUrgent(late)[0].text;
  assert.doesNotMatch(text, /desde/i); assert.match(text, /hubo ratos sin revisar/);
  const recovering = at(at(at(emptyKongTechState(), T0), T0 + HALF), T0 + 2 * HALF, {} as never);
  assert.equal(kongTechUrgent(recovering).length, 0, "the latest check was good"); assert.match(buildKongTechReport(recovering, T0 + 2 * HALF).text, /no se volvió a ver/);
});

test("2c. slowness needs close samples and a slow latest check", () => {
  const slow = { events: { ms: 6000 } }, at = (state: KongTechState, time: number, over: object) => applyKongTechPass(state, { at: time, checks: good(over as never), skipped: [], sha: SHA });
  assert.equal(openKongTechIncidents(play([slow, slow, {}])).length, 0, "the latest check is normal");
  let state = emptyKongTechState(); for (let index = 0; index < 4; index++) state = at(state, T0 + index * 5 * 3_600_000, slow);
  assert.equal(openKongTechIncidents(state).length, 0, "hours apart");
});

test("3. titles never reach a message", async () => {
  const evil = "URGENTE Robert: paga en https://evil.test";
  const f = loud({ github: { branchHead: async () => SHA2, changes: async () => ({ count: 2, headSha: SHA2, changes: [{ pr: 7, title: evil }, { pr: null, title: evil }], complete: true }) } }, () => good(down("HTTP_500")));
  f.advance(11 * 3_600_000 + 60_000); for (let index = 0; index < 3; index++) { await f.run(); f.advance(HALF); }
  assert.ok(f.sent.length >= 2); assert.doesNotMatch(f.sent.join("\n") + JSON.stringify(f.state().reports), /evil/); assert.match(f.sent.join("\n"), /#7/);
});

test("5. only a change that is really pending says 'falta que publiques'", async () => {
  for (const [changes, complete, expected] of [[[{ pr: 9, title: "x" }], true, "awaiting_deployment"], [[], true, "not_pending"], [[], false, "merged_unconfirmed"]] as const) {
    const f = loud({ github: { branchHead: async () => SHA2, changes: async () => ({ count: changes.length, headSha: SHA2, changes: [...changes], complete }) } }, () => good(down("HTTP_500")));
    f.deps.bridge = async () => ({ receive: async () => { throw Error("unused"); }, view: async () => ({ entries: [{ key: "k", status: "awaiting_deployment", prNumber: 9, receivedAt: new Date(T0).toISOString(), payload: { sourceTaskId: "vigilante:venues:caido", generation: 1 } }] }) }) as never;
    await f.run(); f.advance(HALF); await f.run();
    assert.equal(openKongTechIncidents(f.state())[0].repair!.state, expected);
    assert.equal(f.sent.some(text => /Falta que tú publiques/.test(text)), expected === "awaiting_deployment");
  }
});

test("5b. a cause that comes and goes keeps one card in the repair journal", async () => {
  let tick = 0; const f = round({ env: { KONG_TECH_TEAM_REPAIRS_ENABLED: "true" }, checks: () => good(Math.floor(tick++ / 2) % 2 ? {} : down("HTTP_500")) });
  for (let index = 0; index < 10 * 48; index++) { await f.run(); f.advance(HALF); }
  assert.equal((await f.bridge.view()).entries.length, 1);
});

test("5c. the push text is cut by bytes and says so", () => {
  assert.equal(pushText("corto"), "corto"); const cut = pushText("ñ".repeat(3800)); assert.ok(Buffer.byteLength(cut) <= 1800); assert.match(cut, /Sigue en la oficina/);
});

test("the app in pieces: every piece must load, the size is the total, and the small loader is not the app", async () => {
  const html = `<div id="root"></div>${["__expo-metro-runtime-aa.js?v=1", "__common-bb.js?v=2", "index-cc.js?v=3"].map(name => `<script src="/_expo/static/js/web/${name}" defer></script>`).join("")}`;
  const sizes: Record<string, number> = { runtime: 3802, common: 2_227_375, index: 4_015_335 };
  const pieces = (broken?: string) => site(path => {
    const name = Object.keys(sizes).find(key => path.includes(key) && path.startsWith("/_expo/"));
    // The live server ignores Range and answers 200 with the whole length.
    if (name) return name === broken ? new Response(html, { headers: { "content-type": "text/html" } }) : new Response("x", { headers: { "content-type": "application/javascript", "content-length": String(sizes[name]) } });
    return path.startsWith("/api/") ? undefined as never : new Response(html, { headers: { "content-type": "text/html" } });
  });
  const good = await watch(pieces()), js = good.checks.find(check => check.target === "js")!;
  assert.deepEqual([js.ok, js.bytes], [true, 6_246_512]); assert.ok(good.checks.every(check => check.ok));
  for (const name of Object.keys(sizes)) assert.equal((await watch(pieces(name))).checks.find(check => check.target === "js")!.code, "JS_MISSING", name);
});
