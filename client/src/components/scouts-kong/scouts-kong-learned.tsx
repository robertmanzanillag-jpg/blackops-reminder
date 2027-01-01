import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { learnedCounts, sayError, type ScoutWordRule, scoutsApi, sourceName, type ScoutSite } from "./scouts-kong-data";
import { field, main, quiet, textLink, wrap } from "./scouts-kong-style";

const TOP = [["source", "Mejores sitios"], ["group", "Mejores grupos"], ["phrase", "Mejores búsquedas"]] as const;
const ROBOTS: Record<string, string> = { allowed: "Su web deja que la lean.", blocked: "Su web no deja que la lean.", disallowed: "Su web no deja que la lean." };
const Again = ({ text, retry }: { text: string; retry: () => void }) => <div role="alert" className="text-[15px]"><p>{text}</p><button type="button" onClick={retry} className={textLink}>Volver a leer</button></div>;

function Site({ site }: { site: ScoutSite }) {
  const client = useQueryClient(), lock = useRef(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function decide(approve: boolean) {
    if (lock.current) return; lock.current = true; setBusy(true); setError("");
    try { await scoutsApi.decide(site.id, approve); await client.invalidateQueries({ queryKey: ["scouts", "learned"] }); } catch (reason) { setError(sayError(reason)); } finally { lock.current = false; setBusy(false); }
  }
  return <li className="border-t border-[#25212f] py-4 first:border-0 first:pt-0" aria-label={site.domain}>
    <p className="text-base font-semibold [overflow-wrap:anywhere]">{site.domain}</p>
    <p className={`mt-0.5 text-[15px] leading-snug ${wrap}`}>{site.why || "No dice por qué lo propone."}</p>
    <p className={`mt-1 text-sm leading-snug text-[#c4bfd2] ${wrap}`}>Sus reglas: {site.terms || "no se pudieron leer."} {ROBOTS[site.robots] ?? ""}</p>
    {error && <p role="alert" className="mt-2 text-[15px] text-[#ff8089]">{error}</p>}
    <div className="mt-3 flex gap-2"><button type="button" disabled={busy} onClick={() => void decide(true)} className={`${main} flex-1`} aria-label={`Aprobar ${site.domain}`}>Aprobar</button><button type="button" disabled={busy} onClick={() => void decide(false)} className={`${quiet} min-w-20`} aria-label={`No a ${site.domain}`}>No</button></div>
  </li>;
}

export function ScoutsLearned() {
  const query = useQuery({ queryKey: ["scouts", "learned"], queryFn: ({ signal }) => scoutsApi.learned(signal), retry: false, staleTime: 0, refetchOnWindowFocus: false }), data = query.data;
  const sites = data?.sites.filter(site => site.state === "pending") ?? [], approved = data?.sites.filter(site => site.state === "approved") ?? [], retry = () => void query.refetch();
  return <>
    <section aria-labelledby="scouts-learned" className="border-t border-[#25212f] py-5"><h2 id="scouts-learned" className="mb-2 text-lg font-semibold">Lo que aprendió</h2>
      {query.isPending ? <p role="status" className="text-[15px] text-[#c4bfd2]">Leyendo…</p> : !data ? <Again text="No se pudo leer lo que aprendió." retry={retry} /> : <>
        {data.today.map((line, index) => <p key={index} className={`mb-2 text-[15px] leading-snug ${wrap}`}>{line}</p>)}
        {!data.rows.length ? <p className="text-[15px] leading-snug text-[#c4bfd2]">Todavía hay pocos datos para decir qué funciona mejor. Cada envío y cada descarte le enseñan.</p>
          : TOP.map(([dimension, title]) => { const rows = data.rows.filter(row => row.dimension === dimension).slice(0, 3); return <div key={dimension} className="mt-3"><h3 className="text-sm text-[#a9a4b8]">{title}</h3>{rows.length ? <ol className="mt-1 space-y-1.5">{rows.map(row => <li key={row.value} className="text-[15px] leading-snug [overflow-wrap:anywhere]"><bdi className="font-medium">{dimension === "source" ? sourceName(row.value) : row.value}</bdi>{learnedCounts(row.counts) && <span className="block text-sm text-[#c4bfd2]">{learnedCounts(row.counts)}</span>}</li>)}</ol> : <p className="text-[15px] text-[#c4bfd2]">Todavía hay pocos datos.</p>}</div>; })}</>}
    </section>
    <section aria-labelledby="scouts-sites" className="border-t border-[#25212f] py-5"><h2 id="scouts-sites" className="mb-2 text-lg font-semibold">Sitios nuevos</h2>
      {data ? <>{sites.length ? <ul>{sites.map(site => <Site key={site.id} site={site} />)}</ul> : <p className="text-[15px] text-[#c4bfd2]">Ninguno espera tu sí.</p>}
        {approved.length > 0 && <p className="mt-3 text-sm leading-snug text-[#c4bfd2] [overflow-wrap:anywhere]">Con tu sí, sin encender todavía: {approved.map(site => site.domain).join(", ")}. Falta prepararlos en la fábrica.</p>}</> : !query.isPending && <p className="text-[15px] text-[#c4bfd2]">No se pudieron leer.</p>}
    </section>
  </>;
}

/** Without these facts nothing is written about KONG: the scouts do not invent them. */
export function ScoutsFacts() {
  const query = useQuery({ queryKey: ["scouts", "facts"], queryFn: ({ signal }) => scoutsApi.facts(signal), retry: false, staleTime: Infinity, refetchOnWindowFocus: false });
  const [words, setWords] = useState<string | null>(null), [busy, setBusy] = useState(false), [note, setNote] = useState(""), [error, setError] = useState(""), lock = useRef(false), empty = query.data?.facts.length === 0, [open, setOpen] = useState(false);
  useEffect(() => { if (empty) setOpen(true); }, [empty]);
  async function save() {
    if (lock.current || words === null) return; lock.current = true; setBusy(true); setError(""); setNote("");
    try { await scoutsApi.saveFacts(words.split("\n").map(line => line.trim()).filter(Boolean)); await query.refetch(); setWords(null); setNote("Guardado."); } catch (reason) { setError(`${sayError(reason)} Lo que escribiste sigue aquí.`); } finally { lock.current = false; setBusy(false); }
  }
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)} className="border-t border-[#25212f] py-3"><summary className="flex min-h-12 cursor-pointer items-center justify-between rounded text-lg font-semibold outline-none focus-visible:ring-2 focus-visible:ring-white">Qué pueden decir de KONG<ChevronDown className="h-5 w-5 text-[#c4bfd2]" aria-hidden="true" /></summary>
    {query.isPending ? <p role="status" className="text-[15px]">Leyendo…</p> : query.isError ? <Again text="No se pudo leer." retry={() => void query.refetch()} /> : <form onSubmit={event => { event.preventDefault(); void save(); }}>
      {empty && <p className="mb-2 text-[15px] text-[#ffcf8a]">Está vacío, y sin esto no se redacta ninguna respuesta.</p>}
      <label htmlFor="scouts-facts" className="block text-sm leading-snug text-[#c4bfd2]">Una verdad por línea. Solo usan esto; no inventan.</label>
      <textarea id="scouts-facts" rows={5} value={words ?? query.data!.facts.join("\n")} readOnly={busy} onChange={event => { setWords(event.target.value); setNote(""); }} className={field} />
      {error && <p role="alert" className="mt-2 text-[15px] text-[#ff8089]">{error}</p>}<p role="status" className="text-[15px] text-[#8be0b0]">{note}</p>
      <button type="submit" disabled={busy || words === null || !words.trim()} className={`${quiet} mt-2 w-full`}>{busy ? "Guardando…" : "Guardar"}</button></form>}
  </details>;
}

type WordRow = { never: string; en: string; es: string };
const rowsOf = (words: ScoutWordRule[]): WordRow[] => words.length ? words.map(rule => ({ never: rule.never.join(", "), en: rule.say.en, es: rule.say.es })) : [{ never: "", en: "", es: "" }];
/** His words, kept in the database: a draft that uses one is not shown to him, and in his own text he is only warned. */
export function ScoutsWords() {
  const query = useQuery({ queryKey: ["scouts", "facts"], queryFn: ({ signal }) => scoutsApi.facts(signal), retry: false, staleTime: Infinity, refetchOnWindowFocus: false });
  const [rows, setRows] = useState<WordRow[] | null>(null), [busy, setBusy] = useState(false), [note, setNote] = useState(""), [error, setError] = useState(""), lock = useRef(false), shown = rows ?? rowsOf(query.data?.words ?? []);
  const set = (next: WordRow[]) => { setRows(next); setNote(""); setError(""); }, edit = (at: number, part: Partial<WordRow>) => set(shown.map((row, index) => index === at ? { ...row, ...part } : row));
  async function save() {
    if (lock.current || !rows) return; const words = rows.map(row => ({ never: row.never.split(",").map(word => word.trim()).filter(Boolean), say: { en: row.en.trim(), es: row.es.trim() } })).filter(rule => rule.never.length || rule.say.en || rule.say.es);
    if (words.some(rule => !rule.never.length)) return setError("Falta la palabra que no quieres usar.");
    lock.current = true; setBusy(true); setError(""); setNote(""); try { await scoutsApi.saveWords(words); await query.refetch(); setRows(null); setNote("Guardado."); } catch (reason) { setError(`${sayError(reason)} Lo que escribiste sigue aquí.`); } finally { lock.current = false; setBusy(false); }
  }
  return <details className="border-t border-[#25212f] py-3" data-testid="scouts-words"><summary className="flex min-h-12 cursor-pointer items-center justify-between rounded text-lg font-semibold outline-none focus-visible:ring-2 focus-visible:ring-white">Palabras que no uso<ChevronDown className="h-5 w-5 text-[#c4bfd2]" aria-hidden="true" /></summary>
    {query.isPending ? <p role="status" className="text-[15px]">Leyendo…</p> : query.isError ? <Again text="No se pudo leer." retry={() => void query.refetch()} /> : <form onSubmit={event => { event.preventDefault(); void save(); }}>
      <p className="text-sm leading-snug text-[#c4bfd2]">Si una respuesta usa una de estas palabras, la escriben otra vez; si se repite, no te la enseñan y te dicen por qué.</p>
      {shown.map((row, index) => <fieldset key={index} className="mt-4 space-y-2 border-l-2 border-[#5d5870] pl-3" disabled={busy}><legend className="sr-only">Palabra {index + 1}</legend>
        <label className="block text-sm text-[#c4bfd2]">Nunca decir (separa con comas)<input value={row.never} onChange={event => edit(index, { never: event.target.value })} autoComplete="off" autoCapitalize="none" className={field} /></label>
        <label className="block text-sm text-[#c4bfd2]">En inglés, decir<input lang="en" value={row.en} onChange={event => edit(index, { en: event.target.value })} autoComplete="off" autoCapitalize="none" className={field} /></label>
        <label className="block text-sm text-[#c4bfd2]">En español, decir<input value={row.es} onChange={event => edit(index, { es: event.target.value })} autoComplete="off" autoCapitalize="none" className={field} /></label>
        <button type="button" onClick={() => set(shown.length > 1 ? shown.filter((_row, at) => at !== index) : rowsOf([]))} className={textLink}>Quitar<span className="sr-only"> {row.never}</span></button></fieldset>)}
      {error && <p role="alert" className="mt-2 text-[15px] text-[#ff8089]">{error}</p>}<p role="status" className="text-[15px] text-[#8be0b0]">{note}</p>
      <div className="mt-2 flex gap-2"><button type="button" disabled={busy} onClick={() => set([...shown, { never: "", en: "", es: "" }])} className={`${quiet} flex-1`}>Añadir otra</button><button type="submit" disabled={busy || !rows} className={`${main} flex-1`}>{busy ? "Guardando…" : "Guardar"}</button></div></form>}
  </details>;
}
