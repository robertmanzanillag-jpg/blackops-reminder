import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import express from "express";
import { runKongCloudOnce } from "../script/kong-cloud-maker.mjs";
import { keepForReviews, KONG_CHECKS_KEEP_MICRO_USD, kongStepsMissing, runKongCloudSteps, runKongMakerStep, type KongMakerParts } from "../server/kong-cloud-steps";
import { KONG_ROUND_PATH, registerKongRoundRoutes } from "../server/kong-round-routes";
import { runKongApiChecks } from "../server/kong-api-checks";
import { parseKongApiCheckState } from "../shared/kong-api-check";

const env = { KONG_ROUND_REPAIRS_HERE: "true", KONG_CLOUD_WORKER_ENABLED: "true", KONG_REPAIR_LANE_V2: "true", KONG_RELEASE_BRANCH: "live", KONG_REPAIR_CHECKER_ENGINE_COMMIT: "b".repeat(40), OPENAI_API_KEY: "fake", KONG_FACTORY_GITHUB_TOKEN: "fake", DATABASE_URL: "fake",
  OFFICE_SHARED_CREDIT_PRICING_MODEL: "m", OFFICE_SHARED_CREDIT_INPUT_USD_PER_MILLION: "2", OFFICE_SHARED_CREDIT_OUTPUT_USD_PER_MILLION: "10", OFFICE_SHARED_CREDIT_PRICING_VALID_UNTIL: "2027-01-01T00:00:00Z", FACTORY_API_PRICING_CONFIG: "{}" };
function parts(over: Partial<KongMakerParts> = {}) {
  const log: string[] = [];
  const value: KongMakerParts = { github: {}, syntax: async () => { log.push("syntax"); }, credit: async () => { log.push("credit"); return "MONTH"; },
    ready: async paid => { log.push(`ready ${paid.OPENAI_SHARED_CREDIT_CONFIG_JSON}`); return true; }, generate: async (_input, paid) => { log.push(`generate ${paid.OPENAI_SHARED_CREDIT_CONFIG_JSON}`); return "{}"; },
    maker: async options => { if (!await options.ready()) return { state: "budget_unavailable" }; await options.generate({ key: "k", prompt: "p", signal: AbortSignal.timeout(1000) }); return { state: "awaiting_checker", prNumber: 7, repairKey: "secret" } as { state: string }; }, ...over };
  return { log, get: async () => { log.push("open"); return value; } };
}

test("the maker asks with this month's credit from the database, and only its state comes out", async () => {
  const f = parts(); assert.equal(await runKongMakerStep(env, f.get), "awaiting_checker");
  assert.deepEqual(f.log, ["open", "syntax", "credit", "ready MONTH", "generate MONTH"]);
  const poor = parts({ ready: async () => false }); assert.equal(await runKongMakerStep(env, poor.get), "budget_unavailable"); assert.equal(poor.log.some(line => line.startsWith("generate")), false);
  const rushed = parts({ maker: async options => { await options.generate({ key: "k", prompt: "p", signal: AbortSignal.timeout(1000) }); return { state: "x" }; } }); await assert.rejects(runKongMakerStep(env, rushed.get), /BUDGET/, "never without the money being looked at first");
});

test("off, the reviewer's key in the same place, or anything missing: nothing is opened", async () => {
  const f = parts();
  assert.equal(await runKongMakerStep({ ...env, KONG_ROUND_REPAIRS_HERE: undefined }, f.get), "disabled");
  assert.equal(await runKongMakerStep({ ...env, KONG_AUTO_REVIEW_SIGNING_KEY: "x" }, f.get), "not_separate");
  for (const name of Object.keys(env).filter(key => key !== "KONG_ROUND_REPAIRS_HERE")) { assert.deepEqual(kongStepsMissing({ ...env, [name]: "" }), [name]); assert.equal(await runKongMakerStep({ ...env, [name]: "" }, f.get), "not_configured"); }
  assert.deepEqual(f.log, []); assert.deepEqual(kongStepsMissing({}), []); assert.deepEqual(kongStepsMissing({ ...env, KONG_AUTO_REVIEW_SIGNING_KEY: "x" }), ["REMOVE_KONG_AUTO_REVIEW_SIGNING_KEY"], "the owner is told why");
  assert.deepEqual(await runKongCloudSteps({} as NodeJS.ProcessEnv, { maker: async () => { throw Error("must not run"); }, checks: async () => { throw Error("must not run"); } }), { kongMaker: "disabled", kongChecks: "disabled" });
});

test("without the syntax check nothing is claimed; a failed step never stops the other and its text is not told", async () => {
  let made = 0; const f = parts({ syntax: async () => { throw Error("no esbuild"); }, maker: async () => { made++; return { state: "x" }; } });
  await assert.rejects(runKongMakerStep(env, f.get)); assert.equal(made, 0);
  assert.deepEqual(await runKongCloudSteps({ KONG_ROUND_REPAIRS_HERE: "true", KONG_ROUND_CHECKS_HERE: "true" } as unknown as NodeJS.ProcessEnv, { maker: async () => { throw Error("postgres://private"); }, checks: async () => "running" }), { kongMaker: "failed", kongChecks: "running" });
});

test("the real engine, unchanged: with nothing handed off it reads no credit and asks no model", async () => {
  const asked: string[] = [], github = { graphql: async () => ({ repository: { issues: { nodes: [], pageInfo: { hasNextPage: false } } } }), git: { getRef: async () => ({ data: { object: { sha: "a".repeat(40) } } }) },
    repos: { get: async () => ({ data: { private: true, full_name: "robertmanzanillag-jpg/kong-nightlife", permissions: { push: true } } }) } };
  const f = parts({ maker: runKongCloudOnce as KongMakerParts["maker"], github, generate: async () => { asked.push("model"); return "{}"; } });
  assert.equal(await runKongMakerStep(env, f.get), "no_eligible_work"); assert.deepEqual([f.log, asked], [["open", "syntax"], []]);
});

test("in the published bundle the engine still loads from its own file", async () => {
  const root = mkdtempSync(join(tmpdir(), "kong-steps-"));
  try {
    await build({ entryPoints: ["server/kong-cloud-steps.ts"], bundle: true, platform: "node", format: "cjs", packages: "external", outfile: join(root, "steps.cjs"), logLevel: "error", plugins: [{ name: "alias", setup: b => { b.onResolve({ filter: /^@shared\// }, args => ({ path: join(process.cwd(), "shared", `${args.path.slice(8)}.ts`) })); } }] });
    const code = readFileSync(join(root, "steps.cjs"), "utf8"); assert.match(code, /import\(file\)/, "not turned into a require");
    const run = join(root, "run.cjs"); writeFileSync(run, 'const u=require("node:url"),p=require("node:path");(async()=>{const file=u.pathToFileURL(p.resolve(process.cwd(),"script/kong-cloud-maker.mjs")).href;console.log(typeof (await import(file)).runKongCloudOnce)})()');
    assert.equal(execFileSync(process.execPath, [run], { encoding: "utf8" }).trim(), "function");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("money: the tests stop first and leave the rest for reviews; an unreadable month counts as spent", async () => {
  const held: number[] = [], money = { hold: async (_key: string, amount: number) => { held.push(amount); return true; }, settle: async () => {} }, ask = (left: () => Promise<number>) => keepForReviews(money, left).hold("k", 300_000);
  assert.equal(await ask(async () => KONG_CHECKS_KEEP_MICRO_USD + 300_000), true); assert.equal(await ask(async () => KONG_CHECKS_KEEP_MICRO_USD + 299_999), false);
  assert.equal(await ask(async () => { throw Error("database"); }), false); assert.deepEqual(held, [300_000]);
});

test("ten runs of KONG's tests a day unless the owner says another number", async () => {
  const day = "2026-12-31", state = (started: number) => JSON.stringify({ ...parseKongApiCheckState(null), day, started });
  const run = async (started: number, more = {}) => { let raw = state(started); const seen: string[] = []; const fake = (async (url: string) => { seen.push(url); return /anthropic/.test(url) ? Response.json({ data: [] }) : /\/pulls\?/.test(url) ? Response.json([]) : Response.json({ object: { sha: "none" } }); }) as unknown as typeof fetch;
    return (await runKongApiChecks({ owner: "o", now: () => Date.parse(`${day}T12:00:00Z`), runner: "R", fetch: fake, source: async () => "", money: { hold: async () => false, settle: async () => {} }, store: { read: async () => raw, transact: async (_key, change) => raw = await change(raw) }, env: { KONG_API_CHECKS_ENABLED: "true", KONG_RELEASE_BRANCH: "live", ANTHROPIC_API_KEY: "k", KONG_FACTORY_GITHUB_TOKEN: "k", ...more } })).kongChecks; };
  assert.equal(await run(9), "nothing_new"); assert.equal(await run(10), "daily_limit"); assert.equal(await run(10, { KONG_API_CHECKS_PER_DAY: "12" }), "nothing_new");
});

test("repairs come after the watching: the server stays awake for them, and a new round never waits for them", async () => {
  let rounds = 0, steps = 0, finish = () => {}; const asked: string[] = [];
  const ready = { ...env, REPLIT_DEPLOYMENT: "1", KONG_TECH_TEAM_WEB_ENABLED: "true", KONG_ROUND_CLOCK_TOKEN: "t".repeat(40), PUBLIC_BASE_URL: "https://office.example", KONG_TECH_TEAM_ENABLED: "true", DEFAULT_USER_ID: "o", KONG_OFFICE_READ_TOKEN: "r".repeat(40), KONG_REPAIR_BRIDGE_ENABLED: "true", KONG_TECH_WATCH_V2: "true", KONG_TECH_TEAM_MESSAGES_ENABLED: "false", KONG_TECH_TEAM_REPAIRS_ENABLED: "false", KONG_API_CHECKS_ENABLED: "false" };
  const app = express(); app.use(express.json()); let broken = false, told = "ran";
  registerKongRoundRoutes(app, { env: ready, holdMs: 150, overlapMs: 1, fetch: (async (_url: string, init: RequestInit) => { asked.push(String(init.body)); return new Response("{}"); }) as unknown as typeof fetch,
    run: async () => { rounds++; if (broken) throw Error("x"); return { kongTech: told }; }, steps: async () => { steps++; await new Promise<void>(resolve => { finish = resolve; }); return {}; } });
  const server = app.listen(0, "127.0.0.1"); await new Promise(resolve => server.once("listening", resolve));
  const call = async (body = "{}") => { const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${KONG_ROUND_PATH}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${ready.KONG_ROUND_CLOCK_TOKEN}` }, body }); return [response.status, (await response.json()).state]; };
  try {
    assert.deepEqual(await call(), [200, "ended"]); assert.deepEqual(asked, ['{"follow":true}'], "somebody keeps waiting");
    assert.deepEqual(await call('{"follow":true}'), [202, "running"]); assert.equal(asked.length, 2);
    assert.deepEqual(await call(), [200, "ended"]); assert.deepEqual([rounds, steps], [2, 1], "a second round, not a second repair");
    const last = call('{"follow":true}'); setTimeout(finish, 30); assert.deepEqual(await last, [200, "idle"]);
    for (told of ["busy", "not_due", "settings_differ"]) assert.deepEqual(await call(), [200, "ended"]); assert.equal(steps, 1, "only after a round done here");
    const before = asked.length; broken = true; assert.deepEqual(await call(), [500, "failed"]); assert.deepEqual([steps, asked.length], [1, before], "no repairs after a round that failed");
  } finally { finish(); server.closeAllConnections(); server.close(); }
});
