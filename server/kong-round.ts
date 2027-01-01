// One round of the technical team, whoever starts it: the GitHub job or this app's own server (server/kong-round-routes.ts).
// Both go through the same turn in the database, so a round is never done twice, never overlaps and is recovered when its
// machine dies. The rules of the round itself stay in server/kong-tech-team.ts.
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { kongTechStateSchema, parseKongTechState } from "@shared/kong-tech-team";
import type { RepairStore } from "./kong-repair-bridge";
import { kongTechNamespace, runKongTechTeam, type KongTechDeps } from "./kong-tech-team";
import { kongLastNight, kongLastNightText, type KongLastNight } from "./kong-last-night";
import { configuredKongSigns, kongRunnersProblem, signKongRunner, type KongRefusal } from "./kong-round-runners";

type Env = Readonly<Record<string, string | undefined>>;
export const KONG_ROUND_LIMIT_MS = 5 * 60_000;
/** Longer than the limit: a round that is still allowed to write always holds the turn. */
export const KONG_ROUND_TURN_MS = 7 * 60_000;
/** How long what the other clock had switched on is still believed. */
export const KONG_ROUND_SETTINGS_MS = 2 * 3_600_000;
const END_MS = 10_000;
export const kongRoundNamespace = (owner: string) => JSON.stringify(["kong-tech-round-v1", owner]);
const id = z.string().max(64), settings = z.record(z.string().max(80));
const rowSchema = z.object({ version: z.literal(1), holder: z.string(), until: z.number(),
  /** Started and not finished. If its turn is over, that round was lost. */ open: z.boolean(),
  /** The last round really done, or that failed. Being told "not yet" is not one. */
  last: z.object({ at: z.string().datetime(), by: z.enum(["github", "web", "other"]), result: z.string().regex(/^[A-Za-z0-9_]{1,60}$/) }).strict().nullable(),
  /** Messages claimed by this kind of round, and those whose sending began. Claimed and not begun = certainly not sent. */
  claims: z.array(z.object({ claim: id, tag: id }).strict()).max(20), begun: z.array(id).max(20), retried: z.array(id).max(20),
  /** What each clock watches. If they differ, one opens alerts that the other deletes. */
  settings: z.record(z.object({ at: z.number(), values: settings }).strict()),
  /** Since when somebody is in charge of sending, and the last missing night that was told. */ messagesSince: z.string().datetime().nullable(), missedTold: z.string().max(10).nullable(),
  /** The differences between the two clocks that were already told. */ differsTold: z.string().max(400).nullable().default(null) }).strict();
type Row = z.infer<typeof rowSchema>;
export type KongRoundLast = Row["last"];
export type KongRoundResult = { kongTech: string } & Record<string, unknown>;
export type KongRoundDeps = { owner: string; store: RepairStore; env: Env; now: () => number;
  /** Everything that writes gets this store, which stops when the time is over. */ team: (store: RepairStore) => Promise<KongTechDeps>;
  /** Reads KONG's errors first, so that the round sees a fresh reading. It never stops the round. */
  pull?: () => Promise<Record<string, unknown>>;
  /** Reasons not to do the round here (server/kong-round-runners.ts). */ gate?: () => Promise<string[]>; log?: (line: Record<string, unknown>) => void; limitMs?: number; endMs?: number };
const empty = (): Row => ({ version: 1, holder: "", until: 0, open: false, last: null, claims: [], begun: [], retried: [], settings: {}, messagesSince: null, missedTold: null, differsTold: null });
const parseRow = (raw: string | null): Row => raw ? rowSchema.parse(JSON.parse(raw)) : empty();
const coded = (code: string) => Object.assign(Error(code), { code });
export const kongRoundFailure = (error: unknown) => { const code = (error as { code?: unknown })?.code; return typeof code === "string" && /^[A-Z0-9_]{2,40}$/.test(code) ? code : (error as Error)?.name === "ZodError" ? "STATE_INVALID" : "UNEXPECTED"; };
export const kongRoundBy = (env: Env) => env.GITHUB_ACTIONS === "true" ? "github" as const : env.REPLIT_DEPLOYMENT || env.REPL_ID ? "web" as const : "other" as const;
/** Only what decides which alerts exist. Messages and repairs may be on in one place only. */
export function kongRoundSettings(env: Env): Record<string, string> {
  const doors = env.KONG_WATCH_PRIVATE_DOORS?.trim();
  return { ...Object.fromEntries(["KONG_TECH_WATCH_V2", "KONG_WATCH_SIGNALS", "KONG_WATCH_AREAS", "KONG_API_CHECKS_ENABLED", "KONG_REPAIR_LANE_V2"].map(name => [name, String(env[name] === "true")])),
    KONG_RELEASE_BRANCH: createHash("sha256").update(env.KONG_RELEASE_BRANCH?.trim() || "").digest("hex").slice(0, 12), KONG_WATCH_PRIVATE_DOORS: doors ? createHash("sha256").update(doors).digest("hex").slice(0, 12) : "none" };
}
/** Names that are not the same in the other clock, while it is known to be working. */
function differences(row: Row, env: Env, now: number): string[] {
  const mine = kongRoundSettings(env), other = Object.entries(row.settings).filter(([by, item]) => by !== kongRoundBy(env) && now - item.at < KONG_ROUND_SETTINGS_MS);
  return [...new Set(other.flatMap(([, item]) => Object.keys(mine).filter(name => item.values[name] !== mine[name])))];
}
/** What GitHub's job had on decides what is stored, so it also decides what is told of it. Only the switches: the rest is a mark. */
function asOther(row: Row, env: Env): Env {
  return { ...env, ...Object.fromEntries(Object.entries(row.settings.github?.values ?? {}).filter(([, value]) => value === "true" || value === "false")) };
}
const anotherWorks = (row: Row, env: Env, now: number) => Object.entries(row.settings).some(([by, item]) => by !== kongRoundBy(env) && now - item.at < KONG_ROUND_SETTINGS_MS);
export const kongDiffersText = (names: readonly string[]) => `KONG · GitHub y Replit no vigilan lo mismo\nDistinto: ${names.join(", ")}.\nMientras tanto mide GitHub, y Replit solo te manda lo que ya está guardado. Hay que ponerlo igual en los dos lados.`;
export type KongRoundSeen = { last: KongRoundLast; differs: string[]; lastNight: KongLastNight | null };
export async function readKongRound(store: Pick<RepairStore, "read">, owner: string, env: Env = {}, now = Date.now()): Promise<KongRoundSeen> {
  const row = parseRow(await store.read(kongRoundNamespace(owner))), state = parseKongTechState(await store.read(kongTechNamespace(owner)));
  return { last: row.last, differs: differences(row, env, now), lastNight: kongLastNight(state, row.messagesSince, now, (differences(row, env, now).length ? asOther(row, env) : env).KONG_TECH_WATCH_V2 === "true") };
}

export async function runKongRound(deps: KongRoundDeps): Promise<KongRoundResult> {
  if (deps.env.KONG_TECH_TEAM_ENABLED !== "true") return { kongTech: "disabled" };
  const holder = randomUUID(), namespace = kongRoundNamespace(deps.owner), tech = kongTechNamespace(deps.owner), started = deps.now(), limit = deps.limitMs ?? KONG_ROUND_LIMIT_MS, by = kongRoundBy(deps.env);
  // After the limit nothing of this round is written any more, also when the machine was paused and wakes up later.
  let over = false, mine = false; const fence = () => { if (over || deps.now() - started >= limit) throw coded("KONG_ROUND_TIMEOUT"); };
  const own = (change: (row: Row) => void) => deps.store.transact(namespace, async raw => { const row = parseRow(raw); if (row.holder !== holder) throw coded("KONG_ROUND_TURN_LOST"); change(row); return JSON.stringify(rowSchema.parse(row)); });
  const store: RepairStore = { read: key => deps.store.read(key), transact: (key, change) => { fence(); return deps.store.transact(key, async raw => {
    fence(); const next = await change(raw);
    if (key !== tech) return next;
    // Written down before the claim itself exists, so that a claim of an older version is never taken for one of these.
    const before = new Set(raw ? parseKongTechState(raw).messages.map(row => row.claim) : []), fresh = parseKongTechState(next).messages.filter(row => row.state === "sending" && !before.has(row.claim));
    if (fresh.length) await own(row => { row.claims = [...row.claims, ...fresh.map(item => ({ claim: item.claim, tag: tagOf(item.key) }))].slice(-20); });
    return next;
  }); } };
  const end = (result: string, open: boolean) => own(row => {
    row.until = 0; row.open = open;
    if (!["not_due", "settings_differ"].includes(result)) row.last = { at: new Date(deps.now()).toISOString(), by, result };
  });
  const tells = deps.env.KONG_TECH_TEAM_MESSAGES_ENABLED === "true";
  const work = async (): Promise<KongRoundResult> => {
    const refused = await deps.gate?.() ?? []; if (refused.length) return { kongTech: "refused", reasons: refused };
    let previous = empty(), differs: string[] = [], env = deps.env;
    await deps.store.transact(namespace, async raw => {
      fence(); const row = parseRow(raw), at = deps.now();
      // An end further away than two turns cannot be real: it never blocks the rounds for good.
      mine = row.until <= at || row.until > at + 2 * KONG_ROUND_TURN_MS; previous = row;
      row.settings = { ...row.settings, [by]: { at, values: kongRoundSettings(deps.env) } };
      // The GitHub job has everything, so the other one is the one that waits.
      differs = by === "github" ? [] : differences(row, deps.env, at); if (differs.length) { env = asOther(row, deps.env); mine &&= tells; }
      return JSON.stringify(mine ? { ...row, holder, until: at + KONG_ROUND_TURN_MS, open: differs.length ? row.open : true, claims: [], begun: [], messagesSince: tells ? row.messagesSince ?? new Date(at).toISOString() : row.messagesSince } : row);
    });
    // It never measures while they differ. What is stored is still told: otherwise a night passes in silence.
    if (!mine) return differs.length ? { kongTech: "settings_differ", differs, messagesSent: 0 } : { kongTech: "busy" };
    fence();
    const unsent = previous.claims.filter(item => !previous.begun.includes(item.claim) && !previous.retried.includes(item.tag));
    if (previous.open || unsent.length) {
      if (unsent.length) await own(row => { row.retried = [...row.retried, ...unsent.map(item => item.tag)].slice(-20); });
      await store.transact(tech, async raw => { const state = parseKongTechState(raw);
        // A message that certainly never left is claimed again, once. One whose sending began is never repeated.
        state.messages = state.messages.filter(row => !(row.state === "sending" && unsent.some(item => item.claim === row.claim)));
        // The lost round had already used up its half hour. It is given back, so the nightly report is not late because of it.
        state.lastCheckAt = null; return JSON.stringify(kongTechStateSchema.parse(state)); });
    }
    if (deps.pull && !differs.length) deps.log?.(await deps.pull().catch(() => ({ kongRead: "failed" })));
    const team = await deps.team(store), { bridge, deliver } = team;
    const { state, ...counts } = await runKongTechTeam({ ...team, store, ...(differs.length ? { env, storedOnly: true } : {}),
      ...(bridge ? { bridge: async () => { const real = await bridge(); return real && { view: () => real.view(), receive: request => { fence(); return real.receive(request); } }; } } : {}),
      // Not sent for certain when the time is over or the mark could not be written; it is tried again.
      ...(deliver ? { deliver: async (message, tag) => { try { fence(); await own(row => { fence(); row.begun = [...row.begun, ...row.claims.filter(item => item.tag === tag).map(item => item.claim)].slice(-20); }); } catch { return false; } return deliver(message, tag); } } : {}) });
    const told = tells && deliver ? { ...await tellMissing(deliver, env.KONG_TECH_WATCH_V2 === "true"), ...await tellDiffers(deliver) } : {};
    return differs.length ? { kongTech: "settings_differ", differs, ...counts, ...told } : { kongTech: state, ...counts, ...told };
  };
  /** Marked before it is sent, so it is told once; taken back only when it certainly did not leave. */
  const tellMissing = async (deliver: NonNullable<KongTechDeps["deliver"]>, everyNight: boolean) => {
    const raw = await store.read(tech), at = deps.now(); let night: KongLastNight | null = null;
    await own(row => { fence(); night = kongLastNight(parseKongTechState(raw), row.messagesSince, at, everyNight); if (!night || night.state === "sent" || row.missedTold === night.day) night = null; else row.missedTold = night.day; });
    const missing = night as KongLastNight | null; if (!missing) return {};
    try { if (!await deliver(kongLastNightText(missing), tagOf(`sin-informe:${missing.day}`))) await own(row => { row.missedTold = null; }); } catch { /* unknown is never repeated */ }
    return { lastNight: missing.state };
  };
  /** Whoever has the messages says it, once for each set of names; after both were equal again, it is news again. */
  const tellDiffers = async (deliver: NonNullable<KongTechDeps["deliver"]>) => {
    let names: string[] = [];
    await own(row => { fence(); const at = deps.now(), seen = differences(row, deps.env, at).sort(); if (!seen.length) { if (anotherWorks(row, deps.env, at)) row.differsTold = null; return; } if (row.differsTold !== seen.join()) { row.differsTold = seen.join(); names = seen; } });
    if (!names.length) return {};
    try { if (!await deliver(kongDiffersText(names), tagOf(`distinto:${names.join()}`))) await own(row => { row.differsTold = null; }); } catch { /* unknown is never repeated */ }
    return { differsTold: true };
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Closing the turn has its own short limit: with the database hanging, the turn ends by itself.
  const closed = (job: Promise<unknown>) => { let stop: ReturnType<typeof setTimeout>; return Promise.race([job, new Promise(resolve => { stop = setTimeout(resolve, deps.endMs ?? END_MS); })]).finally(() => clearTimeout(stop)); };
  try {
    // One limit for everything, from the first question to the database.
    const running = work(); running.catch(() => undefined);
    const result = await Promise.race([running, new Promise<never>((_, reject) => { timer = setTimeout(() => { over = true; reject(coded("KONG_ROUND_TIMEOUT")); }, limit); })]);
    if (mine) await closed(end(result.kongTech, false));
    return result;
  } catch (error) {
    over = true; const code = kongRoundFailure(error);
    // Only a round that ran out of time is given back; any other failure waits for its next turn, as before.
    if (mine) await closed(end(code, code === "KONG_ROUND_TIMEOUT").catch(() => undefined));
    throw error;
  } finally { clearTimeout(timer); }
}
/** The same short name that the message gets when it is sent (server/kong-tech-team.ts). */
const tagOf = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 32);

/** KONG's code is read with the secret where there is one, else with Replit's existing GitHub connection (idea of pull request 678). */
export async function kongGithubToken(env: Env, connection: () => Promise<string | undefined> = async () => ((await (await (await import("./github-client")).getGitHubClient()).auth()) as { token?: string }).token): Promise<string | null> {
  const own = env.KONG_FACTORY_GITHUB_TOKEN?.trim(); if (own) return own;
  if (env.GITHUB_ACTIONS === "true") return null;
  try { return (await connection())?.trim() || null; } catch { return null; }
}

/** Why this app does not do the round, for the round itself and for the owner. */
export async function kongProblems(env: Env = process.env): Promise<KongRefusal[]> {
  const [{ getCouncilStore }, { getSystemUserId }] = await Promise.all([import("./agent-council-store"), import("./user-context")]);
  return kongRunnersProblem(await getCouncilStore(), { owner: getSystemUserId(), env, now: Date.now(), ...configuredKongSigns() });
}
/** The real wiring, the same for the GitHub job and for the server. */
export async function runConfiguredKongRound(env: NodeJS.ProcessEnv = process.env, log?: KongRoundDeps["log"]): Promise<KongRoundResult> {
  if (env.KONG_TECH_TEAM_ENABLED !== "true") return { kongTech: "disabled" };
  const [{ pullRepairSourcesInCloud }, { getKongRepairBridge }, { getCouncilStore }, { getSystemUserId }, { configuredKongTechTeam }] = await Promise.all([import("./kong-repair-pull"), import("./kong-repair-runtime"), import("./agent-council-store"), import("./user-context"), import("./kong-tech-team")]);
  const owner = getSystemUserId(), github = await kongGithubToken(env);
  // Half a round must not take the turn from the clock that can do it whole.
  const { kongStopResult, tellConfiguredKongStopped } = await import("./kong-round-stopped");
  if (!github && kongRoundBy(env) === "web") { await tellConfiguredKongStopped(env, kongStopResult("github_not_connected")); return { kongTech: "github_not_connected" }; }
  const store = await getCouncilStore(), by = kongRoundBy(env); let refused: KongRefusal[] = [];
  const result = await runKongRound({ owner, store, env, gate: async () => { await signKongRunner(store, { by, owner, env, now: Date.now() }); if (by === "web") refused = await kongProblems(env); return refused.map(item => item.code); }, now: Date.now, log, team: store => configuredKongTechTeam({ ...env, ...(github ? { KONG_FACTORY_GITHUB_TOKEN: github } : {}) }, store),
    pull: () => pullRepairSourcesInCloud(env, { bridge: getKongRepairBridge, store: getCouncilStore, owner }) });
  if (by === "web") await tellConfiguredKongStopped(env, refused);
  return result;
}
