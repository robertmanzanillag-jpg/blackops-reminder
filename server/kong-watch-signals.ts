// Keeps what KONG says about money, readers, deliveries and app crashes (rules: shared/kong-watch-signals.ts) in a row of its
// own, which the second watch reads in the same round. No network, no AI, and nothing here can reach the repair journal.
import { judgeKongSignals, kongSignalsNamespace, kongSignalsStateSchema, nextKongSignals, type KongSignalsState } from "@shared/kong-watch-signals";
import type { KongWatchSignal } from "@shared/kong-watch-alerts";
import type { RepairStore } from "./kong-repair-bridge";

/** Needs the second watch: its alerts, messages and nightly report are where this is told. */
export const kongWatchSignals = (env: Readonly<Record<string, string | undefined>>) => env.KONG_WATCH_SIGNALS === "true" && env.KONG_TECH_WATCH_V2 === "true";
/** An unreadable row of ours is started again: it only holds the last measurement. */
export function parseKongSignalsState(raw: string | null): KongSignalsState | null { try { return raw ? kongSignalsStateSchema.parse(JSON.parse(raw)) : null; } catch { return null; } }

export async function saveKongSignals(options: { owner: string; store: RepairStore; now: number; raw: unknown }): Promise<void> {
  await options.store.transact(kongSignalsNamespace(options.owner), async raw => JSON.stringify(kongSignalsStateSchema.parse(nextKongSignals(parseKongSignalsState(raw), options.raw, options.now))));
}
/** What this very round wrote. Null = the switch is off, or it could not be written. */
export async function readKongSignalsRound(store: RepairStore, owner: string, now: number): Promise<{ state: KongSignalsState; signals: KongWatchSignal[] } | null> {
  const state = parseKongSignalsState(await store.read(kongSignalsNamespace(owner)).catch(() => null));
  return state && Date.parse(state.at) === now ? { state, signals: judgeKongSignals(state, now) } : null;
}
