// One round of the second watch, called by the KONG technical team after its own checks. It reads and writes only
// its own state; if anything here fails, the first watch and its messages go on as before.
import { applyKongWatchSignals, KONG_WATCH_MAX_GAP_MS, kongWatchStateSchema, parseKongWatchState, type KongWatchSignal, type KongWatchState } from "@shared/kong-watch-alerts";
import { readKongHealth, type KongTechHealth } from "@shared/kong-watch-health";
import { readKongNumbers, type KongDailyNumbers } from "@shared/kong-watch-numbers";
import { kongDoorsDue, readKongDoors, type KongDoor, type KongDoorResult } from "@shared/kong-watch-security";
import { KONG_RELEASE_DETAILS, proveKongChange, readKongRelease, type KongPending, type KongProof, type KongPull, type KongRelease } from "@shared/kong-watch-release";
import { kongScreensNamespace } from "@shared/kong-screens";
import { readKongScreens } from "@shared/kong-watch-screens";
import type { KongWatchGithub } from "./kong-watch-github";
import { KONG_SIGNALS_PREFIX } from "@shared/kong-watch-signals";
import { readKongSignalsRound } from "./kong-watch-signals";
import { kongTechDay, kongTechReportDue } from "@shared/kong-tech-team";
import type { RepairStore } from "./kong-repair-bridge";

export const kongWatchNamespace = (owner: string) => JSON.stringify(["kong-tech-watch-v2", owner]);
export const kongWatchV2 = (env: Readonly<Record<string, string | undefined>>) => env.KONG_TECH_WATCH_V2 === "true";
/** Two instances report slightly different start times; only a clearly later one is a new start. */
const NEW_START_MS = 90_000;
export const isNewKongStart = (previous: string | null, current: string | null) => !!previous && !!current && Date.parse(current) - Date.parse(previous) > NEW_START_MS;
export const latestKongStart = (previous: string | null, current: string | null) => !previous || isNewKongStart(previous, current) ? current ?? previous : previous;

export type KongWatchRound = { owner: string; store: RepairStore; now: number; sha: string | null; bootAt: string | null; health: KongTechHealth | null; numbers: KongDailyNumbers;
  release: KongRelease | null; branch: string | null; github?: KongWatchGithub;
  /** The steps read from the branch in this round, for the nightly report. */
  onPending?: (pending: KongPending) => void;
  /** Absent = the doors are not measured in this round. */
  probeDoors?: (doors: KongDoor[]) => Promise<KongDoorResult[]>; doors: { doors: KongDoor[]; privateList: boolean }; reportsSent: Array<{ day: string; text: string }> };
/** True when KONG runs another version, or started again, since the last round of this watch. Waits a little while it is starting. */
export async function kongWasPublished(options: { owner: string; store: RepairStore; probe: () => Promise<{ ready: boolean; answered?: boolean; sha: string | null; bootAt: string | null }>; sleep?: (ms: number) => Promise<void> }): Promise<boolean> {
  const sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  try {
    const last = parseKongWatchState(await options.store.read(kongWatchNamespace(options.owner))); if (!last.sha) return false;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await sleep(15_000);
      const now = await options.probe();
      if (now.ready) return (!!now.sha && now.sha !== last.sha) || isNewKongStart(last.bootAt, now.bootAt);
      // Starting is worth waiting for; not answering at all is not.
      if (now.answered === false) return false;
    }
  } catch { /* the next ordinary round decides */ }
  return false;
}
/** Each proof reads a handful of folders, so a few are made in each round and remembered. */
const PROOFS_PER_ROUND = 5, PULLS_PER_ROUND = 20;
async function readRelease(round: KongWatchRound, before: KongWatchState, startedAt: string | null) {
  const running = round.sha ?? before.sha, { github, branch } = round, pulls = new Map<number, KongPull>(), proofs = new Map<number, KongProof>(), tried = new Set<number>(), asked = new Set<number>();
  let pending: KongPending | null = null, reason = !github ? "sin acceso de lectura al código de KONG" : !branch ? "falta indicar qué rama se publica" : !running ? "KONG no dijo qué versión tiene publicada" : null;
  if (github && branch && running) try {
    pending = await github.pending(running, branch); round.onPending?.(pending);
    const known = new Map(before.release?.sha === running ? before.release.missing.map(row => [row.pr, row]) : []), inside = new Set(before.release?.sha === running ? before.release.inside : []);
    const open = pending.related ? pending.changes.filter(row => !inside.has(row.pr)).slice(0, KONG_RELEASE_DETAILS) : [];
    for (const change of open) { const old = known.get(change.pr); if (old?.security != null) pulls.set(change.pr, { base: branch, mergedAt: old.mergedAt, security: old.security }); if (old?.proof === "falta") proofs.set(change.pr, "falta"); }
    // What was asked least goes first, newest first, so those that cannot be read never keep the rest waiting.
    const reads = (pr: number) => known.get(pr)?.reads ?? 0;
    for (const { pr } of open.filter(row => !pulls.has(row.pr)).sort((a, b) => reads(a.pr) - reads(b.pr)).slice(0, PULLS_PER_ROUND)) { asked.add(pr); try { pulls.set(pr, await github.pull(pr)); } catch { /* not read = said as unknown */ } }
    // Each try takes its turn: what was tried least goes first, so changes that cannot be proved never keep the rest
    // waiting. Security goes ahead, with one place kept for the others.
    const turn = open.filter(row => !proofs.has(row.pr)).map((row, index) => ({ row, index, tries: known.get(row.pr)?.tries ?? 0, secure: !!pulls.get(row.pr)?.security })).sort((a, b) => a.tries - b.tries || a.index - b.index);
    const secure = turn.filter(item => item.secure), others = turn.filter(item => !item.secure), first = secure.slice(0, PROOFS_PER_ROUND - Math.min(1, others.length)), next = [...first, ...others, ...secure.slice(first.length)].slice(0, PROOFS_PER_ROUND);
    for (const { row: change } of next) {
      tried.add(change.pr);
      try { proofs.set(change.pr, proveKongChange(await github.files({ parent: change.parent, merged: change.sha, running, head: pending.headSha }), change.reverted)); } catch { /* not proved */ }
    }
  } catch { pending = null; reason = "GitHub no respondió"; }
  const watching = !!before.at && round.now - Date.parse(before.at) <= KONG_WATCH_MAX_GAP_MS;
  return readKongRelease({ runningSha: running, startedAt, watching, release: round.release, pending, reason, branch, pulls, proofs, tried, asked, previous: before.release, now: round.now });
}

export async function runKongWatchV2(round: KongWatchRound): Promise<KongWatchState> {
  const namespace = kongWatchNamespace(round.owner), before = parseKongWatchState(await round.store.read(namespace));
  const bootAt = latestKongStart(before.bootAt, round.bootAt), signals: KongWatchSignal[] = [];
  const at = (hoursBack: number) => kongTechDay(Date.parse(`${kongTechDay(round.now)}T12:00:00Z`) - hoursBack * 3_600_000, "UTC");
  const health = readKongHealth(round.health, bootAt, round.now); signals.push(...health.signals);
  const numbers = readKongNumbers(round.numbers, at(24), round.now); signals.push(...numbers.signals);
  // A new version or a new start may have opened a door that was closed this morning.
  const published = (!!before.sha && !!round.sha && before.sha !== round.sha) || isNewKongStart(before.bootAt, round.bootAt);
  const day = kongTechDay(round.now), results = round.sha && round.probeDoors ? await round.probeDoors(kongDoorsDue(round.doors.doors, before.security, day, published)) : [];
  const security = readKongDoors({ ...round.doors, previous: before.security, results, day, now: round.now }); signals.push(...security.signals);
  const release = await readRelease(round, before, bootAt); signals.push(...release.signals);
  const screens = readKongScreens(await round.store.read(kongScreensNamespace(round.owner)).catch(() => null), round.now, { previous: before.gaps, day, nextDay: at(-24), due: kongTechReportDue(round.now), reportsSent: round.reportsSent }); signals.push(...screens.signals);
  // Off = its alerts are gone too, not left open for a week.
  const own = await readKongSignalsRound(round.store, round.owner, round.now); if (own) signals.push(...own.signals);
  const saved = parseKongWatchState(await round.store.transact(namespace, async raw => {
    const state = parseKongWatchState(raw); if (!own) state.alerts = state.alerts.filter(row => !row.id.startsWith(KONG_SIGNALS_PREFIX));
    return JSON.stringify(kongWatchStateSchema.parse({ ...state, at: new Date(round.now).toISOString(), sha: round.sha ?? state.sha, bootAt, health: health.state, numbers: numbers.state, security: security.state, release: release.state, screens: screens.state, gaps: screens.gaps, alerts: applyKongWatchSignals(state.alerts, signals, round.now) }));
  }));
  return own ? { ...saved, signals: own.state } : saved;
}
