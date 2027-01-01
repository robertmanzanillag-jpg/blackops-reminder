// How "Scouts KONG" learns: plain arithmetic over what happened with each lead. It only decides in which order to look among what is
// already allowed. It cannot switch a source on, change a rule, spend more, or skip the owner's tap: none of that is in its hands.
// Same idea as the clippers' learning (script/clippers-streamer-cloud-learning.mjs): at least five cases, 80 % best, 20 % new.
import { randomUUID } from "node:crypto";
import { scoutSha, scoutStyleExample, type ScoutDimension, type ScoutState, type ScoutTraits } from "@shared/scouts-kong";
import type { ScoutArm } from "./scouts-kong-sources";
import { SCOUT_DAY_MS, type ScoutStore } from "./scouts-kong-store";

export const SCOUT_LEARNING = Object.freeze({ exploreEvery: 5, minimumCases: 5, halfLifeDays: 21, windowDays: 90, priorCases: 5, maximumUnits: 40, dryTries: 2, restDays: 7 });
/** The further it got, the more it weighs. A lead nobody has decided on yet says nothing. */
export const SCOUT_REWARD: Partial<Record<ScoutState, number>> = { entro_kong: 1, respondio: 0.6, enviado: 0.3, aprobado: 0.3, descartado: 0 };
export type ScoutOutcome = { traits: ScoutTraits; state: ScoutState; reason: string | null; at: number };
export type ScoutLesson = { dimension: string; value: string; counts: Record<string, number>; score: number | null; enough: boolean };
export type ScoutTried = { tries: number; found: number; dry: number; last: number };
export type ScoutLearning = { mean: number; decided: number; lessons: Map<string, ScoutLesson> };
const keyOf = (dimension: string, value: string) => `${dimension}|${value.toLowerCase()}`;

export function learnFromScouts(rows: readonly ScoutOutcome[], now: number): ScoutLearning {
  const sums = new Map<string, { dimension: string; value: string; counts: Record<string, number>; weight: number; points: number; cases: number }>(); let weight = 0, points = 0, decided = 0;
  for (const row of rows) {
    const age = (now - row.at) / SCOUT_DAY_MS; if (age > SCOUT_LEARNING.windowDays) continue;
    const reward = SCOUT_REWARD[row.state], part = 0.5 ** (Math.max(0, age) / SCOUT_LEARNING.halfLifeDays); if (reward !== undefined) { weight += part; points += part * reward; decided++; }
    for (const [dimension, raw] of Object.entries(row.traits)) { if (!raw) continue; const value = raw.toLowerCase(), key = keyOf(dimension, value), sum = sums.get(key) ?? { dimension, value, counts: {}, weight: 0, points: 0, cases: 0 };
      sum.counts.encontrado = (sum.counts.encontrado ?? 0) + 1; if (row.state !== "encontrado") sum.counts[row.state] = (sum.counts[row.state] ?? 0) + 1;
      if (row.state === "descartado" && row.reason) { const why = `motivo:${row.reason.slice(0, 60)}`; sum.counts[why] = (sum.counts[why] ?? 0) + 1; }
      if (reward !== undefined) { sum.weight += part; sum.points += part * reward; sum.cases++; } sums.set(key, sum); }
  }
  const mean = weight ? points / weight : 0;
  // Few cases stay close to the average of all: one lucky lead does not make a place good.
  return { mean, decided, lessons: new Map([...sums].map(([key, sum]) => [key, { dimension: sum.dimension, value: sum.value, counts: sum.counts, enough: sum.cases >= SCOUT_LEARNING.minimumCases, score: sum.cases ? (sum.points + SCOUT_LEARNING.priorCases * mean) / (sum.weight + SCOUT_LEARNING.priorCases) : null }])) };
}
/** What is known of one thing to try, or null while there are too few cases of it. */
export function scoutArmScore(arm: ScoutArm, learning: ScoutLearning, tried?: ScoutTried): number | null {
  const known = (Object.entries(arm.traits) as Array<[ScoutDimension, string]>).flatMap(([dimension, value]) => { const lesson = learning.lessons.get(keyOf(dimension, value)); return lesson?.enough && lesson.score !== null ? [[dimension, lesson.score] as const] : []; });
  if (!known.some(([dimension]) => dimension === "frase") && known.filter(([dimension]) => dimension !== "fuente").length < 2) return null;
  const quality = known.reduce((sum, [, score]) => sum + score, 0) / known.length;
  return tried?.tries ? quality * (0.5 + Math.min(1, tried.found / tried.tries / 4) / 2) : quality;
}
/** The order of the day: four of the best, one to explore, and so on. `arms` are only those of sources that are already on. */
export function planScoutDay(input: { arms: readonly ScoutArm[]; learning: ScoutLearning; tried: ReadonlyMap<string, ScoutTried>; day: string; now: number }): string[] {
  const { arms, learning, tried, day, now } = input, rested = arms.filter(arm => { const past = tried.get(arm.id); return !past || past.dry < SCOUT_LEARNING.dryTries || now - past.last >= SCOUT_LEARNING.restDays * SCOUT_DAY_MS; });
  const scored = rested.map(arm => ({ arm, score: scoutArmScore(arm, learning, tried.get(arm.id)), last: tried.get(arm.id)?.last ?? 0, luck: scoutSha(`${day}:${arm.id}`) })), values = scored.flatMap(row => row.score === null ? [] : [row.score]), middle = values.reduce((sum, value) => sum + value, 0) / (values.length || 1);
  const best = scored.filter(row => row.score !== null && row.score >= middle).sort((a, b) => b.score! - a.score! || a.luck.localeCompare(b.luck));
  // First what was never tried, then what was tried longest ago: also what once went badly gets another look.
  const explore = scored.filter(row => !best.includes(row)).sort((a, b) => a.last - b.last || Number(a.score !== null) - Number(b.score !== null) || a.luck.localeCompare(b.luck)), plan: string[] = [];
  const units = Math.min(rested.length, SCOUT_LEARNING.maximumUnits, Math.max(5, Math.ceil(arms.length * 0.6)));
  while (plan.length < units) { const turn = plan.length % SCOUT_LEARNING.exploreEvery === 2 ? explore.shift() ?? best.shift() : best.shift() ?? explore.shift(); if (!turn) break; plan.push(turn.arm.id); }
  return plan;
}

const percent = (value: number) => Math.round(value * 100), NAMES: Record<string, string> = { fuente: "la fuente", grupo: "el grupo", frase: "buscar", idioma: "el idioma", ciudad: "la ciudad de origen", viaje: "el tipo" };
/** One to three lines with numbers, or that nothing was learned. */
export function scoutLessonLines(learning: ScoutLearning, before: ReadonlyMap<string, number | null>, style: string | null): string[] {
  const ready = [...learning.lessons.values()].filter(row => row.enough && row.score !== null), cases = (row: ScoutLesson) => Object.entries(SCOUT_REWARD).reduce((sum, [state]) => sum + (row.counts[state] ?? 0), 0);
  const news = ready.map(row => ({ row, was: before.get(keyOf(row.dimension, row.value)) ?? null })).filter(({ row, was }) => was === null ? Math.abs(row.score! - learning.mean) >= 0.05 : Math.abs(row.score! - was) >= 0.05).sort((a, b) => Math.abs(b.row.score! - (b.was ?? learning.mean)) - Math.abs(a.row.score! - (a.was ?? learning.mean))).slice(0, style ? 2 : 3);
  const lines = news.map(({ row, was }) => `${row.score! >= (was ?? learning.mean) ? "Sube" : "Baja"} ${NAMES[row.dimension] ?? row.dimension} «${row.value}»: ${percent(row.score!)} puntos de 100 (${was === null ? `la media es ${percent(learning.mean)}` : `antes ${percent(was)}`}), con ${cases(row)} casos.`);
  if (style) lines.push(style);
  return lines.length ? lines : [learning.decided < SCOUT_LEARNING.minimumCases ? `Hoy no aprendí nada: solo hay ${learning.decided} ${learning.decided === 1 ? "lead decidido" : "leads decididos"} por ti y hacen falta al menos ${SCOUT_LEARNING.minimumCases} del mismo tipo.` : "Hoy no aprendí nada nuevo: los resultados no cambiaron lo suficiente."];
}
/** How he changes the drafts, in numbers, and two texts of his as examples, without names, figures or contacts. */
export function scoutStyle(edits: ReadonlyArray<{ before: string; after: string }>, facts: readonly string[]): { note: string | null; examples: string[]; shorter: number | null } {
  const ratio = edits.map(row => row.after.length / Math.max(1, row.before.length)).sort((a, b) => a - b), shorter = ratio.length >= 3 ? Math.round((1 - ratio[Math.floor(ratio.length / 2)]) * 100) : null;
  return { examples: edits.slice(0, 2).map(row => scoutStyleExample(row.after, facts)).filter(text => text.length > 30), shorter, note: shorter === null || Math.abs(shorter) < 10 ? null : `Cuando corriges un borrador lo dejas un ${Math.abs(shorter)} % más ${shorter > 0 ? "corto" : "largo"} (${edits.length} correcciones); escribiré así.` };
}

export async function readScoutLearning(store: ScoutStore, owner: string, now: number) {
  return store.run(async c => {
    const rows = (await c.query("SELECT l.state, l.discard_reason, l.state_changed_at, COALESCE((SELECT jsonb_object_agg(t.dimension, t.value) FROM scout_traits t WHERE t.lead_id = l.id), '{}'::jsonb) AS traits FROM scout_leads l WHERE l.owner_user_id = $1 AND l.state_changed_at > $2", [owner, new Date(now - SCOUT_LEARNING.windowDays * SCOUT_DAY_MS)])).rows;
    const tried = (await c.query("SELECT value, counts_json FROM scout_learning WHERE owner_user_id = $1 AND dimension = 'plan'", [owner])).rows;
    const before = (await c.query("SELECT dimension, value, score FROM scout_learning WHERE owner_user_id = $1 AND \"window\" = '90d' AND (counts_json->>'bastante')::int = 1", [owner])).rows;
    return { learning: learnFromScouts(rows.map(row => ({ traits: row.traits, state: row.state, reason: row.discard_reason, at: new Date(row.state_changed_at).getTime() })), now), tried: new Map<string, ScoutTried>(tried.map(row => [row.value, row.counts_json])), before: new Map<string, number | null>(before.map(row => [keyOf(row.dimension, row.value), row.score === null ? null : Number(row.score)])) };
  });
}
const SAVE = `INSERT INTO scout_learning(id, owner_user_id, dimension, value, "window", counts_json, score, updated_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8) ON CONFLICT (owner_user_id, dimension, value, "window") DO UPDATE SET counts_json = EXCLUDED.counts_json, score = EXCLUDED.score, updated_at = EXCLUDED.updated_at`;
export const saveScoutLearning = (store: ScoutStore, owner: string, learning: ScoutLearning, now: number) => store.run(async c => { await c.query("DELETE FROM scout_learning WHERE owner_user_id = $1 AND \"window\" = '90d'", [owner]); for (const row of [...learning.lessons.values()].sort((a, b) => (b.counts.encontrado ?? 0) - (a.counts.encontrado ?? 0)).slice(0, 500)) await c.query(SAVE, [randomUUID(), owner, row.dimension, row.value, "90d", JSON.stringify({ ...row.counts, bastante: Number(row.enough) }), row.score?.toFixed(5) ?? null, new Date(now)]); });
export async function noteScoutTry(c: Parameters<Parameters<ScoutStore["run"]>[0]>[0], owner: string, arm: string, found: number, now: number) {
  const old = (await c.query("SELECT counts_json FROM scout_learning WHERE owner_user_id = $1 AND dimension = 'plan' AND value = $2", [owner, arm])).rows[0]?.counts_json as ScoutTried | undefined;
  await c.query(SAVE, [randomUUID(), owner, "plan", arm, "siempre", JSON.stringify({ tries: (old?.tries ?? 0) + 1, found: (old?.found ?? 0) + found, dry: found ? 0 : (old?.dry ?? 0) + 1, last: now } satisfies ScoutTried), null, new Date(now)]);
}
