// Door for a clock that is not GitHub: one authenticated call starts the technical team's round in this server. Off unless this is
// the published app with KONG_TECH_TEAM_WEB_ENABLED=true. The clock is KONG's always-on server, which signs with a key made
// from the read token that both already have; any other clock may use a token of its own. A caller can only ask for the same bounded round, which has one turn
// at a time and its own half hour (server/kong-round.ts). Answers carry fixed codes and counts only.
//
// This app has processor time only while it answers a request, and a request may not last more than 30 seconds. A round
// takes longer, so the last thing a waiting call does is to ask itself once more: there is always one open until it ends.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Express, Request } from "express";
import { z } from "zod";
import { kongGithubPossible, kongStepsHere, kongStepsMissing } from "./kong-cloud-steps";
import { kongReleaseBranch } from "./kong-release-lane";
import { kongRoundFailure, type KongRoundResult, type KongRoundSeen } from "./kong-round";
import type { KongRefusal } from "./kong-round-runners";
import { kongTechWebEnabled, startConfiguredKongTechTeam } from "./kong-tech-team-web";
import { getAuthenticatedCurrentUserId, getSystemUserId } from "./user-context";

export const KONG_ROUND_PATH = "/api/integrations/kong/round";
export const KONG_WAKE_HEADER = "x-kong-round-signature";
export const KONG_ROUND_HOLD_MS = 10_000;
const OVERLAP_MS = 1_500;
/** A little more than the round's own limit (server/kong-round.ts), in case even that one cannot act. */
export const KONG_ROUND_WAIT_MS = 6 * 60_000, KONG_STEPS_WAIT_MS = 12 * 60_000, KONG_STEPS_FORGET_MS = 60 * 60_000, HUB_TICK_WAIT_MS = 4 * 60_000;
/** "Busy" = GitHub's job has the turn, for 7 minutes at most (KONG_ROUND_TURN_MS). Four looks, two minutes apart, outlast it. */
export const KONG_ROUND_BUSY_MS = 2 * 60_000, KONG_ROUND_BUSY_LOOKS = 4;
/** A visit of the scouts starts nothing new after 100 seconds (server/scouts-kong-visit.ts). */
export const SCOUTS_WAIT_MS = 5 * 60_000;
export const KONG_ROUND_SELF_CALLS = Math.ceil((KONG_ROUND_WAIT_MS + KONG_STEPS_WAIT_MS) / KONG_ROUND_HOLD_MS);
type Env = Readonly<Record<string, string | undefined>>;
type Last = { result: KongRoundResult } | { failed: string };

const token = (env: Env) => { const value = env.KONG_ROUND_CLOCK_TOKEN?.trim() || ""; return /^[\x21-\x7e]{32,}$/.test(value) ? value : null; };
const origin = (env: Env) => { try { const url = new URL(env.PUBLIC_BASE_URL?.trim() || ""); return url.protocol === "https:" && !url.username && !url.password ? url.origin : null; } catch { return null; } };
export const kongRoundHere = (env: Env) => kongTechWebEnabled(env);
/** Not the token itself: a key made from it that is worth nothing anywhere else. KONG makes the same one. */
export const kongWakeKey = (readToken: string | undefined) => { const value = readToken?.trim() || ""; return value.length >= 32 ? createHmac("sha256", value).update("kong-round-wake-v1").digest("hex") : null; };
const shared = (env: Env) => kongWakeKey(env.KONG_OFFICE_READ_TOKEN);
/** What this server lacks to do the whole round. A half-configured server must not take the turn from the one that has everything. */
export function kongRoundMissing(env: Env): string[] {
  return [...(origin(env) ? [] : ["PUBLIC_BASE_URL"]), ...["DEFAULT_USER_ID", "DATABASE_URL"].filter(name => !env[name]?.trim()), ...(shared(env) ? [] : ["KONG_OFFICE_READ_TOKEN"]),
    ...(kongGithubPossible(env) ? [] : ["KONG_FACTORY_GITHUB_TOKEN"]), ...(env.KONG_REPAIR_BRIDGE_ENABLED === "true" ? [] : ["KONG_REPAIR_BRIDGE_ENABLED"]), ...(kongReleaseBranch(env) ? [] : ["KONG_RELEASE_BRANCH"])];
}
const digest = (value: string) => createHash("sha256").update(value).digest(), sign = (raw: string | Buffer, secret: string) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
/** Strict, short-lived and with its own event names. */
const envelope = z.object({ schemaVersion: z.literal("1"), eventType: z.enum(["kong_round_wake", "kong_round_follow"]), issuedAt: z.string().datetime(), expiresAt: z.string().datetime() }).strict();
export const signedCall = (eventType: z.infer<typeof envelope>["eventType"], secret: string, now: number) => { const body = JSON.stringify({ schemaVersion: "1", eventType, issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 5 * 60_000).toISOString() }); return { body, signature: sign(body, secret) }; };
/** Who calls: a clock, this server following its own round, or nobody we know. */
export function kongRoundCaller(env: Env, call: { authorization: unknown; signature: unknown; raw: unknown; body: unknown }, now: number): "clock" | "self" | null {
  const own = token(env), secret = shared(env);
  if (own && typeof call.authorization === "string" && timingSafeEqual(digest(call.authorization), digest(`Bearer ${own}`))) return (call.body as { follow?: unknown } | undefined)?.follow === true ? "self" : "clock";
  if (!secret || typeof call.signature !== "string" || !Buffer.isBuffer(call.raw) || !call.raw.length || call.raw.length > 1024 || !timingSafeEqual(digest(call.signature), digest(sign(call.raw, secret)))) return null;
  try { const { eventType, issuedAt, expiresAt } = envelope.parse(JSON.parse(call.raw.toString("utf8"))), from = Date.parse(issuedAt), to = Date.parse(expiresAt);
    return from <= now + 30_000 && to > now && to > from && to - from <= 600_000 ? eventType === "kong_round_wake" ? "clock" : "self" : null; } catch { return null; }
}

export function registerKongRoundRoutes(app: Express, options: { env?: Env; run?: () => Promise<KongRoundResult>; steps?: () => Promise<Record<string, string>>; /** "Scouts KONG", after the round and apart from it. Null = off. */ scouts?: (() => Promise<Record<string, unknown> | null>) | null; last?: () => Promise<KongRoundSeen>; problems?: () => Promise<KongRefusal[]>; stopped?: (missing: string[]) => Promise<void>; timer?: boolean; now?: () => number; owner?: (req: Request) => boolean; fetch?: typeof fetch; holdMs?: number; overlapMs?: number; roundMs?: number; stepsMs?: number; scoutsMs?: number; forgetMs?: number; busyMs?: number; hub?: () => Promise<unknown>; hubMs?: number } = {}) {
  const env = options.env ?? process.env, now = options.now ?? Date.now, wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });
  const run = options.run || (async () => (await import("./kong-round")).runConfiguredKongRound(process.env, line => console.log(JSON.stringify(line))));
  const last = options.last || (async () => (await import("./kong-round")).readKongRound(await (await import("./agent-council-store")).getCouncilStore(), getSystemUserId(), env));
  const problems = options.problems || (async () => (await import("./kong-round")).kongProblems(process.env));
  // Said on the phone too: a server that is half configured would otherwise be silent for good.
  const stopped = options.stopped || (async (missing: string[]) => { const { kongStopMissing, tellConfiguredKongStopped } = await import("./kong-round-stopped"); await tellConfiguredKongStopped(env, kongStopMissing(missing)); });
  const owner = options.owner || ((req: Request) => { const id = getAuthenticatedCurrentUserId(req); return !!id && id === getSystemUserId(); });
  const steps = options.steps || (async () => (await import("./kong-cloud-steps")).runKongCloudSteps(process.env));
  const scouts = options.scouts !== undefined ? options.scouts : !options.run ? async () => (await import("./scouts-kong-visit")).runConfiguredScouts(process.env) : null; let scouting: Promise<unknown> | null = null;
  // The Social Hub lives in this same app and sleeps with it. The same clock gives it its visit, always after KONG's round.
  // "Redes KONG" goes first: what the owner approved is in the queue before the hub looks at it.
  const hub = options.hub || (async () => { const redes = env.KONG_SOCIAL_ENABLED === "true" ? await (await import("./kong-social-runtime")).runConfiguredKongSocial() : undefined, tick = env.SOCIAL_HUB_SCHEDULER === "on" ? await (await import("./social-hub/routes")).runSocialHubTick() : undefined; return { ...tick, ...redes }; });
  let running: Promise<Last> | null = null, selfOpen = 0, selfAsked = 0, again: ReturnType<typeof setTimeout> | null = null, looks = 0, hubDue = false;
  // Nothing here waits for ever: past its limit a job is no longer waited for, so nobody keeps the server awake for it.
  const within = <T,>(job: Promise<T>, ms: number, late: T) => { let timer: ReturnType<typeof setTimeout>; return Promise.race([job, new Promise<T>(resolve => { timer = setTimeout(() => resolve(late), ms); })]).finally(() => clearTimeout(timer)); };
  // Repairs and tests come after a round done here, and apart from it: they can be late, run out of money or fail, and the next
  // round still starts. One that hangs is not started again for an hour; then it is given up, so
  // that repairs do not stop until somebody restarts the app. A second one can never take the same repair or pay for the same test.
  const later = (here: () => boolean, work: () => Promise<unknown>, ms: number, failed?: string) => { let alive: symbol | null = null, since = 0; const self = { waiting: null as Promise<null> | null, start() {
    if (!here() || (alive && Date.now() - since < (options.forgetMs ?? KONG_STEPS_FORGET_MS))) return; const mine = alive = Symbol(); since = Date.now();
    const job = Promise.resolve().then(work).then(line => { console.log(JSON.stringify(line)); return null; }, () => { if (failed) console.warn(failed); return null; }).finally(() => { if (alive === mine) alive = null; });
    const waiting = self.waiting = within<null>(job, ms, null).finally(() => { if (self.waiting === waiting) self.waiting = null; }); } }; return self; };
  const stepsJob = later(() => kongStepsHere(env), steps, options.stepsMs ?? KONG_STEPS_WAIT_MS);
  // It starts whatever KONG's round did (ended, failed, hung, busy, not due) and nobody waits for it before answering for KONG.
  const hubJob = later(() => env.SOCIAL_HUB_SCHEDULER === "on" || env.KONG_SOCIAL_ENABLED === "true", async () => ({ socialHub: await hub() }), options.hubMs ?? HUB_TICK_WAIT_MS, "Social Hub: visit not finished");
  const after = () => stepsJob.waiting ?? hubJob.waiting;
  // The scouts use the same clock but never the round's time: they start when it has ended, one visit at a time, and a visit that
  // hangs or fails is nobody else's problem. The next round starts whether they are done or not.
  const startScouts = () => { if (!scouts || scouting) return; const job = Promise.resolve().then(scouts).then(line => { if (line) console.log(JSON.stringify(line)); }, () => { console.log('{"scouts":"failed"}'); }); scouting = within<unknown>(job, options.scoutsMs ?? SCOUTS_WAIT_MS, null).finally(() => { scouting = null; }); };
  /** `look`: only looking again after a busy turn. The hub had its visit with the first one, so a look gives it none of its own. */
  const start = (look = false) => { if (!look) hubDue = true; if (running) return running; if (!after()) selfAsked = 0;
    return running = within<Last>(Promise.resolve().then(run).then(result => ({ result }), error => ({ failed: kongRoundFailure(error) })), options.roundMs ?? KONG_ROUND_WAIT_MS, { failed: "KONG_ROUND_TIMEOUT" })
      .then(ended => { running = null; if ("result" in ended && ended.result.kongTech === "ran") stepsJob.start(); startScouts(); lookAgain(ended); if (hubDue) { hubDue = false; hubJob.start(); } return ended; }); };
  // The other clock was working: what it leaves stored (at ten, the report) is sent as soon as it ends, not at the next quarter of
  // an hour. It is the same round with the same turn, so nothing can be sent twice. It keeps nobody awake: asleep, the next call does it.
  const lookAgain = (ended: Last) => { if (again) return; if (!("result" in ended) || ended.result.kongTech !== "busy" || looks >= KONG_ROUND_BUSY_LOOKS) { looks = 0; return; }
    looks++; again = setTimeout(() => { again = null; void visit(true); }, options.busyMs ?? KONG_ROUND_BUSY_MS); again.unref(); };
  /** A round that nobody is waiting for: this server keeps itself awake until it ends. */
  const visit = async (look = false) => { const job = start(look), awake = setInterval(() => { if (running || after() || scouting) askMyself(false); else clearInterval(awake); }, options.holdMs ?? 5_000); awake.unref(); askMyself(false);
    const ended = await job; if (!("result" in ended) || !["not_due", "busy"].includes(ended.result.kongTech) || ended.result.messagesSent) console.log(JSON.stringify("result" in ended ? ended.result : { kongTech: ended.failed })); };
  /** One chain at a time, whoever is waiting, and never more calls than the limits above can need. */
  const askMyself = (inChain: boolean) => { if (selfOpen > (inChain ? 1 : 0) || selfAsked >= KONG_ROUND_SELF_CALLS) return; selfAsked++; selfOpen++;
    const own = token(env), signed = own ? null : signedCall("kong_round_follow", shared(env)!, now());
    void (options.fetch ?? fetch)(origin(env)! + KONG_ROUND_PATH, { method: "POST", redirect: "error", signal: AbortSignal.timeout(28_000),
      headers: { "Content-Type": "application/json", ...(signed ? { [KONG_WAKE_HEADER]: signed.signature } : { Authorization: `Bearer ${own}` }) }, body: signed?.body ?? '{"follow":true}' }).then(response => response.body?.cancel()).catch(() => undefined).finally(() => { selfOpen--; }); };

  app.post(KONG_ROUND_PATH, async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!kongRoundHere(env)) return res.status(503).json({ code: "KONG_ROUND_DISABLED" });
    const caller = kongRoundCaller(env, { authorization: req.get("authorization"), signature: req.get(KONG_WAKE_HEADER), raw: (req as { rawBody?: unknown }).rawBody, body: req.body }, now());
    if (!caller) return res.status(401).json({ code: "KONG_ROUND_UNAUTHORIZED" });
    // KONG's round lacks a setting: the hub still gets its visit, and the answer for KONG stays the same.
    if (kongRoundMissing(env).length) {
      if (caller === "clock") { if (!hubJob.waiting) selfAsked = 0; hubJob.start(); }
      if (hubJob.waiting) await Promise.race([hubJob.waiting, wait(options.holdMs ?? KONG_ROUND_HOLD_MS)]);
      if (hubJob.waiting && origin(env)) { askMyself(caller === "self"); await wait(options.overlapMs ?? OVERLAP_MS); }
      return res.status(503).json({ code: "KONG_ROUND_NOT_CONFIGURED" });
    }
    // "follow" only waits. It never starts a round, so asking itself cannot go on for ever.
    const current = caller === "self" ? running ?? after() ?? scouting : start();
    if (!current) return res.json({ state: "idle" });
    const ended = await Promise.race<Last | null>([current as Promise<Last | null>, wait(options.holdMs ?? KONG_ROUND_HOLD_MS).then(() => null)]);
    if (running || after() || scouting) { askMyself(caller === "self"); await wait(options.overlapMs ?? OVERLAP_MS); }
    if (!ended) return running || after() || scouting ? res.status(202).json({ state: "running" }) : res.json({ state: "idle" });
    return "failed" in ended ? res.status(500).json({ state: "failed", code: ended.failed }) : res.json({ state: "ended", ...ended.result });
  });
  /** For the owner, signed in: is it on, what is missing (names only), why it refuses, who did the last round and whether last night's report went out. `differs`: watched differently by GitHub, so this server waits. */
  app.get("/api/kong-round", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!owner(req)) return res.status(403).json({ code: "KONG_TECH_OWNER_REQUIRED" });
    try { return res.json({ enabled: kongRoundHere(env), missing: kongRoundMissing(env), stepsMissing: kongStepsMissing(env), notMeasured: env.KONG_WATCH_PRIVATE_DOORS?.trim() ? [] : ["KONG_WATCH_PRIVATE_DOORS"], running: !!(running || after()), refused: kongRoundHere(env) && !kongRoundMissing(env).length ? await problems() : [], ...await last() }); }
    catch { return res.status(503).json({ code: "KONG_ROUND_UNAVAILABLE" }); }
  });
  // While the app is awake its own timer helps. What it starts is kept awake in the same way, also if the first call to itself fails.
  if (options.timer ?? !options.run) startConfiguredKongTechTeam(env, async () => {
    const missing = kongRoundMissing(env); if (missing.length) { console.warn(`KONG technical team: not configured (${missing.join(", ")})`); await stopped(missing); return; }
    await visit();
  });
}
