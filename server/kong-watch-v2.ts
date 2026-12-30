// One round of the second watch, called by the KONG technical team after its own checks. It reads and writes only
// its own state; if anything here fails, the first watch and its messages go on as before.
import { applyKongWatchSignals, kongWatchStateSchema, parseKongWatchState, type KongWatchSignal, type KongWatchState } from "@shared/kong-watch-alerts";
import { readKongHealth, type KongTechHealth } from "@shared/kong-watch-health";
import { readKongNumbers, type KongDailyNumbers } from "@shared/kong-watch-numbers";
import { kongDoorsDue, readKongDoors, type KongDoorResult } from "@shared/kong-watch-security";
import { kongTechDay } from "@shared/kong-tech-team";
import type { RepairStore } from "./kong-repair-bridge";

export const kongWatchNamespace = (owner: string) => JSON.stringify(["kong-tech-watch-v2", owner]);
export const kongWatchV2 = (env: Readonly<Record<string, string | undefined>>) => env.KONG_TECH_WATCH_V2 === "true";
/** Two instances report slightly different start times; only a clearly later one is a new start. */
const NEW_START_MS = 90_000;
export const isNewKongStart = (previous: string | null, current: string | null) => !!previous && !!current && Date.parse(current) - Date.parse(previous) > NEW_START_MS;
export const latestKongStart = (previous: string | null, current: string | null) => !previous || isNewKongStart(previous, current) ? current ?? previous : previous;

export type KongWatchRound = { owner: string; store: RepairStore; now: number; sha: string | null; bootAt: string | null; health: KongTechHealth | null; numbers: KongDailyNumbers;
  /** Absent = the doors are not measured in this round. */
  probeDoors?: (ids: string[]) => Promise<KongDoorResult[]> };
export async function runKongWatchV2(round: KongWatchRound): Promise<KongWatchState> {
  const namespace = kongWatchNamespace(round.owner), before = parseKongWatchState(await round.store.read(namespace));
  const bootAt = latestKongStart(before.bootAt, round.bootAt), signals: KongWatchSignal[] = [];
  const health = readKongHealth(round.health, before.health, bootAt, round.now); signals.push(...health.signals);
  const numbers = readKongNumbers(round.numbers, round.now); signals.push(...numbers.signals);
  // A new version or a new start may have opened a door that was closed this morning.
  const published = (!!before.sha && !!round.sha && before.sha !== round.sha) || isNewKongStart(before.bootAt, round.bootAt);
  const day = kongTechDay(round.now), doors = round.sha && round.probeDoors ? await round.probeDoors(kongDoorsDue(before.security, day, published)) : [];
  const security = readKongDoors(before.security, doors, day, round.now); signals.push(...security.signals);
  return kongWatchStateSchema.parse(JSON.parse(await round.store.transact(namespace, async raw => {
    const state = parseKongWatchState(raw);
    return JSON.stringify(kongWatchStateSchema.parse({ ...state, at: new Date(round.now).toISOString(), sha: round.sha ?? state.sha, bootAt, health: health.state, numbers: numbers.state, security: security.state, alerts: applyKongWatchSignals(state.alerts, signals, round.now) }));
  })));
}
