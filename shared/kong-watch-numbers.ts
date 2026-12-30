// KONG's daily numbers (`dailyNumbers` in the operations snapshot): what stopped at zero, and what cannot be true.
import { z } from "zod";
import type { KongWatchSignal } from "./kong-watch-alerts";

export const KONG_NUMBERS = { signUps: "registros nuevos", activeUsers: "usuarios activos", eventViews: "eventos vistos", buyTaps: "toques en comprar", paidOrders: "compras pagadas", guestlistEntries: "apuntados a listas" } as const;
export type KongNumber = keyof typeof KONG_NUMBERS;
const PERIODS = ["yesterday", "last7Days", "previous7Days"] as const;
const names = Object.keys(KONG_NUMBERS) as KongNumber[];
const value = z.number().finite().nonnegative().nullable().catch(null).default(null);
const periods = z.object({ yesterday: value, last7Days: value, previous7Days: value }).strip();
export const kongNumbersStateSchema = z.object({ checkedAt: z.string(), day: z.string(), values: z.record(periods) }).strict();
export type KongNumbersState = z.infer<typeof kongNumbersStateSchema>;
type Values = Record<KongNumber, z.infer<typeof periods>>;

/** Accepts `{ signUps: { yesterday… } }` and `{ yesterday: { signUps… } }`; anything not a number stays "no medido". */
export const kongDailyNumbersSchema = z.record(z.unknown()).transform((raw): { day: string; values: Values } | null => {
  const at = (source: unknown, key: string) => source && typeof source === "object" ? (source as Record<string, unknown>)[key] : undefined;
  const values = Object.fromEntries(names.map(name => [name, periods.parse(Object.fromEntries(PERIODS.map(period => [period, at(at(raw, name), period) ?? at(at(raw, period), name)])))])) as Values;
  // Without its day a number cannot be called "ayer".
  const day = typeof raw.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.day) ? raw.day : null;
  return day && names.some(name => PERIODS.some(period => values[name][period] !== null)) ? { day, values } : null;
});
export type KongDailyNumbers = z.infer<typeof kongDailyNumbersSchema>;

/** With an average of 5 expected, a whole empty week happens by chance less than once in a hundred times. */
const WEEK_EXPECTED = 5, DAY_EXPECTED = 10;
/** The second number cannot be zero when the first is not. Only over whole weeks, and from 3 on: somebody can tap before
 * midnight and pay after it. */
const CONTRADICTION = 3;
const NEEDS: Array<[KongNumber, KongNumber]> = [["paidOrders", "buyTaps"], ["signUps", "activeUsers"]];
/** `yesterday` = the last closed day in Miami. Numbers of any other day are old news. */
export function readKongNumbers(numbers: KongDailyNumbers, yesterday: string, now: number): { state: KongNumbersState | null; signals: KongWatchSignal[] } {
  if (!numbers || numbers.day !== yesterday) return { state: null, signals: [] };
  const { values } = numbers;
  const broken = NEEDS.flatMap(([has, needs]) => (values[has].last7Days ?? 0) >= CONTRADICTION && values[needs].last7Days === 0 ? [{ has, needs }] : []);
  const stopped = names.flatMap(name => {
    const { yesterday, last7Days, previous7Days } = values[name];
    if (last7Days === 0 && (previous7Days ?? 0) >= WEEK_EXPECTED) return [{ name, text: `0 en los últimos 7 días; en los 7 anteriores hubo ${previous7Days}` }];
    if (yesterday === 0 && last7Days !== null && previous7Days !== null && (last7Days + previous7Days) / 13 >= DAY_EXPECTED) return [{ name, text: `0 ayer; lo normal son unos ${Math.round((last7Days + previous7Days) / 13)} al día` }];
    return [];
  });
  // Many things at zero together is the counter, not the business.
  const known = names.filter(name => values[name].last7Days !== null), blackout = stopped.length >= 3 && stopped.length >= known.length / 2;
  const signals: KongWatchSignal[] = names.map(name => {
    const own = stopped.find(row => row.name === name), explained = blackout || broken.some(row => row.needs === name);
    return { id: `cero:${name}`, verdict: values[name].last7Days === null ? "unknown" : own && !explained ? "bad" : own ? "unknown" : "ok", severity: ["paidOrders", "buyTaps", "signUps"].includes(name) ? "alta" : "media",
      text: own ? `Se quedó en cero: ${KONG_NUMBERS[name]}, ${own.text}. Puede ser un fallo de la app; conviene probarlo.` : "" };
  });
  const comparable = NEEDS.some(([has, needs]) => values[has].last7Days !== null && values[needs].last7Days !== null);
  signals.push({ id: "medicion:rota", verdict: blackout || broken.length ? "bad" : comparable ? "ok" : "unknown", severity: "alta",
    text: `Medición rota: ${blackout ? `${stopped.length} números cayeron a cero a la vez` : broken.map(row => `${values[row.has].last7Days} ${KONG_NUMBERS[row.has]} y 0 ${KONG_NUMBERS[row.needs]} en 7 días`).join("; ")}. Falla el conteo; no significa que bajaran las ventas.` });
  return { signals, state: { checkedAt: new Date(now).toISOString(), day: numbers.day, values } };
}
