import assert from "node:assert/strict";
import test from "node:test";
import { kongPublishLines, plainKongTitle, readKongChecks, readKongStatuses, type KongPublishCheck } from "../shared/kong-publish-report";
import { KONG_LIST_INCOMPLETE, readKongRelease, type KongReleaseState } from "../shared/kong-watch-release";
import { emptyKongTechState,  kongTechReportDue, parseKongTechState, KONG_TECH_TARGETS, type KongTechCheck } from "../shared/kong-tech-team";
import { createKongWatchGithub, type KongWatchGithub } from "../server/kong-watch-github";
import { readKongPublishChecks } from "../server/kong-publish-checks";
import { readNightlyHold, recordKongRelease, type ReleaseDecision } from "../server/kong-repair-release";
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
  assert.match(lines(release([8]), null)[0], /1 cambio sin publicar\. Sus pruebas se revisan a las 10/); assert.match(lines(release([8]), [[8, ok("x")]].map(row => row as [number, KongPublishCheck]), { approvals: [21] })[1], /esperan tu visto bueno \(no van incluidos\): #21/);
  const doubt = release([8]); doubt.missing[0].proof = "sin probar"; assert.match(lines(doubt, [[8, ok("x")]]).join("\n"), /De 1 no pude confirmar si KONG ya lo trae/);
});

test("a title is one short line without addresses or marks, and a long list is cut and counted", () => {
  assert.equal(plainKongTitle("fix(map): Mapa\n\nURGENTE <b>entra</b> https://evil.test/x @todos"), "Mapa URGENTE bentra b todos"); assert.equal(plainKongTitle("Seguridad: cerrar sesiones"), "Seguridad: cerrar sesiones"); assert.equal(plainKongTitle(" \u202e "), null); assert.equal(plainKongTitle("x".repeat(300))!.length, 90);
  for (const link of ["evil.com/kong", "t.me/x", "evil。com", "ｅｖｉｌ．ｃｏｍ", "tg://resolve?domain=x", "evil<>.com", "a@evil.com", "10.0.0.1/x", "xn--e1a.xn--p1ai", "/publicar", "#ya", "@todos", "kong.evil.co.uk"]) { const text = plainKongTitle(`Mapa ${link} nuevo`)!; assert.match(text, /^Mapa .*nuevo$/); assert.doesNotMatch(text, /[/@#]|\S\.\S/, link); }
  for (const phone of ["+58 412-555-1234", "(305) 555 1234", "3055551234", "305.555.1234", "305/555/1234", "+1–305–555–1234"]) { const text = plainKongTitle(`Llama al ${phone} hoy`)!; assert.match(text, /^Llama al .*hoy$/); assert.doesNotMatch(text, /\d/, phone); } assert.equal(plainKongTitle("Miami 2026: 50 locales, 120 eventos"), "Miami 2026: 50 locales, 120 eventos");
  assert.equal(plainKongTitle("evil.com"), null); assert.equal(plainKongTitle("Versión 4.1.5 y mapa"), "Versión 4.1.5 y mapa");
  const many = Array.from({ length: 20 }, (_, index) => index + 1), out = lines(release(many), many.map(pr => [pr, ok("y".repeat(90))])); assert.equal(out[0], "KONG: listo para publicar (20 cambios)"); assert.ok(out.includes("- y 12 más")); assert.ok(out.join("\n").length < 1400);
});

test("tests are read from GitHub with GET only, for the exact commit; another branch, an error or no time is not ready", async () => {
  const urls: string[] = [], head = "c".repeat(40), merge = "e".repeat(40), step = (pr: number, sha = merge) => ({ pr, sha }); let statuses: Array<{ state: string }> = []; const github = createKongWatchGithub("t", (async (url: string, init: RequestInit) => { urls.push(`${init.method} ${url}`); if (url.includes("/pulls/9")) return new Response("", { status: 500 });
    return Response.json(url.includes("/status?") ? { sha: head, total_count: statuses.length, statuses } : url.includes("/check-runs") ? { total_count: 3, check_runs: three.map(row => ({ ...row, head_sha: head })) } : { number: Number(url.split("/").at(-1)), title: "Mapa", base: { ref: url.endsWith("/8") ? "other" : "live" }, head: { sha: head }, merged_at: iso(NOW), merge_commit_sha: merge }); }) as unknown as typeof fetch);
  const found = await readKongPublishChecks(github, [step(7), step(8), step(9)], "live"); assert.deepEqual([found.get(7), found.get(8), found.get(9)], [{ title: "Mapa", result: "ok" }, { title: null, result: "other" }, undefined]);
  assert.ok(urls.every(url => url.startsWith("GET "))); assert.ok(urls.some(url => url.includes(`/commits/${head}/check-runs`)));
  let clock = 0; assert.equal((await readKongPublishChecks(github, Array.from({ length: 50 }, (_, index) => step(index + 100)), "live", () => (clock += 10_000))).size < 10, true); assert.equal((await readKongPublishChecks(undefined, [step(7)], "live")).size, 0);
  // A commit by hand titled "... (#7)" is not pull request 7, alone or next to the real one.
  assert.deepEqual((await readKongPublishChecks(github, [step(7, "f".repeat(40))], "live")).get(7), { title: null, result: "other" }); assert.deepEqual((await readKongPublishChecks(github, [step(7, "f".repeat(40)), step(7)], "live")).get(7), { title: null, result: "other" });
  for (const [state, result] of [["failure", "failed"], ["error", "failed"], ["pending", "pending"], ["success", "ok"]]) { statuses = [{ state: "success" }, { state }]; assert.equal((await readKongPublishChecks(github, [step(7)], "live")).get(7)!.result, result); }
  assert.equal(readKongStatuses("few", [{ state: "success" }], 1), "few", "they never count as one of the three"); assert.equal(readKongStatuses("ok", [], 200), "unread");
});

test("a missing permission is told once and by its name; any other failed read is not ready", async () => {
  const head = "c".repeat(40), merge = "e".repeat(40), denied = () => Response.json({ message: "Resource not accessible by personal access token" }, { status: 403 });
  const read = async (runs: () => Response, statuses: () => Response) => { const github = createKongWatchGithub("t", (async (url: string) => url.includes("/status?") ? statuses() : url.includes("/check-runs") ? runs() : Response.json({ number: Number(url.split("/").at(-1)), title: "Mapa", base: { ref: "live" }, head: { sha: head }, merged_at: iso(NOW), merge_commit_sha: merge })) as unknown as typeof fetch);
    return lines(release([8, 7]), [...await readKongPublishChecks(github, [{ pr: 8, sha: merge }, { pr: 7, sha: merge }], "live")]); };
  const good = () => Response.json({ total_count: 3, check_runs: three.map(row => ({ ...row, head_sha: head })) }), none = () => Response.json({ sha: head, total_count: 0, statuses: [] });
  const ready = await read(good, denied); assert.equal(ready[0], "KONG: listo para publicar (2 cambios)"); assert.equal(ready.filter(line => /Commit statuses: solo lectura/.test(line)).length, 1); assert.doesNotMatch((await read(good, none)).join("\n"), /permiso/);
  const blind = await read(denied, denied); assert.match(blind[0], /NO publiques: no pude leer las pruebas de 2 cambios: .*«Checks: solo lectura»/); assert.equal(blind.filter(line => /permiso/.test(line)).length, 1); assert.doesNotMatch(blind.join("\n"), /#8|No están listos/);
  const bad = () => Response.json({ total_count: 3, check_runs: [...three.slice(1), run("one", "failure")].map(row => ({ ...row, head_sha: head })) }); assert.match((await read(bad, denied))[0], /NO publiques: 2 de 2/);
  for (const other of [() => new Response("", { status: 500 }), () => new Response("", { status: 404 }), () => Response.json({ message: "API rate limit exceeded" }, { status: 403 }), () => Response.json({ message: "Resource not accessible by integration" }, { status: 403, headers: { "x-ratelimit-remaining": "0" } })]) { assert.match((await read(good, other))[0], /NO publiques: 2 de 2/); assert.match((await read(other, none))[0], /NO publiques: 2 de 2/); }
});

test("a second step with the same number is counted, never dropped", () => {
  const change = (sha: string) => ({ pr: 5, sha: sha.repeat(40), parent: "9".repeat(40), reverted: false });
  const out = readKongRelease({ runningSha: SHA, startedAt: null, watching: true, release: null, pending: { related: true, complete: true, headSha: TIP, direct: 1, changes: [change("1"), change("2")] }, reason: null, branch: "live", pulls: new Map([[5, { base: "live", mergedAt: iso(NOW), security: false }]]), proofs: new Map([[5, "falta" as const]]), tried: new Set(), asked: new Set(), previous: null, now: NOW }).state!;
  assert.deepEqual([out.missing.length, out.direct], [1, 2]); assert.match(lines(out, [[5, ok("x")]])[0], /NO publiques: no pude comprobar las pruebas de 2 cambios/);
});

function night(options: { env?: Record<string, string>; deliver?: (text: string) => Promise<boolean>; bad?: () => string | string[] | null; deps?: Partial<KongTechDeps>; prs?: number[] } = {}) {
  const rows = new Map<string, string>(), sent: string[] = [], asked: number[] = []; let now = Date.parse("2026-12-30T15:00:00Z"); // 10:00 in Miami
  const github: KongWatchGithub = { pending: async () => ({ related: true, complete: true, headSha: TIP, direct: 0, changes: (options.prs ?? [7]).map(pr => ({ pr, sha: String(pr).padStart(40, "0"), parent: "d".repeat(40), reverted: false })) }), pull: async () => ({ base: "live", mergedAt: iso(now), security: false }),
    files: async () => ({ parent: new Map([["a", "1"]]), merged: new Map([["a", "2"]]), running: new Map([["a", "1"]]), head: new Map([["a", "2"]]) }), checks: async pr => { asked.push(pr); return { title: "Mapa más rápido", base: "live", mergeSha: String(pr).padStart(40, "0"), runs: three, total: 3, statuses: [], statusTotal: 0 }; } };
  const checks = (): KongTechCheck[] => KONG_TECH_TARGETS.map(target => [options.bad?.()].flat().includes(target.id) ? { target: target.id, ok: false, ms: 1, bytes: 1, code: "HTTP_500" } : { target: target.id, ok: true, ms: target.baseMs, bytes: target.baseBytes || 1000, code: null });
  const deps: KongTechDeps = { owner: "o", store: { read: async key => rows.get(key) ?? null, transact: async (key, change) => { const next = await change(rows.get(key) ?? null); rows.set(key, next); return next; } }, now: () => now,
    env: { KONG_TECH_TEAM_ENABLED: "true", KONG_TECH_WATCH_V2: "true", KONG_TECH_TEAM_MESSAGES_ENABLED: "true", KONG_RELEASE_BRANCH: "live", ...options.env }, watch: async () => ({ at: now, checks: checks(), skipped: [], sha: SHA, bootAt: iso(now - 86_400_000) }), watchGithub: github, github: { branchHead: async () => TIP, changes: async () => ({ count: 1, headSha: TIP, changes: [{ pr: 7, title: "x" }], complete: true }) },
    deliver: options.deliver ?? (async text => { sent.push(text); return true; }), ...options.deps };
  return { deps, sent, asked, rows, now: () => now, skip: (hours: number) => { now += hours * 3_600_000; }, half: async (times: number) => { for (let index = 0; index < times; index++) { await runKongTechTeam(deps); now += 30 * 60_000; } }, state: () => parseKongTechState(rows.get(kongTechNamespace("o")) ?? null) };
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
  const prs = Array.from({ length: 40 }, (_, index) => index + 1), f = night({ prs, bad: () => "venues" }); f.deps.watchGithub!.checks = async pr => ({ title: "ñ".repeat(200), base: "live", mergeSha: String(pr).padStart(40, "0"), runs: three.slice(1), total: 2, statuses: [], statusTotal: 0 }); await f.half(25);
  assert.equal(f.sent.length, 1); assert.ok(f.sent[0].length <= 3800); assert.match(f.sent[0], /Lista de locales/);
});

test("a report that goes out late, after hours without rounds, gives today's verdict and never promises one", async () => {
  const f = night(); await f.half(4); f.skip(13); await f.half(1); // last round 11:30, next one 01:00
  assert.equal(f.sent.length, 1); assert.match(f.sent[0], /^KONG: listo para publicar \(1 cambio\)\n/); assert.match(f.sent[0], /Informe del 30 de diciembre/); assert.doesNotMatch(f.sent[0], /se revisan a las 10/);
  const broken = night(); await broken.half(4); broken.skip(13); broken.deps.watchGithub!.pending = async () => { throw Error("down"); }; await broken.half(1); assert.match(broken.sent[0], /^KONG: todavía NO publiques: no pude comprobar/);
  const idle = night(); await idle.half(26); idle.skip(26); await idle.half(1); // from 23:00 on the 30th to 01:00 on the 1st: nothing ran on the 31st
  assert.match(idle.sent.at(-1)!, /Informe del 31 de diciembre\nEse día no se hizo ninguna revisión/); assert.equal(idle.sent.length, 2);
});

test("a commit by hand that borrows a number keeps the night's first line at not yet", async () => {
  const f = night(); f.deps.watchGithub!.checks = async () => ({ title: "Mapa", base: "live", mergeSha: "e".repeat(40), runs: three, total: 3, statuses: [], statusTotal: 0 }); await f.half(25); assert.match(f.sent[0], /^KONG: todavía NO publiques: 1 de 1 cambio no está listo/); assert.doesNotMatch(f.sent[0], /Mapa/);
});

test("events, venues and promo tables failing together are one emergency; two of them are not", async () => {
  const two = night({ bad: () => ["events", "venues"] }); await two.half(6); assert.equal(two.sent.length, 0);
  const all = night({ bad: () => ["events", "venues", "promo-tables"] }); await all.half(6); assert.equal(all.sent.length, 1); assert.match(all.sent[0], /URGENTE\nFallan a la vez los eventos, los locales y las mesas promocionales/); await all.half(10 * 48); assert.equal(all.sent.filter(text => /URGENTE/.test(text)).length, 1, "said once, also days later");
});

const report = (day: string, text: string, sentAt: number, state: "sent" | "unavailable" = "sent") => ({ report: { day, text, quiet: false, builtAt: iso(sentAt) }, message: { key: `diario:${day}`, group: "diario", kind: "diario" as const, state, claim: "c", at: iso(sentAt) } });
const V2 = "KONG: nada nuevo que publicar", NAMES = `${V2}\nArreglos automáticos ya revisados que esperan tu visto bueno (no van incluidos): #21, #212.`, OLD = "KONG · Informe del 30 de diciembre", H = 3_600_000;
const tech = (...rows: Array<ReturnType<typeof report>>) => JSON.stringify({ ...emptyKongTechState(), reports: rows.map(row => row.report), messages: rows.map(row => row.message) });
test("a reviewed repair is quiet only for a report that names it, or while the next one that can has not gone out", async () => {
  const holds = async (raw: string | Error | null, since = NOW - 2 * H, pr = 21) => (await readNightlyHold({ read: async name => { assert.equal(name, kongTechNamespace("o")); if (raw instanceof Error) throw raw; return raw; } }, "o", NOW))(pr, since);
  assert.equal(await holds(tech(report("2026-12-30", OLD, NOW - H))), false, "the first watch alone names nobody"); assert.equal(await holds(tech(report("2026-12-30", V2, NOW - 20 * H))), true, "tonight's will name it");
  assert.equal(await holds(tech(report("2026-12-30", NAMES, NOW - H))), true); assert.equal(await holds(tech(report("2026-12-26", NAMES, NOW - 90 * H)), NOW - 100 * H), true, "already told");
  assert.equal(await holds(tech(report("2026-12-30", V2, NOW - H)), NOW - 40 * H), false, "a night went by without naming it"); assert.equal(await holds(tech(report("2026-12-30", NAMES, NOW - H)), NOW - 40 * H, 2), false, "#212 is not #2");
  assert.equal(await holds(tech(report("2026-12-29", V2, NOW - 24 * H), report("2026-12-30", OLD, NOW - H))), false, "the second watch was turned off"); for (const raw of [null, "{", Error("down"), tech(report("2026-12-30", NAMES, NOW - H, "unavailable"))]) assert.equal(await holds(raw), false);
});
test("a held repair is not marked as told, and its wait counts from the first review of that version", async () => {
  let raw: string | null = null; const sent: string[] = [], since: number[] = [], store = { transact: async (_key: string, change: (raw: string | null) => Promise<string>) => (raw = await change(raw)) };
  const decision = (observedAt: number, headSha = SHA): ReleaseDecision => ({ classification: "major", state: "needs_approval", reason: "x", reviewed: true, headSha, baseSha: TIP, prNumber: 21, automaticApproval: false, deployment: "unavailable", notification: "disabled", observedAt });
  const record = (at: number, held: boolean, head?: string) => recordKongRelease(store, "o", `kong-repair:${"a".repeat(64)}`, decision(at, head), [], async text => { sent.push(text); return true; }, (_pr, from) => { since.push(from); return held; });
  assert.equal((await record(1000, true)).notification, "disabled"); await record(2000, true); await record(3000, true, "c".repeat(40)); assert.equal(sent.length, 0); assert.deepEqual(since, [1000, 1000, 3000]);
  assert.equal((await record(4000, false, "c".repeat(40))).notification, "sent"); await record(5000, false, "c".repeat(40)); assert.equal(sent.length, 1);
});
test("the night names the repairs the release review approved", async () => {
  const entries = [{ key: "k1", status: "awaiting_qareview", prNumber: 21 }, { key: "k2", status: "awaiting_checker", prNumber: 22 }, { key: "k3", status: "maker_failed", prNumber: 23 }].map(row => ({ ...row, payload: { sourceTaskId: "x", generation: 1 }, receivedAt: iso(NOW) }));
  const f = night({ deps: { bridge: async () => ({ view: async () => ({ entries }) }) as never, repairReviewed: async name => name !== "k2" } }); await f.half(25); assert.match(f.sent[0].split("\n")[1], /esperan tu visto bueno \(no van incluidos\): #21\./);
});
