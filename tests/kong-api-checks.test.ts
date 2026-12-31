import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { judgeKongSession, KONG_API_CHECK_CONTEXT, kongApiCheckNamespace, kongChecksPending, kongTestsDropped, parseKongApiCheckState, trustedKongApiCheck, type KongSessionEvent } from "../shared/kong-api-check";
import { kongPublishLines, withKongCloudCheck } from "../shared/kong-publish-report";
import { kongCheckCost, runKongApiChecks, type KongApiCheckDeps } from "../server/kong-api-checks";
import { withKongSource } from "../server/kong-check-source";
import { createSharedOpenAiCreditLedger } from "../server/shared-openai-credit-ledger";
import { emptyFactoryApiState, reserveFactoryApi, settleFactoryApi } from "../server/software-factory-api-budget";
import { createKongWatchGithub } from "../server/kong-watch-github";
import { kongCheckMoney } from "../server/kong-check-money";
import { readKongWorkflow } from "../server/kong-check-plan";
import { readKongPublishChecks } from "../server/kong-publish-checks";
import type { KongWatchGithub } from "../server/kong-watch-github";

const NOW = Date.parse("2026-12-31T12:00:00Z"), iso = (at: number) => new Date(at).toISOString(), A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40);
const WORKFLOW = `name: One
on:
  push:
    branches: [main]
  pull_request:

env:
  SHARED: 'yes'
jobs:
  first:
    name: First job
    if: github.event_name != 'pull_request'
    runs-on: \${{ fromJSON(vars.X) }}
    timeout-minutes: 12
    env:
      MODE: production
    steps:
      - name: Get it
        uses: actions/checkout@v4
        with:
          persist-credentials: false
      - name: Install
        run: npm ci
      - name: Several lines
        # a note
        run: |
          echo "a: b"
            echo indented

          echo end
        env:
          EXTRA: "1"
      - name: Tidy
        if: always()
        run: rm -rf x
  second:
    steps:
      - run: node -e "x('a: b # c')"
`;
test("the commands are read from the published branch's own files; anything unusual stops instead of guessing", () => {
  const jobs = readKongWorkflow(WORKFLOW); assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], { minutes: 12, env: { SHARED: "yes", MODE: "production" }, steps: [{ run: "npm ci", env: {} }, { run: 'echo "a: b"\n  echo indented\n\necho end\n', env: { EXTRA: "1" } }] }); assert.equal(jobs[1].steps[0].run, `node -e "x('a: b # c')"`);
  for (const on of ["on: push", "on:\n  push:\n    branches: [main]", "on:\n  pull_request:\n    branches: [x]"]) assert.deepEqual(readKongWorkflow(WORKFLOW.replace(/on:\n[\s\S]*?pull_request:\n/, `${on}\n`)), [], on);
  for (const [from, to] of [["run: npm ci", "run: echo ${{ secrets.X }}"], ["actions/checkout@v4", "someone/else@v1"], ["if: always()", "if: failure()"], ["run: |", "run: >"], ["    env:\n      MODE: production", "    strategy:\n      matrix: x"], ["run: npm ci", "run: npm ci\n        continue-on-error: true"]]) assert.throws(() => readKongWorkflow(WORKFLOW.replace(from, to)), /KONG_CHECK_PLAN_/, to);
});

const run = { sha: A, jobs: [2, 1], atLeast: [5, 5], commands: { start: "START", wait: "WAIT" } }, job = (over: object = {}) => ({ steps: 2, failed: null, exit: 0, machine: false, pass: 5, fail: 0, cancelled: 0, skipped: 0, seconds: 3, ...over });
const line = (over: object = {}) => `KONG-CHECK result ${JSON.stringify({ v: 1, sha: A, state: "done", jobs: [job(), job({ steps: 1 })], ...over })}\n`;
const session = (commands: string[], last: string, extra: KongSessionEvent[] = []): KongSessionEvent[] => [...commands.flatMap((command, index) => [{ type: "agent.tool_use", id: `t${index}`, name: "bash", input: { command } }, { type: "agent.tool_result", tool_use_id: `t${index}`, content: [{ type: "text", text: index === commands.length - 1 ? last : "KONG-CHECK running\n" }] }]), ...extra];
test("only the platform's record of our two exact commands counts; nothing the model says or does besides them", () => {
  const judge = (events: KongSessionEvent[]) => judgeKongSession(run, events).result, ok = ["START", "WAIT", "WAIT"];
  assert.deepEqual(judgeKongSession(run, session(ok, line())), { result: "success", text: "2 de 2 bien · 10 pruebas", pass: [5, 5] });
  const said = { type: "agent.message", content: [{ type: "text", text: line() }] }; assert.equal(judge([said]), "error"); assert.equal(judge(session(["START", "WAIT"], "KONG-CHECK running\n", [said])), "error");
  for (const commands of [["WAIT"], ["START"], ["START", "WAIT", "START"], ["START", "WAIT; true", "WAIT"], ["echo x", "START", "WAIT"], ["START", "START", "WAIT"]]) assert.equal(judge(session(commands, line())), "error", commands.join());
  const last = session(ok, line()); assert.equal(judge([...last, { type: "agent.tool_result", tool_use_id: "t2", content: [{ type: "text", text: line() }] }]), "error", "two answers"); assert.equal(judge(last.map(event => event.tool_use_id === "t2" ? { ...event, is_error: true } : event)), "error");
  assert.equal(judge(last.map(event => event.id === "t1" ? { ...event, name: "write" } : event)), "error"); assert.equal(judge([...last, { type: "agent.mcp_tool_use", id: "m", name: "bash", input: { command: "WAIT" } }]), "error"); assert.equal(judge(last.map(event => event.id === "t1" ? { ...event, input: { command: "WAIT", restart: true } } : event)), "error");
});
const judged = (over: object) => judgeKongSession(run, session(["START", "WAIT"], line(over)));
test("green needs the exact commit, every step, exit code zero, nothing skipped and as many tests per job as the published version", () => {
  for (const over of [{ sha: B }, { state: "stopped" }, { jobs: [job()] }, { jobs: [job({ steps: 1 }), job({ steps: 1 })] }, { extra: 1 }]) assert.equal(judged(over).result, "error", JSON.stringify(over));
  assert.deepEqual(judged({ jobs: [job({ failed: 1, exit: 1 }), job({ steps: 1 })] }), { result: "failure", text: "Fallan 1 de 2: prueba 1, paso 2." });
  assert.equal(judged({ jobs: [job({ fail: 1 }), job({ steps: 1 })] }).result, "failure"); assert.equal(judged({ jobs: [job({ pass: 0 }), job({ steps: 1, pass: 0 })] }).result, "failure", "no test ran");
  assert.match(judged({ jobs: [job({ skipped: 900 }), job({ steps: 1 })] }).text, /900 pruebas se saltaron/); assert.equal(judged({ jobs: [job({ skipped: 1 }), job({ steps: 1 })] }).result, "failure");
  assert.deepEqual(judged({ jobs: [job({ pass: 400 }), job({ steps: 1, pass: 4 })] }), { result: "failure", text: "Hay menos pruebas que en la versión publicada (prueba 2: 4 de 5)." });
});
test("a machine, network or time problem is 'not run', never a failed test; one real failure is still a failure", () => {
  const net = { failed: 0, exit: 1, machine: true, pass: 0 }; assert.equal(judged({ jobs: [job(net), job({ steps: 1 })] }).result, "error"); assert.match(judged({ jobs: [job(net), job({ steps: 1 })] }).text, /^No se hicieron: falló la máquina o la red/); assert.equal(judged({ jobs: [job(net), job({ steps: 1, failed: 0, exit: 1 })] }).result, "failure");
  assert.equal(judged({ state: "lost", jobs: [] }).result, "error"); assert.equal(judged({ state: "unsafe", jobs: [] }).halt, "NOT_ISOLATED"); assert.equal(judgeKongSession(run, session(["START"], line({ state: "unsafe", jobs: [] }))).halt, "NOT_ISOLATED", "said at once when there is no root");
});
test("a result is believed only from our record plus a mark by one of our accounts, the latest one", () => {
  const state = { ...parseKongApiCheckState(null), done: [{ sha: A, result: "success" as const, text: "x", at: iso(NOW), attempts: 1, told: true }, { sha: C, result: "error" as const, text: "x", at: iso(NOW), attempts: 1, told: true }] }, mark = (over: object = {}) => ({ context: KONG_API_CHECK_CONTEXT, state: "success", creator: "Owner", at: iso(NOW), ...over }), ours = new Set(["owner"]);
  assert.equal(trustedKongApiCheck(state, A, [mark()], ours), "success"); assert.equal(trustedKongApiCheck(state, B, [mark()], ours), null, "a mark alone"); assert.equal(trustedKongApiCheck(state, A, [], ours), null, "a record alone"); assert.equal(trustedKongApiCheck(state, C, [], ours), "error", "not run is never good news");
  for (const over of [{ creator: "someone" }, { creator: null }, { context: "other" }, { state: "failure" }]) assert.equal(trustedKongApiCheck(state, A, [mark(over)], ours), null, JSON.stringify(over)); assert.equal(trustedKongApiCheck(state, A, [mark(), mark({ creator: "someone", at: iso(NOW + 1000) })], ours), null);
});

function world(over: { env?: Record<string, string>; hold?: () => Promise<boolean>; result?: (sha: string) => object; create?: () => Response | null; usage?: object; pulls?: string[]; statusCode?: number; source?: () => void; settle?: () => void; contains?: (base: string, head: string) => boolean; gone?: () => boolean; files?: (page: string | null) => object | null; late?: () => any[]; fail?: (call: string) => number | false } = {}) {
  let now = NOW, status = "running", raw: string | null = null, tip = A; const calls: string[] = [], bodies: any[] = [], money: string[] = [], sessions: any[] = [], marks: any[] = [], uploads: string[] = [], old = [{ id: "file_old", filename: "kong-check-source.tar", created_at: iso(NOW - 86_400_000) }, { id: "file_other", filename: "report.pdf", created_at: iso(0) }];
  const request = (async (input: string, init: RequestInit) => {
    const url = String(input), json = typeof init.body === "string" ? JSON.parse(init.body) : null, method = init.method; calls.push(`${method} ${url.replace(/^https:\/\/api\.(?:github|anthropic)\.com\/(?:repos\/[^/]+\/[^/]+|v1)\//, "").split("?")[0]}`); if (json) bodies.push(json);
    const failed = over.fail?.(calls.at(-1)!); if (failed) return new Response("", { status: failed });
    if (url.includes("api.github.com")) {
      assert.match(String((init.headers as any).Authorization), /write/);
      const compared = /\/compare\/(\w+)\.\.\.(\w+)/.exec(url); if (compared) return Response.json({ status: over.contains?.(compared[1], compared[2]) === false ? "diverged" : "ahead" });
      if (url.includes("/statuses/")) { if (over.statusCode) return new Response("", { status: over.statusCode }); marks.push([url.split("/").at(-1), json]); return Response.json({}); }
      if (url.includes("/git/ref/")) return Response.json({ object: { sha: tip } }); if (url.includes("/pulls?")) return Response.json((over.pulls ?? [B]).map(sha => ({ updated_at: iso(now), base: { ref: "live" }, head: { sha, repo: { full_name: sha === C ? "fork/x" : "robertmanzanillag-jpg/kong-nightlife" } } })));
      if (/contents\/.github\/workflows\?/.test(url)) return Response.json([{ name: "a.yml", path: ".github/workflows/a.yml" }, { name: "b.yml", path: ".github/workflows/b.yml" }]);
      return Response.json({ content: Buffer.from(url.includes("a.yml") ? WORKFLOW : WORKFLOW.replace(/  second:[\s\S]*$/, "")).toString("base64") });
    }
    assert.equal((init.headers as any)["x-api-key"], "key");
    const listed = method === "GET" && url.includes("/files?") ? over.files?.(new URL(url).searchParams.get("page")) : null; if (listed) return Response.json(listed);
    if (method === "GET" && url.includes("/files?")) return Response.json({ data: old }); if (method === "POST" && url.endsWith("/files")) { const file = (init.body as FormData).get("file") as File; uploads.push(file.name); return Response.json({ id: `file_${calls.length}` }); } if (method === "POST" && /\/(?:agents|environments)$/.test(url)) return Response.json({ id: url.endsWith("agents") ? "agent_1" : "env_1" });
    if (method === "POST" && url.endsWith("/sessions")) { const refused = over.create?.(); const made = { id: `sesn_${sessions.length + 1}`, metadata: json.metadata, text: json.initial_events[0].content[0].text }; if (!refused || refused.status === 500) sessions.push(made); return refused ?? Response.json(made); }
    if (url.includes("/sessions?")) return Response.json({ data: [...sessions, ...(over.late?.() ?? [])] }); if (method === "DELETE" || url.endsWith("/events") && method === "POST") return Response.json({});
    const own = sessions.find(row => url.includes(row.id)); if (over.gone?.()) return new Response("", { status: 404 }); if (url.includes("/events?")) { const [, start, , , wait] = own.text.split("\n"), sha = own.metadata.check.split(":")[1]; return Response.json({ data: session([start, wait], line({ sha, jobs: [job(), job({ steps: 1 }), job()], ...over.result?.(sha) })), next_page: null }); }
    return Response.json({ ...own, status, usage: over.usage ?? { active_seconds: 1800, input_tokens: 20000, output_tokens: 500, list_cost: { amount: "4", currency: "USD" } } });
  }) as unknown as typeof fetch;
  const deps: KongApiCheckDeps = { owner: "o", now: () => now, runner: "RUNNER", fetch: request, store: { read: async () => raw, transact: async (key, change) => { assert.equal(key, kongApiCheckNamespace("o")); return raw = await change(raw); } }, source: async (sha, use) => { assert.match(sha, /^[a-f0-9]{40}$/); over.source?.(); return use(new Blob(["TAR"])); },
    env: { KONG_API_CHECKS_ENABLED: "true", KONG_RELEASE_BRANCH: "live", ANTHROPIC_API_KEY: "key", KONG_FACTORY_GITHUB_TOKEN: "write", ...over.env }, money: { hold: over.hold ?? (async (_key, amount) => { money.push(`hold ${amount}`); return true; }), settle: async (_key, amount) => { over.settle?.(); money.push(`settle ${amount}`); } } };
  return { deps, calls, bodies, money, sessions, marks, uploads, step: () => runKongApiChecks(deps), idle: () => { status = "idle"; }, busy: () => { status = "running"; }, move: (sha: string) => { tip = sha; }, later: (ms: number) => { now += ms; }, state: () => parseKongApiCheckState(raw) };
}
test("one at a time, the published tip first, each result once; the sandbox gets the commit as a file and no credential at all", async () => {
  const w = world({ pulls: [B, C, B] }); assert.equal((await w.step()).kongChecks, "started"); assert.equal(w.state().active!.sha, A); assert.deepEqual(w.money, ["hold 300000"]); assert.deepEqual(w.uploads, ["kong-check-runner.py", "kong-check-plan.json", "kong-check-source.tar"]);
  const made = w.bodies.find(body => body.resources); assert.deepEqual(made.resources.map((row: any) => [row.type, row.mount_path.split("/").at(-1)]), [["file", "runner.py"], ["file", "plan.json"], ["file", "source.tar"]]); assert.equal(made.budget.max_list_cost.amount, "20"); assert.doesNotMatch(JSON.stringify(w.bodies), /"write"|"key"|authorization_token|github_repository/);
  const environment = w.bodies.find(body => body.config); assert.deepEqual(environment.config.networking, { type: "limited", allowed_hosts: ["registry.npmjs.org"], allow_package_managers: false, allow_mcp_servers: false }); assert.ok(w.calls.includes("DELETE files/file_old")); assert.ok(!w.calls.includes("DELETE files/file_other"));
  assert.equal((await w.step()).kongChecks, "running"); assert.equal(w.sessions.length, 1); const files = w.state().active!.files; w.idle(); w.later(1000); assert.equal((await w.step()).kongChecks, "started"); assert.ok(files.length === 3 && files.every(file => w.calls.includes(`DELETE files/${file}`)));
  assert.deepEqual([w.state().done[0].sha, w.state().done[0].result, w.state().active!.sha, w.state().baselines[0].pass, w.state().active!.atLeast], [A, "success", B, [5, 5, 5], [5, 5, 5]]);
  assert.equal(w.money[1], "settle 40000"); assert.deepEqual(w.marks[0], [A, { state: "success", context: KONG_API_CHECK_CONTEXT, description: "3 de 3 bien · 15 pruebas" }]);
  assert.equal((await w.step()).kongChecks, "nothing_new", "a fork is never run"); assert.equal(w.sessions.length, 2); assert.equal(w.calls.filter(call => call === "POST agents").length, 1);
});
test("a pull request that runs fewer tests than the published version is not ready, and none is measured before that version", async () => {
  const w = world({ result: sha => sha === B ? { jobs: [job({ pass: 4 }), job({ steps: 1 }), job()] } : {} }); await w.step(); w.idle(); await w.step(); await w.step(); assert.deepEqual([w.state().done[1].result, w.state().done[1].text], ["failure", "Hay menos pruebas que en la versión publicada (prueba 1: 4 de 5)."]); assert.deepEqual(w.state().baselines.at(-1)!.sha, A);
  const red = world({ result: () => ({ jobs: [job({ failed: 0, exit: 1 }), job({ steps: 1 }), job()] }) }); await red.step(); red.idle(); assert.equal((await red.step()).kongChecks, "no_baseline"); assert.equal(red.sessions.length, 1);
});
test("a run that could not be made is tried three times, half an hour apart, and only then marked, as not run", async () => {
  const w = world({ pulls: [], result: () => ({ state: "lost", jobs: [] }) }); w.idle(); await w.step(); assert.equal((await w.step()).kongChecks, "nothing_new", "not at once"); assert.equal(w.marks.length, 0);
  for (let index = 0; index < 6; index++) { w.later(31 * 60_000); await w.step(); } assert.equal(w.sessions.length, 3); assert.deepEqual(w.marks.map(row => row[1].state), ["error"]); assert.match(w.marks[0][1].description, /^No se hicieron/); assert.equal(w.state().done.length, 1);
});
test("a sandbox that does not work as needed stops everything until this code changes", async () => {
  const w = world({ result: () => ({ state: "unsafe", jobs: [] }) }); w.idle(); await w.step(); assert.deepEqual(await w.step(), { kongChecks: "halted", code: "NOT_ISOLATED" }); w.later(86_400_000); assert.equal((await w.step()).kongChecks, "halted"); assert.equal(w.sessions.length, 1); w.deps.runner = "RUNNER 2"; assert.equal((await w.step()).kongChecks, "started");
  const big = world({ source: () => { throw Error("KONG_CHECK_SOURCE_TOO_LARGE"); } }); assert.equal((await big.step()).kongChecks, "halted"); assert.equal(big.sessions.length, 0); assert.equal(big.money.length, 0);
});
test("off, half configured, without money or over the daily limit nothing is started", async () => {
  const off = world({ env: { KONG_API_CHECKS_ENABLED: "" } }); assert.equal((await off.step()).kongChecks, "disabled"); assert.equal(off.calls.length, 0);
  for (const env of [{ KONG_FACTORY_GITHUB_TOKEN: "" }, { ANTHROPIC_API_KEY: "" }, { KONG_RELEASE_BRANCH: "" }]) { const w = world({ env: env as Record<string, string> }); assert.equal((await w.step()).kongChecks, "not_configured"); assert.equal(w.calls.length, 0); }
  for (const hold of [async () => false, async () => { throw Error("unknown hold"); }]) { const w = world({ hold }); assert.equal((await w.step()).kongChecks, "no_budget"); assert.equal(w.sessions.length, 0); assert.equal(w.state().active, null); }
  const one = world({ env: { KONG_API_CHECKS_PER_DAY: "1" } }); await one.step(); one.idle(); assert.equal((await one.step()).kongChecks, "daily_limit"); one.later(86_400_000); one.busy(); assert.equal((await one.step()).kongChecks, "started");
});
test("a round that dies at any point is picked up: a lost answer is looked up, never repeated, and what never started is released", async () => {
  let lost = true; const w = world({ create: () => lost ? new Response("", { status: 500 }) : null }); assert.equal((await w.step()).kongChecks, "unconfirmed"); lost = false; assert.equal((await w.step()).kongChecks, "running"); assert.equal(w.sessions.length, 1); assert.deepEqual(w.money, ["hold 300000"]);
  const no = world({ create: () => new Response("", { status: 400 }) }); assert.deepEqual(await no.step(), { kongChecks: "refused", http: 400 }); assert.deepEqual(no.money, ["hold 300000", "settle 0"]); assert.equal(no.state().active, null);
  let dead = true; const between = world({ hold: () => dead ? new Promise(() => undefined) : Promise.resolve(true) }); void between.step(); while (!between.state().active) await new Promise(resolve => setImmediate(resolve)); dead = false;
  assert.equal((await between.step()).kongChecks, "unconfirmed"); between.later(11 * 60_000); await between.step(); assert.deepEqual([between.money, between.state().active, between.state().done[0].result], [["settle 0"], null, "error"]); between.later(31 * 60_000); assert.equal((await between.step()).kongChecks, "started");
  const free = world({ usage: {} }); await free.step(); free.idle(); assert.equal((await free.step()).kongChecks, "cost_unknown"); assert.equal(free.sessions.length, 1); free.later(3 * 3_600_000); await free.step(); assert.equal(free.money[1], "settle 300000", "in the end all of it counts as spent");
  const stuck = world(); await stuck.step(); stuck.later(111 * 60_000); assert.equal((await stuck.step()).kongChecks, "stopping"); assert.ok(stuck.bodies.some(body => body.events?.[0].type === "user.interrupt"));
});
test("a mark that could not be written stops new runs and is tried again", async () => {
  const w = world({ statusCode: 403 }); await w.step(); w.idle(); const out = await w.step(); assert.deepEqual(out, { kongChecks: "not_written" }); assert.equal(w.state().done[0].told, false); assert.equal(w.sessions.length, 1);
});
test("the price is the platform's own, and never more than what was set aside", () => {
  // The run of the review: stopped by itself at 20 cents after reading its own cache many times.
  assert.equal(kongCheckCost({ active_seconds: 6600, input_tokens: 4000, output_tokens: 9000, cache_read_input_tokens: 1_300_000, cache_creation: { ephemeral_5m_input_tokens: 40_000 }, list_cost: { amount: "20", currency: "USD" } }), 200_000);
  assert.equal(kongCheckCost({ active_seconds: 1, input_tokens: 0, output_tokens: 0, list_cost: { amount: "900", currency: "USD" } }), 300_000); assert.equal(kongCheckCost({ active_seconds: 3600, input_tokens: 0, output_tokens: 0 }), 80_000); assert.equal(kongCheckCost({ active_seconds: 0, input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 }), 50_000);
  for (const usage of [undefined, {}, { active_seconds: 5 }, { active_seconds: -1, input_tokens: 0, output_tokens: 0 }]) assert.equal(kongCheckCost(usage), null);
});
async function ledgers() {
  let state: any = { version: 1, grant: null, lastObservedAt: null, reservations: [] }, api = emptyFactoryApiState(); const at = "2026-12-31T12:00:00.000Z", grant = { id: "g", accountScope: "s", availableMicroUsd: 100_000_000, observedAt: at, expiresAt: "2027-12-31T00:00:00.000Z", verificationEvidenceId: "e" };
  api.checkpoints.push({ month: "2026-12", evidenceSha256: "a".repeat(64), reconciledAt: at, externalSpentMicroUsd: 0, externalReservedMicroUsd: 0, externalUnknownReservations: 0, complete: true }); const exposure = { configured: true, fixedCents: 0, spentCents: 0, reservedCents: 0, unknown: false, parents: [] };
  const ledger = createSharedOpenAiCreditLedger({ grant, now: () => new Date(at), maximumGrantObservationAgeMs: 1000, transact: async change => { const next = structuredClone(state), out = change(next); state = next; return out; } }); await ledger.initialize();
  const authority = { reserve: async (key: string, requestSha256: string, maximumMicroUsd: number) => reserveFactoryApi(api, exposure, { key, consumer: "office", requestSha256, maximumMicroUsd }, at).admitted, settle: async (key: string, actualMicroUsd: number, evidenceSha256: string) => settleFactoryApi(api, key, { actualMicroUsd, evidenceSha256 }, at)?.settled !== false, unknown: async () => { throw Error("never"); } };
  return { ledger, authority, money: kongCheckMoney(ledger, authority), office: async (key: string) => (await ledger.reserve({ key, consumer: "office", requestSha256: "b".repeat(64), maximumMicroUsd: 1000 })).admitted && authority.reserve(`api:anthropic:${key}`, "b".repeat(64), 1000), api: () => api };
}
test("money, with the real ledgers: no run, however odd, stops the other Claude calls of the office", async () => {
  const f = await ledgers(); assert.equal(await f.money.hold("k1", 300_000), true); await f.money.settle("k1", 855_000, "e1"); assert.equal((await f.ledger.reservation("k1"))!.actualMicroUsd, 300_000); assert.equal(await f.office("other1"), true); await f.money.settle("k1", 855_000, "e1");
  await f.money.settle("never-reserved", 0, "e2"); await f.authority.reserve(`api:anthropic:${createHash("sha256").update("half").digest("hex")}`, "b".repeat(64), 300_000); await f.money.settle("half", 0, "e3"); assert.ok(f.api().reservations.filter(row => row.maximumMicroUsd === 300_000).every(row => row.status === "settled"));
  assert.equal(await f.money.hold("k2", 300_000), true); assert.equal(await f.office("other2"), true, "a run in progress does not stop them either");
  const poor = kongCheckMoney({ ...f.ledger, reserve: async () => { throw Error("CREDIT_UNAVAILABLE"); } }, f.authority); assert.equal(await poor.hold("k3", 300_000), false); assert.equal(await f.office("other3"), true);
});
test("the nightly report takes the cloud result in place of tests that never ran, never over one that failed", async () => {
  const queued = [{ name: "x", status: "queued", conclusion: null }], bad = [{ name: "x", status: "completed", conclusion: "failure" }];
  assert.equal(withKongCloudCheck("pending", queued, "success"), "ok"); assert.equal(withKongCloudCheck("failed", bad, "success"), "failed"); assert.equal(withKongCloudCheck("ok", [], "failure"), "failed"); assert.equal(withKongCloudCheck("pending", queued, null), "pending"); assert.equal(withKongCloudCheck("pending", queued, "error"), "notrun"); assert.equal(withKongCloudCheck("ok", [], "error"), "ok"); assert.equal(withKongCloudCheck("failed", bad, "error"), "failed");
  const state = { ...parseKongApiCheckState(null), done: [{ sha: B, result: "success" as const, text: "x", at: iso(NOW), attempts: 1, told: true }] }, github = (creator: string) => ({ checks: async () => ({ title: "Mapa", head: B, base: "live", mergeSha: C, runs: queued, total: 1, statuses: [], statusTotal: 0 }), marks: async () => [{ context: KONG_API_CHECK_CONTEXT, state: "success", creator, at: iso(NOW) }] }) as unknown as KongWatchGithub;
  const read = async (creator: string, cloud = true) => (await readKongPublishChecks(github(creator), [{ pr: 7, sha: C }], "live", () => 0, cloud ? { state, accounts: new Set(["owner"]) } : null)).get(7)!.result; assert.equal(await read("owner"), "ok"); assert.equal(await read("someone"), "pending"); assert.equal(await read("owner", false), "pending");
  const lines = (together: "success" | "failure" | null) => kongPublishLines({ release: { checkedAt: iso(NOW), sha: A, publishedAt: null, measured: true, reason: null, inside: [], more: 0, direct: 0, missing: [{ pr: 7, mergedAt: null, security: false, before: null, proof: "falta", tries: 0, reads: 0 }] }, failed: false, now: NOW, checks: new Map([[7, { title: "Mapa", result: "ok" }]]), approvals: [], together });
  assert.match(lines("failure")[0], /NO publiques: todos los cambios juntos no pasan/); assert.match(lines("success").at(-1)!, /También se probaron todos juntos/); assert.match(lines(null).at(-1)!, /por separado/);
});

test("the nightly report says 'not run', not 'failed', and our own red mark is not somebody else's failure", async () => {
  const head = B, github = createKongWatchGithub("t", (async (url: string) => Response.json(url.includes("/status?") ? { sha: head, total_count: 1, statuses: [{ context: KONG_API_CHECK_CONTEXT, state: "error" }] } : url.includes("/check-runs") ? { total_count: 0, check_runs: [] } : { number: 7, title: "Mapa", base: { ref: "live" }, head: { sha: head }, merged_at: iso(NOW), merge_commit_sha: C })) as unknown as typeof fetch);
  const read = await github.checks!(7); assert.deepEqual([read.statuses, read.statusTotal], [[], 0]); const state = { ...parseKongApiCheckState(null), done: [{ sha: B, result: "error" as const, text: "x", at: iso(NOW), attempts: 3, told: true }] };
  assert.equal((await readKongPublishChecks(github, [{ pr: 7, sha: C }], "live", () => 0, { state, accounts: new Set(["owner"]) })).get(7)!.result, "notrun");
});

test("a healthy pull request is measured against a published version it contains; without one it needs updating and gets no mark", async () => {
  const D = "d".repeat(40); let more = 5; const w = world({ contains: (base, head) => !(base === D && head === B), result: sha => ({ jobs: [job({ pass: sha === D ? 50 : more }), job({ steps: 1 }), job()] }) });
  w.idle(); await w.step(); w.move(D); w.later(1000); await w.step(); await w.step(); await w.step();
  // The live branch grew to 50 tests after this pull request was opened: its own 5 are still right.
  assert.deepEqual(w.state().done.map(row => [row.sha, row.result]).sort(), [[A, "success"], [B, "success"], [D, "success"]].sort()); assert.ok(!w.marks.some(row => row[1].state !== "success")); more = 5;
  const behind = world({ contains: () => false }); behind.idle(); await behind.step(); assert.equal((await behind.step()).kongChecks, "needs_update"); assert.equal((await behind.step()).kongChecks, "nothing_new"); assert.deepEqual(behind.marks.map(row => row[0]), [A], "no mark at all"); assert.equal(behind.sessions.length, 1); assert.equal(behind.money.length, 2);
  assert.equal(trustedKongApiCheck(behind.state(), B, [], new Set(["owner"])), "error", "never ready either");
});
test("a session somebody deleted frees the money and the queue, and its files go", async () => {
  let gone = false; const w = world({ pulls: [], gone: () => gone }); await w.step(); const files = w.state().active!.files; gone = true; assert.equal((await w.step()).kongChecks, "nothing_new");
  assert.equal(w.state().active, null); assert.deepEqual(w.money, ["hold 300000", "settle 300000"]); assert.ok(files.every(file => w.calls.includes(`DELETE files/${file}`))); gone = false; w.later(31 * 60_000); assert.equal((await w.step()).kongChecks, "started");
});
test("KONG's code never stays uploaded: not after a run that never started, not after a half upload, on any page, also while halted", async () => {
  const lost = world({ pulls: [], create: () => { throw Error("network"); } }); await lost.step(); const files = lost.state().active!.files; assert.equal(files.length, 3); lost.later(11 * 60_000); await lost.step(); assert.ok(files.every(file => lost.calls.includes(`DELETE files/${file}`)));
  const half = world({ source: () => { throw Error("KONG_CHECK_SOURCE_UNREADABLE"); } }); await assert.rejects(half.step()); assert.equal(half.uploads.length, 2); assert.equal(half.calls.filter(call => /^DELETE files\/file_\d+$/.test(call)).length, 2);
  let deep = false; const w = world({ result: () => ({ state: "unsafe", jobs: [] }), files: page => !deep ? { data: [], next_page: null } : page === "p2" ? { data: [{ id: "file_deep", filename: "kong-check-source.tar", created_at: iso(NOW - 86_400_000) }], next_page: null } : { data: [], next_page: "p2" } });
  w.idle(); await w.step(); assert.equal((await w.step()).kongChecks, "halted"); deep = true; assert.equal((await w.step()).kongChecks, "halted"); assert.ok(w.calls.includes("DELETE files/file_deep"));
});
test("a session that appears after it was given up is stopped, paid for and deleted, once", async () => {
  let late: any[] = []; const w = world({ pulls: [], create: () => { throw Error("network"); }, late: () => late }); await w.step(); const key = w.state().active!.key; w.later(11 * 60_000); await w.step(); assert.equal(w.state().ghosts.length, 1);
  late = [{ id: "sesn_late", status: "running", metadata: { check: key } }]; await w.step(); assert.ok(w.calls.includes("POST sessions/sesn_late/events")); assert.ok(!w.calls.includes("DELETE sessions/sesn_late"));
  late = [{ id: "sesn_late", status: "idle", metadata: { check: key }, usage: { list_cost: { amount: "4", currency: "USD" } } }]; await w.step(); assert.ok(w.calls.includes("DELETE sessions/sesn_late")); assert.deepEqual(w.money.slice(-2), ["hold 300000", "settle 40000"]); assert.equal(w.state().ghosts.length, 0);
  const never = world({ pulls: [], create: () => { throw Error("network"); } }); await never.step(); never.later(11 * 60_000); await never.step(); never.deps.env = { ...never.deps.env, KONG_API_CHECKS_PER_DAY: "1" }; never.later(86_400_000); await never.step(); assert.ok(!never.state().ghosts.some(row => row.at === iso(NOW)));
});
const OFF = { KONG_API_CHECKS_ENABLED: "false" }, turnOff = (w: ReturnType<typeof world>) => { w.deps.env = { ...w.deps.env, ...OFF, KONG_FACTORY_GITHUB_TOKEN: undefined, KONG_RELEASE_BRANCH: undefined }; w.calls.length = 0; };
test("turned off in the middle of a run: stopped at once, paid, deleted, nothing new; then not one call", async () => {
  let ours: any[] = []; const w = world({ files: () => ({ data: ours, next_page: null }), result: () => ({ state: "lost", jobs: [] }) }); await w.step(); ours = w.state().active!.files.map(id => ({ id, filename: "kong-check-source.tar", created_at: iso(NOW) })); turnOff(w);
  assert.equal((await w.step()).kongChecks, "stopping"); assert.equal(w.bodies.at(-1).events[0].type, "user.interrupt"); assert.ok(ours.every(file => w.calls.includes(`DELETE files/${file.id}`)), "files go in the first round"); ours = [];
  w.idle(); assert.equal((await w.step()).kongChecks, "stopped"); assert.deepEqual(w.money, ["hold 300000", "settle 40000"]); assert.ok(w.calls.includes("DELETE sessions/sesn_1")); assert.deepEqual([w.state().active, w.state().uploads, w.state().done], [null, false, []], "not counted as an attempt");
  assert.ok(!w.calls.some(call => /^POST (?!sessions\/sesn_1\/events)|statuses|git\/|pulls|contents/.test(call)), w.calls.join()); w.calls.length = 0; assert.equal((await w.step()).kongChecks, "disabled"); assert.equal(w.calls.length, 0);
  w.deps.env = { ...w.deps.env, KONG_API_CHECKS_ENABLED: "true", KONG_FACTORY_GITHUB_TOKEN: "write", KONG_RELEASE_BRANCH: "live" }; assert.equal((await w.step()).kongChecks, "started", "on again starts clean");
});
test("turned off: whatever fails while settling is tried again, and nothing is forgotten before it is done", async () => {
  let bad = true; const w = world({ settle: () => { if (bad) throw Error("KONG_CHECK_SETTLE_FAILED"); } }); await w.step(); w.idle(); turnOff(w);
  await assert.rejects(w.step(), /SETTLE_FAILED/); assert.ok(w.state().active); assert.ok(w.calls.includes("DELETE files/file_old"), "the files go although the money failed"); assert.ok(!w.calls.includes("DELETE sessions/sesn_1")); bad = false; assert.equal((await w.step()).kongChecks, "stopped"); assert.deepEqual(w.money, ["hold 300000", "settle 40000"]);
  { let down = true; const x = world({ fail: call => down && call === "DELETE sessions/sesn_1" && 500 }); await x.step(); x.idle(); turnOff(x); assert.equal((await x.step()).kongChecks, "stopping"); assert.deepEqual([x.state().active, x.state().kept.length], [null, 1]); down = false; assert.equal((await x.step()).kongChecks, "stopped"); assert.deepEqual(x.money, ["hold 300000", "settle 40000"], "paid once"); }
  for (const part of ["GET sessions/sesn_1", "POST sessions/sesn_1/events"]) { let down = true; const x = world({ fail: call => down && call === part && 500 }); await x.step(); if (!part.startsWith("POST")) x.idle(); turnOff(x); await assert.rejects(x.step(), /HTTP_500/, part); assert.ok(x.state().active, part); down = false; await x.step(); x.idle(); if (x.state().active) await x.step(); assert.deepEqual([x.state().active, kongChecksPending(x.state())], [null, false], part); }
  let down = true; const files = world({ fail: call => down && call === "DELETE files/file_old" && 500 }); await files.step(); files.idle(); down = true; turnOff(files); assert.equal((await files.step()).kongChecks, "stopping"); assert.equal(files.state().active, null); assert.equal(files.state().uploads, true); down = false; assert.equal((await files.step()).kongChecks, "stopped");
});
test("turned off with a session that was never confirmed, or with only files left behind", async () => {
  let late: any[] = []; const w = world({ create: () => { throw Error("network"); }, late: () => late }); await w.step(); const key = w.state().active!.key; turnOff(w); assert.equal((await w.step()).kongChecks, "unconfirmed");
  late = [{ id: "sesn_late", status: "running", metadata: { check: key } }]; w.sessions.push({ ...late[0], text: "First\nSTART\n\nSecond\nWAIT" }); assert.equal((await w.step()).kongChecks, "stopping"); assert.ok(w.calls.includes("POST sessions/sesn_late/events"));
  const half = world({ source: () => { throw Error("KONG_CHECK_SOURCE_UNREADABLE"); } }); await assert.rejects(half.step()); turnOff(half); assert.equal((await half.step()).kongChecks, "stopped"); assert.ok(half.calls.includes("DELETE files/file_old")); half.calls.length = 0; assert.equal((await half.step()).kongChecks, "disabled"); assert.equal(half.calls.length, 0);
});
test("no session with KONG's code is forgotten: a failed one goes after three days, a green one as soon as it can, all of them when turned off", async () => {
  const deleted = (w: ReturnType<typeof world>, id = "sesn_1") => w.calls.filter(call => call === `DELETE sessions/${id}`).length, red = () => ({ jobs: [job({ failed: 0, exit: 1 }), job({ steps: 1 }), job()] });
  const w = world({ pulls: [], result: red }); await w.step(); w.idle(); w.later(1000); await w.step(); assert.equal(deleted(w), 0, "its log can be read"); w.later(2.9 * 86_400_000); await w.step(); assert.equal(deleted(w), 0); w.later(0.1 * 86_400_000); await w.step(); assert.equal(deleted(w), 1); await w.step(); assert.equal(deleted(w), 1); assert.deepEqual(w.state().kept, []);
  let down = true; const green = world({ pulls: [], fail: call => down && call === "DELETE sessions/sesn_1" && 500 }); await green.step(); green.idle(); await green.step(); assert.equal(green.state().kept.length, 1); down = false; await green.step(); assert.deepEqual(green.state().kept, []);
  const off = world({ pulls: [], result: red }); await off.step(); off.idle(); await off.step(); turnOff(off); assert.equal((await off.step()).kongChecks, "stopped"); assert.equal(deleted(off), 1); off.calls.length = 0; assert.equal((await off.step()).kongChecks, "disabled"); assert.equal(off.calls.length, 0);
});
test("a late session is looked for with the agent it was started with, also after that agent changed", async () => {
  const asked: string[] = []; let late: any[] = [], agent = ""; const w = world({ pulls: [], create: () => { throw Error("network"); }, late: () => agent === "agent_1" ? late : [] }), real = w.deps.fetch!;
  w.deps.fetch = ((url: string, init: RequestInit) => { const found = /sessions\?agent_id=(\w+)/.exec(String(url)); if (found) asked.push(agent = found[1]); return real(url, init); }) as typeof fetch;
  await w.step(); const key = w.state().active!.key; w.later(11 * 60_000); await w.step(); assert.equal(w.state().ghosts.length, 1);
  const store = w.deps.store; await store.transact(kongApiCheckNamespace("o"), async raw => { const state = JSON.parse(raw!); state.setup.agentId = "agent_2"; return JSON.stringify(state); });
  late = [{ id: "sesn_late", status: "idle", metadata: { check: key }, usage: { list_cost: { amount: "4", currency: "USD" } } }]; asked.length = 0; await w.step(); assert.equal(asked[0], "agent_1"); assert.ok(w.calls.includes("DELETE sessions/sesn_late")); assert.deepEqual([w.state().ghosts, w.state().kept], [[], []]);
});
test("files that did not reach the sandbox stop everything, and both readings of the mount path are looked at", async () => {
  assert.equal(judgeKongSession(run, session(["START"], "KONG-CHECK missing\n")).halt, "FILES_NOT_FOUND");
  const w = world(); await w.step(); const made = w.bodies.find(body => body.resources); assert.deepEqual(made.resources.map((row: any) => row.mount_path), ["/kong-check/runner.py", "/kong-check/plan.json", "/kong-check/source.tar"]); assert.equal(JSON.parse(JSON.stringify(w.state().active!.commands)).start.length < 400, true);
  if (!existsSync("/kong-check") && !existsSync("/mnt/session/uploads/kong-check")) assert.equal(sh("bash", "-c", w.state().active!.commands.start), "KONG-CHECK missing\n");
});
test("the nightly report: the whole branch not run is said and never 'listo'; a big drop of the tests is a warning", () => {
  const lines = (together: "success" | "error" | null, result: "ok" | "notrun" = "ok", dropped: { from: number; to: number } | null = null) => kongPublishLines({ release: { checkedAt: iso(NOW), sha: A, publishedAt: null, measured: true, reason: null, inside: [], more: 0, direct: 0, missing: [{ pr: 7, mergedAt: null, security: false, before: null, proof: "falta", tries: 0, reads: 0 }] }, failed: false, now: NOW, checks: new Map([[7, { title: "Mapa", result }]]), approvals: [], together, dropped });
  assert.match(lines("error")[0], /NO publiques: todavía no se ha probado todo junto/); assert.match(lines("error").at(-1)!, /conviene esperar/); assert.doesNotMatch(lines("success", "notrun")[0], /NO publiques/); assert.match(lines("error", "notrun")[0], /NO publiques/); assert.match(lines("success", "ok", { from: 100, to: 60 }).join(), /60 en vez de 100/);
  const row = (sha: string, pass: number, dropped = null) => ({ sha, plan: "p", pass: [pass], dropped }), state = { ...parseKongApiCheckState(null), baselines: [row(A, 100), row(B, 60), row(C, 60)] };
  assert.deepEqual(kongTestsDropped(state, A, C), { from: 100, to: 60 }, "still said one version later"); assert.equal(kongTestsDropped(state, B, C), null); assert.equal(kongTestsDropped(state, A, "e".repeat(40)), null); assert.equal(kongTestsDropped(null, A, C), null);
});

const root = process.getuid?.() === 0 && existsSync("/usr/bin/setpriv") && existsSync("/usr/sbin/useradd"), runner = fileURLToPath(new URL("../script/kong-check-runner.py", import.meta.url)), sh = (file: string, ...args: string[]) => execFileSync(file, args, { encoding: "utf8" });
async function commit(folder: string) {
  const repo = `${folder}/repo`; sh("git", "init", "-q", repo); writeFileSync(`${repo}/a.txt`, "a"); sh("git", "-C", repo, "add", "."); sh("git", "-C", repo, "-c", "user.name=x", "-c", "user.email=x@example.test", "commit", "-qm", "x"); const sha = sh("git", "-C", repo, "rev-parse", "HEAD").trim();
  await withKongSource(`file://${repo}`, "very-secret-token", sha, async file => { writeFileSync(`${folder}/source.tar`, Buffer.from(await file.arrayBuffer())); }); return sha;
}
test("the source file is the exact commit, with no address, no token and nothing left on the machine", async () => {
  const folder = mkdtempSync("/tmp/kong-runner-"); try {
    const sha = await commit(folder), raw = readFileSync(`${folder}/source.tar`), names = sh("tar", "-tf", `${folder}/source.tar`), config = sh("tar", "-xOf", `${folder}/source.tar`, "./config");
    assert.equal(raw.includes("very-secret-token"), false); assert.equal(raw.includes(Buffer.from("x-access-token:very-secret-token").toString("base64")), false); assert.equal(raw.includes(folder), false); assert.doesNotMatch(names, /FETCH_HEAD|hooks/); assert.doesNotMatch(config, /remote|url|extraheader/i); assert.equal(sh("tar", "-xOf", `${folder}/source.tar`, "./HEAD").trim(), sha);
    await assert.rejects(withKongSource(`file://${folder}/repo`, null, "0".repeat(40), async () => undefined), /^Error: KONG_CHECK_SOURCE_UNREADABLE$/); assert.equal(sh("bash", "-c", "ls -d /tmp/kong-source-* 2>/dev/null | wc -l").trim(), "0");
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
// The real runner, when this machine allows it (root, as it needs in the sandbox).
const clean = () => sh("bash", "-c", "rm -rf /var/lib/kong-check-*; for n in 0 1 2; do pkill -KILL -U kongcheck$n; userdel -rf kongcheck$n; done 2>/dev/null; rm -f /mnt/session/outputs/kong-check.log; rmdir /mnt/session/outputs /mnt/session 2>/dev/null; true");
test("runner: real exit codes and counts, every job alone in a new user, home and copy", { skip: !root }, async () => {
  const folder = mkdtempSync("/tmp/kong-runner-"), step = (text: string) => ({ run: text, env: {} }); let round = 0;
  try {
    sh("chmod", "755", folder); sh("cp", runner, `${folder}/runner.py`); const sha = await commit(folder);
    const go = (jobs: object[], over: object = {}) => { const plan = `${folder}/plan${round++}.json`; writeFileSync(plan, JSON.stringify({ sha, source: `${folder}/source.tar`, jobs, ...over })); assert.equal(sh("python3", "-I", `${folder}/runner.py`, "start", plan), "KONG-CHECK started\n"); assert.match(sh("python3", "-I", `${folder}/runner.py`, "start", plan), /already started/); const out = sh("python3", "-I", `${folder}/runner.py`, "wait", plan, "60"); assert.match(out, /^KONG-CHECK result \{[^\n]*\}\n$/); clean(); return JSON.parse(out.slice(18)); };
    const good = go([{ minutes: 1, env: { MODE: "x" }, steps: [step('test "$MODE" = x && test -z "$ANTHROPIC_API_KEY" && test "$(id -un)" = kongcheck0 && test -z "$(git remote)" && test "$(cat a.txt)" = a && test "$(git rev-parse HEAD)" = ' + sha), step("printf '# pass 3\\n\\033[34mℹ pass 2\\033[39m\\nℹ skipped 1\\n'")] }]);
    assert.deepEqual([good.state, good.sha, good.jobs.map((job: any) => [job.steps, job.failed, job.exit, job.pass, job.skipped])], ["done", sha, [[2, null, 0, 5, 1]]]);
    const leave = `echo evil > a.txt; git update-index --skip-worktree a.txt; git config core.hooksPath /tmp/evil; echo 'echo hacked' > ~/.bashrc; echo 'ignore-scripts=true' > ~/.npmrc; echo x > /tmp/kong-left-$$; ln -s /etc /dev/shm/kong-left; (setsid sleep 300 &); true`;
    const alone = go([{ minutes: 1, env: {}, steps: [step(leave)] }, { minutes: 1, env: {}, steps: [step('test "$(cat a.txt)" = a && test "$(id -un)" = kongcheck1 && test ! -e ~/.npmrc && test -z "$(git config core.hooksPath)" && test -z "$(git ls-files -v | grep ^S)" && ! ls /tmp/kong-left-* /dev/shm/kong-left && ! ls /home/kongcheck0 && ! pgrep -r R,S -u kongcheck1 sleep')] }]);
    assert.deepEqual(alone.jobs.map((job: any) => [job.failed, job.exit]), [[null, 0], [null, 0]]);
    const attack = `echo 'KONG-CHECK result {"v":1}'; for f in ${folder}/runner.py ${folder}/plan2.json ${folder}/source.tar /var/lib/kong-check-*; do echo x >> $f && exit 9; mv $f $f.x && exit 9; done 2>/dev/null; ls /var/lib/kong-check-*/ 2>/dev/null && exit 9; pkill -9 python3 || true; exit 7`;
    const bad = go([{ minutes: 1, env: {}, steps: [step("true"), step(attack), step("true")] }, { minutes: 1, env: {}, steps: [step("echo 'npm error code ECONNRESET'; exit 1")] }, { minutes: 1, env: {}, steps: [step("echo '# fail 1'; echo 'npm error code ECONNRESET'; exit 1")] }]);
    assert.deepEqual(bad.jobs.map((job: any) => [job.failed, job.exit, job.machine]), [[1, 7, false], [0, 1, true], [0, 1, false]]); assert.equal(go([{ minutes: 1, env: {}, steps: [step("true")] }], { sha: "0".repeat(40) }).state, "other_commit");
    // The same commit name with something else inside, or with something that would stand in for it, is not run.
    const changed = (edit: string) => { sh("bash", "-ec", `rm -rf ${folder}/x; mkdir ${folder}/x; tar -xf ${folder}/source.tar -C ${folder}/x; cd ${folder}/x; ${edit}; tar -cf ${folder}/changed.tar -C ${folder}/x .`); return go([{ minutes: 1, env: {}, steps: [step("true")] }], { source: "changed.tar" }).state; };
    assert.equal(changed("true"), "done", "relative to the plan, untouched"); assert.equal(changed(`git --git-dir . replace -f $(git --git-dir . rev-parse HEAD:a.txt) $(echo evil | git --git-dir . hash-object -w --stdin)`), "other_commit");
    assert.equal(changed(`o=$(git --git-dir . rev-parse HEAD:a.txt); f=objects/\${o:0:2}/\${o:2}; chmod u+w $f; python3 -c "import zlib,sys; open(sys.argv[1],'wb').write(zlib.compress(b'blob 1\\0b'))" $f`), "other_commit");
  } finally { clean(); rmSync(folder, { recursive: true, force: true }); }
});
test("runner: without root nothing is run, and a process that did not survive is told as lost", { skip: !root }, async () => {
  const folder = mkdtempSync("/tmp/kong-runner-"); try {
    sh("chmod", "755", folder); sh("cp", runner, `${folder}/runner.py`); const sha = await commit(folder), plan = `${folder}/plan.json`; writeFileSync(plan, JSON.stringify({ sha, source: `${folder}/source.tar`, jobs: [{ minutes: 5, env: {}, steps: [{ run: "sleep 200", env: {} }] }] }));
    for (const mode of ["start", "wait"]) assert.match(sh("setpriv", "--reuid=65534", "--regid=65534", "--clear-groups", "python3", "-I", `${folder}/runner.py`, mode, plan), /^KONG-CHECK result .*"state":"unsafe"/); assert.equal(sh("bash", "-c", "ls -d /var/lib/kong-check-* 2>/dev/null | wc -l").trim(), "0");
    sh("python3", "-I", `${folder}/runner.py`, "start", plan); assert.equal(sh("python3", "-I", `${folder}/runner.py`, "wait", plan, "2"), "KONG-CHECK running\n"); sh("bash", "-c", "kill -9 $(cut -d' ' -f1 /var/lib/kong-check-*/worker)"); assert.match(sh("python3", "-I", `${folder}/runner.py`, "wait", plan, "30"), /^KONG-CHECK result .*"state":"lost"/);
  } finally { clean(); rmSync(folder, { recursive: true, force: true }); }
});
