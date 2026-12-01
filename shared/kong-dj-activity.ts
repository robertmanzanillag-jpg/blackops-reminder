import { z } from "zod";
import type { AgentLiveStatus } from "./agent-live-status";

export const djActivitySchema = z.object({
  checkedAt: z.string().datetime({ offset: true }),
  lastReconciledAt: z.string().datetime({ offset: true }).nullable(),
  lastSentAt: z.string().datetime({ offset: true }).nullable(),
  sentLastHour: z.number().int().nonnegative().safe(),
  sentLast24Hours: z.number().int().nonnegative().safe(),
});
export type DjActivity = z.infer<typeof djActivitySchema>;

export function djActivityStatus(activity: DjActivity | null | undefined, now: number): AgentLiveStatus {
  const idle = { lifePenaltyExempt: true };
  if (!activity) return { ...idle, state: "offline", label: "Fuente de envíos sin verificar" };
  const checked = Date.parse(activity.checkedAt);
  const latest = activity.lastSentAt ? Date.parse(activity.lastSentAt) : null;
  const reconciled = activity.lastReconciledAt ? Date.parse(activity.lastReconciledAt) : null;
  if ((reconciled !== null && reconciled > checked) || checked > now + 30_000 || now - checked > 5 * 60_000 || (latest !== null && latest > checked) ||
      activity.sentLastHour > activity.sentLast24Hours || (activity.sentLast24Hours > 0 && latest === null))
    return { ...idle, state: "offline", label: "Lectura de KONG sin vigencia" };
  const detail = `Recibos Gmail en KONG: ${activity.sentLastHour} en 1 h · ${activity.sentLast24Hours} en 24 h. Último envío: ${activity.lastSentAt ?? "sin registro"}. Última conciliación: ${activity.lastReconciledAt ?? "sin registro"}. Consulta: ${activity.checkedAt}.`;
  if (activity.sentLastHour > 0 && latest !== null && now - latest <= 10 * 60_000) {
    return { ...idle, state: "working", label: "Envíos recientes confirmados", detail, activity: [detail], onDuty: { lastWorkAt: new Date(latest).toISOString() } };
  }
  const latestWork = Math.max(latest ?? 0, reconciled ?? 0);
  if (!latestWork || now - latestWork > 2 * 60 * 60_000)
    return { ...idle, state: "offline", label: "Sin actividad reciente acreditada", detail, activity: [detail] };
  return { ...idle, state: "available", label: reconciled !== null && reconciled >= (latest ?? 0) ? "Recibos conciliados en KONG" : "Envíos confirmados en KONG", detail, activity: [detail], onDuty: { lastWorkAt: new Date(latestWork).toISOString() } };
}
