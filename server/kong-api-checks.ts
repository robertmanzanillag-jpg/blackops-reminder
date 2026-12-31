// Runs KONG's own pull request checks in a Claude Managed Agents sandbox: no GitHub machine, no computer of the owner.
// One commit at a time; a result is final, only a run that could not be made is tried again. Started and read by the 15 minute office job (script/kong-api-checks.ts).
import { createHash } from "node:crypto";
import { kongChecksPending, judgeKongSession, KONG_API_CHECK_ATTEMPTS, KONG_API_CHECK_BUDGET_CENTS, KONG_API_CHECK_CONTEXT, KONG_API_CHECK_HOLD_MICRO_USD, KONG_API_CHECK_RETRY_MS, kongFloor, kongApiCheckNamespace, kongApiCheckStateSchema, parseKongApiCheckState, type KongApiCheckActive, type KongApiCheckState, type KongCheckVerdict, type KongSessionEvent } from "@shared/kong-api-check";
import { KONG_REPAIR_REPOSITORY, type RepairStore } from "./kong-repair-bridge";
import { readKongWorkflow, type KongCheckJob } from "./kong-check-plan";

const MODEL = "claude-haiku-5-5", MOUNT = "kong-check", FILES = "kong-check-", EXPECTED_JOBS = 3, LIMIT_MS = 110 * 60_000, RECENT_MS = 3 * 86_400_000, LOST_MS = 10 * 60_000, GHOST_MS = 86_400_000, KEPT_MS = 3 * 86_400_000, KEPT_MAX = 300, PRICE_WAIT_MS = 2 * 3_600_000;
const SHA = /^[a-f0-9]{40}$/, hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Json = Record<string, any>;
class Refused extends Error { constructor(readonly status: number) { super(`KONG_CHECK_HTTP_${status}`); } }
const AGENT = { name: "KONG checks", model: MODEL, system: "You press one button. Call bash with the first command you are given, exactly once and exactly as written. Then call bash with the second command, exactly as written, again and again, while its answer is \"KONG-CHECK running\". When any answer starts with \"KONG-CHECK result\" or \"KONG-CHECK missing\", stop and answer \"done\". Never run anything else, never change a command, never explain.",
  tools: [{ type: "agent_toolset_20260401", default_config: { enabled: false }, configs: [{ name: "bash", enabled: true, permission_policy: { type: "always_allow" } }] }] };
// Only what installing needs. There is no credential of ours in the sandbox, and only this repository's own pull requests are run.
const ENVIRONMENT = { name: "kong-checks", config: { type: "cloud", networking: { type: "limited", allowed_hosts: ["registry.npmjs.org"], allow_package_managers: false, allow_mcp_servers: false } } };

/** The documentation can be read in two ways about where a mounted file appears. Both are looked at, in the runner's order. */
const command = (mode: "start" | "wait") => `for d in /mnt/session/uploads/${MOUNT} /${MOUNT} none; do if [ -f $d/runner.py ]; then python3 -I $d/runner.py ${mode} $d/plan.json; break; elif [ $d = none ]; then echo KONG-CHECK missing; fi; done`;
export type KongCheckMoney = {
  /** Sets the whole maximum aside in the Claude ledger and in the monthly authority. False = no money or something is unclear: do not start. */
  hold(key: string, microUsd: number): Promise<boolean>;
  settle(key: string, microUsd: number, evidence: string): Promise<void> };
export type KongApiCheckDeps = { owner: string; store: RepairStore; now: () => number; env: Readonly<Record<string, string | undefined>>; money: KongCheckMoney; runner: string;
  /** Gives the exact commit as one file (server/kong-check-source.ts). */
  source: (sha: string, use: (file: Blob) => Promise<string>) => Promise<string>; fetch?: typeof fetch };
/** What the platform lists for the session, never more than what was set aside. Without a list price: the time at $0.08 an hour
 * and the tokens at the highest Haiku 5.5 rates. Null = not known yet. */
export function kongCheckCost(usage: Json | undefined): number | null {
  const n = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null, listed = usage?.list_cost?.amount === undefined || usage.list_cost.currency !== "USD" ? NaN : Number(usage.list_cost.amount);
  if (Number.isFinite(listed) && listed >= 0) return Math.min(KONG_API_CHECK_HOLD_MICRO_USD, Math.ceil(listed * 10_000));
  const seconds = n(usage?.active_seconds), input = n(usage?.input_tokens), output = n(usage?.output_tokens); if (seconds === null || input === null || output === null) return null;
  const written = (n(usage?.cache_creation?.ephemeral_5m_input_tokens) ?? 0) + (n(usage?.cache_creation?.ephemeral_1h_input_tokens) ?? 0);
  return Math.min(KONG_API_CHECK_HOLD_MICRO_USD, Math.ceil(seconds * 80_000 / 3600 + input * 0.5 + (n(usage?.cache_read_input_tokens) ?? 0) * 0.05 + written + output * 2.5));
}

export async function runKongApiChecks(deps: KongApiCheckDeps) {
  const { env, now, store } = deps, branch = env.KONG_RELEASE_BRANCH?.trim(), request = deps.fetch ?? fetch;
  // Off is a safe stop: what is still pending is stopped, paid for and deleted. With nothing pending, not one call.
  const off = env.KONG_API_CHECKS_ENABLED !== "true";
  if (off && !kongChecksPending(parseKongApiCheckState(await store.read(kongApiCheckNamespace(deps.owner))))) return { kongChecks: "disabled" as const };
  if (!env.ANTHROPIC_API_KEY || (!off && (!env.KONG_FACTORY_GITHUB_TOKEN || !branch))) return { kongChecks: "not_configured" as const };
  const call = async (url: string, headers: Record<string, string>, method: string, body?: unknown): Promise<Json> => {
    const form = body instanceof FormData, response = await request(url, { method, redirect: "error", signal: AbortSignal.timeout(form ? 300_000 : 30_000), headers: { ...headers, ...(body && !form ? { "content-type": "application/json" } : {}) }, ...(body ? { body: form ? body : JSON.stringify(body) } : {}) });
    if (!response.ok) throw new Refused(response.status); return response.status === 204 ? {} : await response.json() as Json;
  };
  const claude = (method: string, path: string, body?: unknown) => call(`https://api.anthropic.com/v1/${path}`, { "x-api-key": env.ANTHROPIC_API_KEY!, "anthropic-version": "2023-06-01", "anthropic-beta": "managed-agents-2026-04-01,files-api-2025-04-14" }, method, body);
  const github = (method: string, path: string, body?: unknown) => call(`https://api.github.com/repos/${KONG_REPAIR_REPOSITORY}/${path}`, { Authorization: `Bearer ${env.KONG_FACTORY_GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }, method, body);
  const change = async (edit: (state: KongApiCheckState) => void) => parseKongApiCheckState(await store.transact(kongApiCheckNamespace(deps.owner), async raw => { const state = parseKongApiCheckState(raw); edit(state); return JSON.stringify(kongApiCheckStateSchema.parse(state)); }));
  let state = await change(() => undefined); const version = hash([AGENT, ENVIRONMENT, deps.runner]);

  // 1. The run in progress.
  const finish = async (run: KongApiCheckActive, verdict: KongCheckVerdict) => { state = await change(current => {
    if (current.active?.key !== run.key) return; current.active = null;
    // The session holds KONG's code. One that failed stays a while for its log; its number is only forgotten once it is deleted.
    if (run.sessionId) current.kept.push({ id: run.sessionId, until: new Date(verdict.result === "success" || off ? now() : Date.parse(run.startedAt) + KEPT_MS).toISOString() });
    if (verdict.halt) current.halted = { code: verdict.halt, version };
    // Stopped by the owner: not one of its attempts.
    if (off && verdict.result === "error") return;
    const attempts = (current.done.find(row => row.sha === run.sha)?.attempts ?? 0) + 1, last = verdict.result !== "error" || attempts >= KONG_API_CHECK_ATTEMPTS;
    // "Not run" is only marked on the commit when it will not be tried again.
    current.done = [...current.done.filter(row => row.sha !== run.sha), { sha: run.sha, result: verdict.result, text: verdict.text.slice(0, 140), at: new Date(now()).toISOString(), attempts, told: !last }].slice(-400);
    if (verdict.pass && run.tip) {
      const total = (pass: number[]) => pass.reduce((sum, value) => sum + value, 0), from = current.baselines.length ? total(current.baselines.at(-1)!.pass) : 0, to = total(verdict.pass);
      current.baselines = [...current.baselines.filter(row => row.sha !== run.sha), { sha: run.sha, plan: run.plan, pass: verdict.pass, dropped: to < from * 0.9 ? { from, to } : null }].slice(-30);
    }
  }); };
  const discard = async (files: readonly string[]) => { for (const file of files) await claude("DELETE", `files/${file}`).catch(() => undefined); };
  // KONG's code must not stay uploaded: also when a round died, and also while everything is stopped. `all` = whatever its age.
  const cleaned = async (all: boolean) => { try {
    let page: string | null = null, pages = 0, left = false; const old: string[] = [];
    do { const part: Json = await claude("GET", `files?limit=100${page ? `&page=${encodeURIComponent(page)}` : ""}`); for (const file of part.data ?? []) if (String(file.filename).startsWith(FILES) && (all || now() - Date.parse(file.created_at) > 3 * 3_600_000 && !state.active?.files.includes(file.id))) old.push(file.id); page = part.next_page ?? null; } while (page && ++pages < 200);
    for (const file of old) await claude("DELETE", `files/${file}`).catch(error => { if (!(error instanceof Refused && error.status === 404)) left = true; });
    return !left && !page;
  } catch { return false; /* tried again in the next round */ } };
  // First, so that nothing that fails below keeps them there. A session has its own copy, which goes with it.
  if (off && state.uploads && await cleaned(true)) state = await change(current => { current.uploads = false; });
  const forget = async () => { for (const row of state.kept.filter(item => off || Date.parse(item.until) <= now())) {
    const gone = await claude("DELETE", `sessions/${row.id}`).then(() => true, error => error instanceof Refused && error.status === 404);
    if (gone) state = await change(current => { current.kept = current.kept.filter(item => item.id !== row.id); });
  } };
  await forget();
  const session = async (key: string, since: string, agentId = state.setup?.agentId): Promise<Json | undefined> => agentId ? (await claude("GET", `sessions?agent_id=${agentId}&include_archived=true&limit=100&created_at[gte]=${encodeURIComponent(new Date(Date.parse(since) - 60_000).toISOString())}`)).data?.find((row: Json) => row.metadata?.check === key) : undefined;
  if (state.active) {
    let run = state.active; const age = now() - Date.parse(run.startedAt);
    if (!run.sessionId) {
      // The round died, or the answer to "create" was lost. The platform knows whether the session exists; it is never created twice.
      const found = await session(run.key, run.startedAt);
      if (found) { state = await change(current => { if (current.active?.key === run.key) current.active.sessionId = found.id; }); run = state.active!; }
      else if (age < LOST_MS) return { kongChecks: "unconfirmed" as const };
      else { await deps.money.settle(run.key, 0, `not-created:${run.key}`); await finish(run, { result: "error", text: "No se hicieron: la máquina no llegó a arrancar." }); await discard(run.files);
        state = await change(current => { current.ghosts = [...current.ghosts, { key: run.key, at: run.startedAt, agentId: state.setup!.agentId }].slice(-10); }); }
    }
    if (run.sessionId) {
      const seen = await claude("GET", `sessions/${run.sessionId}`).catch(error => { if (error instanceof Refused && error.status === 404) return null; throw error; });
      // Somebody deleted it. What it cost cannot be known any more, so all that was set aside counts as spent.
      if (!seen) { await deps.money.settle(run.key, KONG_API_CHECK_HOLD_MICRO_USD, run.sessionId); await finish(run, { result: "error", text: "No se hicieron: la sesión ya no existe." }); await discard(run.files); }
      else {
      if (seen.status === "running" || seen.status === "rescheduling") { if (!off && age < LIMIT_MS) return { kongChecks: "running" as const }; await claude("POST", `sessions/${run.sessionId}/events`, { events: [{ type: "user.interrupt" }] }); return { kongChecks: "stopping" as const }; }
      const events: KongSessionEvent[] = []; let page: string | null = null, pages = 0;
      do { const part: Json = await claude("GET", `sessions/${run.sessionId}/events?limit=100&order=asc${page ? `&page=${encodeURIComponent(page)}` : ""}`); events.push(...part.data); page = part.next_page ?? null; } while (page && ++pages < 10);
      const verdict: KongCheckVerdict = page || seen.metadata?.check !== run.key ? { result: "error", text: "No se hicieron: el registro está incompleto." } : judgeKongSession(run, events), listed = kongCheckCost(seen.usage);
      // Without a price the money stays set aside. After two hours the whole of it counts as spent.
      if (listed === null && age < PRICE_WAIT_MS) return { kongChecks: "cost_unknown" as const };
      await deps.money.settle(run.key, listed ?? KONG_API_CHECK_HOLD_MICRO_USD, run.sessionId);
      await finish(run, verdict);
      await discard(run.files);
      }
    }
  }
  // A session that appears after it was given up is stopped, paid for and deleted.
  for (const ghost of state.ghosts) try {
    const late = await session(ghost.key, ghost.at, ghost.agentId);
    if (!late) { if (now() - Date.parse(ghost.at) > GHOST_MS) state = await change(current => { current.ghosts = current.ghosts.filter(row => row.key !== ghost.key); }); continue; }
    if (late.status === "running" || late.status === "rescheduling") { await claude("POST", `sessions/${late.id}/events`, { events: [{ type: "user.interrupt" }] }); continue; }
    const key = `${ghost.key}:late`, held = await deps.money.hold(key, KONG_API_CHECK_HOLD_MICRO_USD).catch(() => false);
    // Its cost is written down first. When that is refused for a whole day the session is deleted all the same.
    if (!held && now() - Date.parse(ghost.at) <= GHOST_MS) continue;
    if (held) await deps.money.settle(key, kongCheckCost(late.usage) ?? KONG_API_CHECK_HOLD_MICRO_USD, late.id);
    state = await change(current => { current.ghosts = current.ghosts.filter(row => row.key !== ghost.key); current.kept.push({ id: late.id, until: new Date(now()).toISOString() }); });
  } catch { /* looked at again in the next round */ }
  await forget();
  // Off: only settled, nothing new.
  if (off) return { kongChecks: kongChecksPending(state) ? "stopping" as const : "stopped" as const };
  await cleaned(false);
  // 2. Marks on the commits. A failed write is tried again; until it is there nobody believes the result.
  let marks: "ok" | "not_written" = "ok";
  for (const row of state.done.filter(item => !item.told).slice(-5)) try {
    await github("POST", `statuses/${row.sha}`, { state: row.result, context: KONG_API_CHECK_CONTEXT, description: row.text });
    state = await change(current => { const own = current.done.find(item => item.sha === row.sha); if (own) own.told = true; });
  } catch { marks = "not_written"; }

  // 3. The next commit: what is about to be published first, then the newest pull requests.
  if (state.halted?.version === version) return { kongChecks: "halted" as const, code: state.halted.code };
  if (state.kept.length >= KEPT_MAX) return { kongChecks: "sessions_not_deleted" as const };
  const day = new Date(now()).toISOString().slice(0, 10), limit = Math.min(40, Math.max(1, Number.parseInt(env.KONG_API_CHECKS_PER_DAY || "10", 10) || 10)), started = state.day === day ? state.started : 0;
  if (marks !== "ok") return { kongChecks: marks }; if (started >= limit) return { kongChecks: "daily_limit" as const, started };
  const pendingRun = (sha: string) => { const row = state.done.find(item => item.sha === sha); return !row || (row.result === "error" && row.attempts < KONG_API_CHECK_ATTEMPTS && now() - Date.parse(row.at) >= KONG_API_CHECK_RETRY_MS); };
  const tip = (await github("GET", `git/ref/heads/${branch!.split("/").map(encodeURIComponent).join("/")}`)).object?.sha, pulls = await github("GET", `pulls?state=open&base=${encodeURIComponent(branch!)}&sort=updated&direction=desc&per_page=50`) as unknown as Json[];
  const heads = pulls.filter(pull => pull.head?.repo?.full_name === KONG_REPAIR_REPOSITORY && pull.base?.ref === branch && now() - Date.parse(pull.updated_at) < RECENT_MS).map(pull => pull.head.sha), sha = [tip, ...heads].find(item => SHA.test(item) && pendingRun(item));
  if (!sha) return { kongChecks: "nothing_new" as const, started };
  const jobs: KongCheckJob[] = [];
  for (const file of (await github("GET", `contents/.github/workflows?ref=${tip}`) as unknown as Json[]).filter(item => /\.ya?ml$/.test(item.name)).sort((a, b) => a.name.localeCompare(b.name))) { const read = await github("GET", `contents/${file.path.split("/").map(encodeURIComponent).join("/")}?ref=${tip}`); jobs.push(...readKongWorkflow(Buffer.from(read.content, "base64").toString("utf8"))); }
  if (jobs.length !== EXPECTED_JOBS) throw Error("KONG_CHECK_PLAN_JOBS");
  // A pull request is measured against what the published version really ran with these same commands. Unknown = wait for it.
  // Only against one that it contains: a newer version may have more tests, or other commands, that it cannot have yet.
  const plan = hash(jobs), measured = state.baselines.filter(row => row.plan === plan), isTip = sha === tip;
  if (!isTip && !measured.length) return { kongChecks: "no_baseline" as const, started };
  const floor = isTip ? null : await kongFloor(state, plan, async base => github("GET", `compare/${base}...${sha}?per_page=1`).then(read => ["ahead", "identical"].includes(read.status), error => { if (error instanceof Refused && error.status === 404) return false; throw error; }));
  if (!isTip && !floor) { await change(current => { current.done = [...current.done.filter(row => row.sha !== sha), { sha, result: "behind" as const, text: "Hay que actualizarla con la versión publicada; no se ha probado.", at: new Date(now()).toISOString(), attempts: 1, told: true }].slice(-400); }); return { kongChecks: "needs_update" as const, started }; }
  const atLeast = isTip ? jobs.map((_, index) => measured.at(-1)?.pass[index] ? 1 : 0) : floor!.pass;
  const wanted = hash([AGENT, ENVIRONMENT]); let setup = state.setup?.hash === wanted ? state.setup : null;
  if (!setup) { setup = { hash: wanted, environmentId: (await claude("POST", "environments", ENVIRONMENT)).id, agentId: (await claude("POST", "agents", AGENT)).id }; const made = setup; state = await change(current => { current.setup = made; }); }
  const upload = async (name: string, file: Blob) => { const form = new FormData(); form.set("file", file, `${FILES}${name}`); return String((await claude("POST", "files", form)).id); };
  const files: string[] = [], text = (value: string) => new Blob([value], { type: "text/plain" });
  if (!state.uploads) state = await change(current => { current.uploads = true; });
  try { files.push(await upload("runner.py", text(deps.runner))); files.push(await upload("plan.json", text(JSON.stringify({ sha, source: "source.tar", jobs })))); files.push(await deps.source(sha, file => upload("source.tar", file))); }
  catch (error) { await discard(files); if (/^KONG_CHECK_SOURCE_TOO_LARGE$/.test((error as Error).message) || (error instanceof Refused && error.status === 413)) { await change(current => { current.halted = { code: "SOURCE_TOO_LARGE", version }; }); return { kongChecks: "halted" as const, code: "SOURCE_TOO_LARGE" }; } throw error; }
  const commands = { start: command("start"), wait: command("wait") };
  // Claimed before spending: two jobs at once, or a crash, never start the same commit twice.
  const key = `kong-check:${sha}:${hash([sha, files, now()]).slice(0, 12)}`; let mine = false;
  state = await change(current => { mine = !current.active; if (!mine) return; current.active = { sha, key, startedAt: new Date(now()).toISOString(), tip: isTip, plan, jobs: jobs.map(job => job.steps.length), atLeast, commands, files, sessionId: null }; current.started = current.day === day ? current.started + 1 : 1; current.day = day; });
  if (!mine) { await discard(files); return { kongChecks: "busy" as const }; }
  const drop = async () => { await change(current => { if (current.active?.key === key) current.active = null; }); await discard(files); };
  if (!await deps.money.hold(key, KONG_API_CHECK_HOLD_MICRO_USD).catch(() => false)) { await deps.money.settle(key, 0, `not-started:${key}`); await drop(); return { kongChecks: "no_budget" as const, started }; }
  let made: Json;
  try { made = await claude("POST", "sessions", { agent: setup.agentId, environment_id: setup.environmentId, title: "KONG checks", metadata: { check: key }, budget: { type: "limit", max_list_cost: { amount: String(KONG_API_CHECK_BUDGET_CENTS), currency: "USD" } },
    resources: ["runner.py", "plan.json", "source.tar"].map((name, index) => ({ type: "file", file_id: files[index], mount_path: `/${MOUNT}/${name}` })),
    initial_events: [{ type: "user.message", content: [{ type: "text", text: `First command:\n${commands.start}\n\nSecond command:\n${commands.wait}` }] }] }); }
  catch (error) {
    // A plain refusal created nothing. Anything else is looked up in the next round.
    if (error instanceof Refused && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 409) { await deps.money.settle(key, 0, `refused:${key}`); await drop(); return { kongChecks: "refused" as const, http: error.status }; }
    return { kongChecks: "unconfirmed" as const };
  }
  await change(current => { if (current.active?.key === key) current.active.sessionId = made.id; });
  return { kongChecks: "started" as const, started: started + 1 };
}
