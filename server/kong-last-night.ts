// "No report went out last night": said the next morning, once, by whoever has the messages. Silence must never look like good news.
import { kongTechDay, KONG_TECH_TIME_ZONE, type KongTechState } from "@shared/kong-tech-team";

export type KongLastNight = { day: string; state: "sent" | "missing" | "unsure"; written: boolean };
const hourOf = (at: number) => Number(new Intl.DateTimeFormat("en-US", { hour: "2-digit", hourCycle: "h23", timeZone: KONG_TECH_TIME_ZONE }).format(at));
/** Null while last night's report can still go out (until 9:00), when nobody was in charge of sending it yet, and when there was
 * none to send on purpose. `everyNight`: with the second watch there is one every night; without it, only when there is news. */
export function kongLastNight(state: KongTechState, messagesSince: string | null, now: number, everyNight: boolean): KongLastNight | null {
  const hour = hourOf(now); if (hour < 9 || !messagesSince) return null;
  const day = kongTechDay(Date.parse(`${kongTechDay(now)}T12:00:00Z`) - 86_400_000, "UTC"), since = Date.parse(messagesSince), from = kongTechDay(since);
  const row = state.messages.find(item => item.key === `diario:${day}`); // Somebody tried: also said when it was the very first night.
  if (from > day || (from === day && hourOf(since) >= 22 && !row)) return null;
  const report = state.reports.find(item => item.day === day), written = !!report;
  if (!row && (report ? report.quiet : !everyNight)) return null;
  return { day, written, state: !row || row.state === "unavailable" ? "missing" : row.state === "sent" ? "sent" : "unsure" };
}
export const kongLastNightText = (night: KongLastNight) => `KONG · ${night.state === "unsure" ? "No sé si anoche te llegó el informe de las 10" : "Anoche no salió el informe de las 10"}\n${
  night.state === "unsure" ? "Se empezó a enviar y no hubo confirmación. No lo repito para no mandarlo dos veces." : night.written ? "El informe estaba escrito, pero no salió." : "Nadie despertó la vigilancia a esa hora, así que no se escribió."}\nEstá en la oficina, en Equipo técnico de KONG.`;
