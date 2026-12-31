// Second watch of the KONG technical team (KONG_TECH_WATCH_V2). Pure rules: every detector gives signals with a
// fixed id, and this file decides when a signal becomes an open alert and when it is over. State lives in its
// own namespace, so turning the flag off (or going back a version) never touches the first watch.
import { z } from "zod";
import { kongHealthStateSchema } from "./kong-watch-health";
import { kongNumbersStateSchema } from "./kong-watch-numbers";
import { kongReleaseStateSchema } from "./kong-watch-release";
import { kongScreenGapSchema, kongScreensViewSchema } from "./kong-watch-screens";
import { kongSecurityStateSchema } from "./kong-watch-security";
import type { KongSignalsState } from "./kong-watch-signals";

export const KONG_WATCH_MAX_GAP_MS = 90 * 60_000;
export type KongWatchSeverity = "critica" | "alta" | "media";
/** `unknown` = not measured this time: it neither opens nor closes anything. `text` is ours, never copied from KONG. */
export type KongWatchSignal = { id: string; verdict: "bad" | "ok" | "unknown"; severity: KongWatchSeverity; text: string; confirm?: number };
const iso = z.string().datetime();
const alertSchema = z.object({ id: z.string().max(80), severity: z.enum(["critica", "alta", "media"]), text: z.string().max(500), open: z.boolean(), bad: z.number(), ok: z.number(),
  firstBadAt: iso.nullable(), openedAt: iso.nullable(), closedAt: iso.nullable(), seenAt: iso, episode: z.number() }).strict();
export type KongWatchAlert = z.infer<typeof alertSchema>;
export const kongWatchStateSchema = z.object({ version: z.literal(1), at: iso.nullable(), sha: z.string().nullable(), bootAt: iso.nullable(), alerts: z.array(alertSchema).max(80),
  health: kongHealthStateSchema.nullable(), numbers: kongNumbersStateSchema.nullable(), security: kongSecurityStateSchema.nullable(), release: kongReleaseStateSchema.nullable(), screens: kongScreensViewSchema.nullable(), gaps: z.array(kongScreenGapSchema).max(20) }).strict();
/** `signals` lives in a row of its own and is only added to the round being told. Absent = its switch is off. */
export type KongWatchState = z.infer<typeof kongWatchStateSchema> & { signals?: KongSignalsState };
export const emptyKongWatchState = (): KongWatchState => ({ version: 1, at: null, sha: null, bootAt: null, alerts: [], health: null, numbers: null, security: null, release: null, screens: null, gaps: [] });
export const parseKongWatchState = (raw: string | null) => raw ? kongWatchStateSchema.parse(JSON.parse(raw)) : emptyKongWatchState();

export function applyKongWatchSignals(alerts: readonly KongWatchAlert[], signals: readonly KongWatchSignal[], now: number): KongWatchAlert[] {
  const at = new Date(now).toISOString(), out = structuredClone(alerts) as KongWatchAlert[];
  for (const signal of signals) {
    if (signal.verdict === "unknown") continue;
    let row = out.find(item => item.id === signal.id);
    if (!row) {
      if (signal.verdict === "ok") continue;
      out.push(row = { id: signal.id, severity: signal.severity, text: signal.text, open: false, bad: 0, ok: 0, firstBadAt: null, openedAt: null, closedAt: null, seenAt: at, episode: 0 });
    }
    const confirm = signal.confirm ?? 2;
    if (now - Date.parse(row.seenAt) > KONG_WATCH_MAX_GAP_MS) { row.bad = 0; row.ok = 0; row.firstBadAt = row.open ? row.firstBadAt : null; }
    if (signal.verdict === "bad") {
      row.bad++; row.ok = 0; row.firstBadAt ??= at; row.seenAt = at; row.text = signal.text; row.severity = signal.severity;
      if (!row.open && row.bad >= confirm) Object.assign(row, { open: true, openedAt: row.firstBadAt, closedAt: null, episode: row.episode + 1 });
    } else {
      row.ok++; row.bad = 0; if (!row.open) { row.firstBadAt = null; row.seenAt = at; continue; }
      if (row.ok >= confirm) Object.assign(row, { open: false, closedAt: at, seenAt: at, firstBadAt: null });
    }
  }
  // Not measured for a week: it is no longer known, so it is no longer an open alert either.
  return out.filter(row => now - Date.parse(row.seenAt) < 7 * 86_400_000).slice(-80);
}
const rank: Record<KongWatchSeverity, number> = { critica: 1, alta: 2, media: 3 };
export const openKongWatchAlerts = (state: KongWatchState) => state.alerts.filter(row => row.open).sort((a, b) => rank[a.severity] - rank[b.severity] || (a.openedAt || "").localeCompare(b.openedAt || ""));
