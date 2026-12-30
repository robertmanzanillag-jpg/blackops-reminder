import assert from "node:assert/strict";
import test from "node:test";
import { kongPublishLines, plainKongTitle, readKongChecks, type KongPublishCheck } from "../shared/kong-publish-report";
import { KONG_LIST_INCOMPLETE, type KongReleaseState } from "../shared/kong-watch-release";
import { emptyKongTechState, kongNightlyReportArrives, kongTechDay, kongTechReportDue, parseKongTechState, KONG_TECH_TARGETS, type KongTechCheck } from "../shared/kong-tech-team";
import { createKongWatchGithub, type KongWatchGithub } from "../server/kong-watch-github";
import { readKongPublishChecks } from "../server/kong-publish-checks";
import { nightlyReportArrives } from "../server/kong-repair-release";
import { kongTechNamespace, runKongTechTeam, type KongTechDeps } from "../server/kong-tech-team";

const NOW = Date.parse("2026-12-31T03:05:00Z"), iso = (at: number) => new Date(at).toISOString(), SHA = "a".repeat(40), TIP = "b".repeat(40); // 22:05 in Miami
const run = (name: string, conclusion: string | null = "success", status = "completed") => ({ name, status, conclusion }), three = ["one", "two", "three"].map(name => run(name));
const release = (prs: number[], over: Partial<KongReleaseState> = {}): KongReleaseState => ({ checkedAt: iso(NOW), sha: SHA, publishedAt: null, measured: true, reason: null, inside: [], more: 0, direct: 0, missing: prs.map(pr => ({ pr, mergedAt: iso(NOW), security: false, before: null, proof: "falta" as const, tries: 0, reads: 0 })), ...over });
const lines = (state: KongReleaseState | null, checks: Array<[number, KongPublishCheck]> | null = [], over: { failed?: boolean; approvals?: number[] } = {}) => kongPublishLines({ release: state, failed: false, now: NOW, checks: checks && new Map(checks), approvals: [], ...over });
const ok = (title: string): KongPublishCheck => ({ title, result: "ok" });

test("a change is ready only with three different tests, all ended in success", () => {
  assert.equal(readKongChecks(three, 3), "ok"); assert.equal(readKongChecks([], 0), "few"); assert.equal(readKongChecks(three.slice(0, 2), 2), "few"); assert.equal(readKongChecks([three[0], three[0], three[1]], 3), "few", "the same test twice is one");
  assert.equal(readKongChecks([...three.slice(0, 2), run("three", "skipped")], 3), "skipped"); assert.equal(readKongChecks([...three.slice(0, 2), run("three", "cancelled")], 3), "cancelled"); assert.equal(readKongChecks([...three.slice(0, 2), run("three", null, "queued")], 3), "pending");
  for (const conclusion of ["failure", "timed_out", "neutral", null]) assert.equal(readKongChecks([...three, run("four", conclusion)], 4), "failed", `${conclusion}`); assert.equal(readKongChecks(three, 120), "unread", "a list that was cut");
});

test("the first line says ready, nothing new, or not yet and why", () => {
  assert.deepEqual(lines(release([])), ["KONG: nada nuevo que publicar"]);
  const ready = lines(release([8, 7]), [[8, ok("Mapa más rápido")], [7, ok("Botón de compra")]]); assert.equal(ready[0], "KONG: listo para publicar (2 cambios)"); assert.deepEqual(ready.slice(1, 4), ["Lo que cambia:", "- Mapa más rápido (#8)", "- Botón de compra (#7)"]); assert.match(ready.at(-1)!, /por separado.*madrugada/);
  const mixed = lines(release([8, 7]), [[8, ok("Mapa")], [7, { title: "Pagos", result: "skipped" }]]); assert.equal(mixed[0], "KONG: todavía NO publiques: 1 de 2 cambios no está listo."); assert.ok(mixed.includes("- Pagos (#7): una prueba se saltó.")); assert.doesNotMatch(mixed.join("\n"), /madrugada/); assert.match(mixed.at(-1)!, /salen todos juntos/);
  assert.match(lines(release([9]))[0], /NO publiques: 1 de 1 cambio no está listo/); assert.match(lines(release([9]))[2], /Cambio sin nombre \(#9\): no pude leer sus pruebas/);
  for (const state of [release([8], { direct: 2 }), release([8], { more: 2 })]) assert.match(lines(state, [[8, ok("x")]])[0], /NO publiques: no pude comprobar las pruebas de 2 cambios/);
  assert.match(lines(release([8], { reason: KONG_LIST_INCOMPLETE }), [[8, ok("x")]])[0], /NO publiques: la lista de cambios está incompleta/); assert.match(lines(release([], { reason: KONG_LIST_INCOMPLETE }))[0], /NO publiques/);
});

test("what was not measured in this round is never told as ready or as nothing new", () => {
  assert.match(lines(null)[0], /NO publiques: no pude comprobar/); assert.match(lines(release([], { measured: false, reason: "GitHub no respondió" }))[0], /NO publiques.*GitHub no respondió/);
  assert.match(lines(release([], { checkedAt: iso(NOW - 3_600_000) }))[0], /NO publiques/, "an older look"); assert.match(lines(release([]), [], { failed: true })[0], /NO publiques: la revisión falló/);
  assert.match(lines(release([8]), null)[0], /1 cambio sin publicar\. Sus pruebas se revisan a las 10/); assert.match(lines(release([8]), [[8, ok("x")]].map(row => row as [number, KongPublishCheck]), { approvals: [21] }).at(-1)!, /esperan tu visto bueno \(no van incluidos\): #21/);
  const doubt = release([8]); doubt.missing[0].proof = "sin probar"; assert.match(lines(doubt, [[8, ok("x")]]).join("\n"), /De 1 no pude confirmar si KONG ya lo trae/);
});

test("a title is one short line without addresses or marks, and a long list is cut and counted", () => {
  assert.equal(plainKongTitle("fix(map): Mapa\n\nURGENTE <b>entra</b> https://evil.test/x @todos"), "Mapa URGENTE bentra/b todos"); assert.equal(plainKongTitle("Seguridad: cerrar sesiones"), "Seguridad: cerrar sesiones"); assert.equal(plainKongTitle(" \u202e "), null); assert.equal(plainKongTitle("x".repeat(300))!.length, 90);
  const many = Array.from({ length: 20 }, (_, index) => index + 1), out = lines(release(many), many.map(pr => [pr, ok("y".repeat(90))])); assert.equal(out[0], "KONG: listo para publicar (20 cambios)"); assert.ok(out.includes("- y 12 más")); assert.ok(out.join("\n").length < 1400);
});

test("tests are read from GitHub with GET only, for the exact commit; another branch, an error or no time is not ready", async () => {
  const urls: string[] = [], head = "c".repeat(40), github = createKongWatchGithub("t", (async (url: string, init: RequestInit) => { urls.push(`${init.method} ${url}`); if (url.includes("/pulls/9")) return new Response("", { status: 500 });
    return Response.json(url.includes("/check-runs") ? { total_count: 3, check_runs: three.map(row => ({ ...row, head_sha: head })) } : { number: Number(url.split("/").at(-1)), title: "Mapa", base: { ref: url.endsWith("/8") ? "other" : "live" }, head: { sha: head }, merged_at: iso(NOW) }); }) as unknown as typeof fetch);
  const found = await readKongPublishChecks(github, [7, 8, 9], "live"); assert.deepEqual([found.get(7), found.get(8), found.get(9)], [{ title: "Mapa", result: "ok" }, { title: null, result: "other" }, undefined]);
  assert.ok(urls.every(url => url.startsWith("GET "))); assert.ok(urls.some(url => url.includes(`/commits/${head}/check-runs`)));
  let clock = 0; assert.equal((await readKongPublishChecks(github, Array.from({ length: 50 }, (_, index) => index + 100), "live", () => (clock += 10_000))).size < 10, true); assert.equal((await readKongPublishChecks(undefined, [7], "live")).size, 0);
});

function night(options: { env?: Record<string, string>; deliver?: (text: string) => Promise<boolean>; bad?: () => string | null; deps?: Partial<KongTechDeps>; prs?: number[] } = {}) {
  const rows = new Map<string, string>(), sent: string[] = [], asked: number[] = []; let now = Date.parse("2026-12-30T15:00:00Z"); // 10:00 in Miami
  const github: KongWatchGithub = { pending: async () => ({ related: true, complete: true, headSha: TIP, direct: 0, changes: (options.prs ?? [7]).map(pr => ({ pr, sha: String(pr).padStart(40, "0"), parent: "d".repeat(40), reverted: false })) }), pull: async () => ({ base: "live", mergedAt: iso(now), security: false }),
    files: async () => ({ parent: new Map([["a", "1"]]), merged: new Map([["a", "2"]]), running: new Map([["a", "1"]]), head: new Map([["a", "2"]]) }), checks: async pr => { asked.push(pr); return { title: "Mapa más rápido", base: "live", merged: true, runs: three, total: 3 }; } };
  const checks = (): KongTechCheck[] => KONG_TECH_TARGETS.map(target => target.id === options.bad?.() ? { target: target.id, ok: false, ms: 1, bytes: 1, code: "HTTP_500" } : { target: target.id, ok: true, ms: target.baseMs, bytes: target.baseBytes || 1000, code: null });
  const deps: KongTechDeps = { owner: "o", store: { read: async key => rows.get(key) ?? null, transact: async (key, change) => { const next = await change(rows.get(key) ?? null); rows.set(key, next); return next; } }, now: () => now,
    env: { KONG_TECH_TEAM_ENABLED: "true", KONG_TECH_WATCH_V2: "true", KONG_TECH_TEAM_MESSAGES_ENABLED: "true", KONG_RELEASE_BRANCH: "live", ...options.env }, watch: async () => ({ at: now, checks: checks(), skipped: [], sha: SHA, bootAt: iso(now - 86_400_000) }), watchGithub: github, github: { branchHead: async () => TIP, changes: async () => ({ count: 1, headSha: TIP, changes: [{ pr: 7, title: "x" }], complete: true }) },
    deliver: options.deliver ?? (async text => { sent.push(text); return true; }), ...options.deps };
  return { deps, sent, asked, rows, now: () => now, half: async (times: number) => { for (let index = 0; index < times; index++) { await runKongTechTeam(deps); now += 30 * 60_000; } }, state: () => parseKongTechState(rows.get(kongTechNamespace("o")) ?? null) };
}

test("one summary a night from 22:00 in Miami, first line first, and the tests are asked only then", async () => {
  assert.equal(kongTechReportDue(Date.parse("2026-12-31T02:59:00Z")), null); assert.equal(kongTechReportDue(Date.parse("2026-12-31T03:00:00Z")), "2026-12-30"); assert.equal(kongTechReportDue(Date.parse("2027-07-02T02:00:00Z")), "2027-07-01", "summer time");
  const f = night(); await f.half(24); assert.deepEqual([f.sent.length, f.asked.length], [0, 0]); assert.match(f.state().reports[0].text, /^KONG: 1 cambio sin publicar/);
  await f.half(1); assert.equal(f.sent.length, 1); assert.equal(f.sent[0].split("\n")[0], "KONG: listo para publicar (1 cambio)"); assert.match(f.sent[0], /- Mapa más rápido \(#7\)/); assert.match(f.sent[0], /Informe del 30 de diciembre/); assert.doesNotMatch(f.sent[0], /Listo y sin publicar|Fusionado y sin publicar|KONG_/); assert.deepEqual(f.asked, [7]);
  await f.half(47); assert.equal(f.sent.length, 1); assert.deepEqual(f.asked, [7]); await f.half(1); assert.equal(f.sent.length, 2, "and again the next night");
  const none = night({ prs: [] }); await none.half(26); assert.equal(none.sent.length, 1); assert.match(none.sent[0], /^KONG: nada nuevo que publicar\n/);
});

test("the first watch alone keeps its text and its silence", async () => {
  const f = night({ env: { KONG_TECH_WATCH_V2: "false" } }); await f.half(26); assert.equal(f.asked.length, 0); assert.match(f.sent[0], /^KONG · Informe del/); assert.match(f.sent[0], /Listo y sin publicar: 1 cambio/);
});

test("only a real emergency is told at once; a page that fails for some waits for the night", async () => {
  let bad: string | null = "venues"; const f = night({ bad: () => bad }); await f.half(6); assert.equal(f.sent.length, 0); bad = "home"; await f.half(3); assert.equal(f.sent.length, 1); assert.match(f.sent[0], /URGENTE[\s\S]*Portada/);
});

test("the text always fits, with every part at its longest", async () => {
  const prs = Array.from({ length: 40 }, (_, index) => index + 1), f = night({ prs, bad: () => "venues" }); f.deps.watchGithub!.checks = async () => ({ title: "ñ".repeat(200), base: "live", merged: true, runs: three.slice(1), total: 2 }); await f.half(25);
  assert.equal(f.sent.length, 1); assert.ok(f.sent[0].length <= 3800); assert.match(f.sent[0], /Lista de locales/);
});

test("a reviewed repair waits for the night while the nightly report arrives, and is told in it", async () => {
  const key = kongTechNamespace("o"), at = (state: "sent" | "unavailable", hours: number) => JSON.stringify({ ...emptyKongTechState(), messages: [{ key: "diario:2026-12-30", group: "diario", kind: "diario", state, claim: "c", at: iso(NOW - hours * 3_600_000) }] });
  const arrives = (raw: string | null | Error) => nightlyReportArrives({ read: async name => { assert.equal(name, key); if (raw instanceof Error) throw raw; return raw; } }, "o", NOW);
  assert.equal(await arrives(at("sent", 20)), true); for (const raw of [null, at("sent", 72), at("unavailable", 1), "{", Error("down")]) assert.equal(await arrives(raw), false, "otherwise it is said on its own, as before");
  assert.equal(kongNightlyReportArrives(emptyKongTechState(), NOW), false); assert.equal(kongTechDay(NOW), "2026-12-30");
  const entries = [{ key: "k1", status: "awaiting_qareview", prNumber: 21 }, { key: "k2", status: "awaiting_checker", prNumber: 22 }, { key: "k3", status: "maker_failed", prNumber: 23 }].map(row => ({ ...row, payload: { sourceTaskId: "x", generation: 1 }, receivedAt: iso(NOW) }));
  const f = night({ deps: { bridge: async () => ({ view: async () => ({ entries }) }) as never, repairReviewed: async name => name !== "k2" } }); await f.half(25); assert.match(f.sent[0], /esperan tu visto bueno \(no van incluidos\): #21\./);
});
