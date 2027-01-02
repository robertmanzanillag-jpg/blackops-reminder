import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { ArrowLeft, ChevronDown } from "lucide-react";
import { Link } from "wouter";
import type { RoughAge } from "@shared/scouts-kong-people";
import { kongAgo } from "@shared/kong-crew";
import { plain, postedToday, sayError, SCOUT_STATES, ScoutError, scoutsApi, searchToday, sourceName, usd, type ScoutLead, type ScoutPage, type ScoutState, type ScoutSummary } from "@/components/scouts-kong/scouts-kong-data";
import { SAID_NO, ScoutLeadCard, STATE_WORDS, type ScoutEdit, type ScoutWork } from "@/components/scouts-kong/scouts-kong-lead";
import { ScoutsFacts, ScoutsLearned, ScoutsWords } from "@/components/scouts-kong/scouts-kong-learned";
import { PasteConversations } from "@/components/scouts-kong/scouts-kong-paste";
import { GroupPosts, PartnersAway, TurnOnSources } from "@/components/scouts-kong/scouts-kong-more";
import { chip, field, focus, main, quiet, textLink, wrap } from "@/components/scouts-kong/scouts-kong-style";

// The owner's screen of "Scouts KONG". Nothing goes out without his tap: one tap, one person, the text he has in front.
const Robots = lazy(() => import("@/components/scouts-kong/scouts-kong-robots").catch(() => ({ default: () => null })));
type Filter = ScoutState | "todas" | "fecha" | "edad";
const FILTERS: ReadonlyArray<readonly [Filter, string]> = [["encontrado", "Pendientes"], ["fecha", "Preguntar fecha"], ["edad", "¿De cuándo es?"], ["aprobado", "Por publicar"], ["enviado", "Enviados"], ["respondio", "Respondieron"], ["entro_kong", "Entraron"], ["descartado", "Descartadas"], ["todas", "Todas"]];
/** A tap that can still be undone. */
type Toast = { id: string; lead: ScoutLead; text: string };
type Back = { lead: ScoutLead; why: string; doubt: boolean };
const TAP_REST_MS = 450, UNDO_MS = 10_000, /** Then the server needs a moment to say how it ended. */ SETTLE_MS = 3_000;

const read = <T,>(key: string, empty: T): T => { try { return JSON.parse(sessionStorage.getItem(key) ?? "null") ?? empty; } catch { return empty; } };
const keep = (key: string, value: unknown) => { try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* It stays on the screen. */ } };
const EDITS = "scouts-edits", KEYS = "scouts-send-keys";
/** One key per lead: a repeated tap, or a retry after a lost answer, counts once on the server. */
function sendKey(id: string, fresh = false) {
  const keys = read<Record<string, string>>(KEYS, {}); if (!keys[id] || fresh) { keys[id] = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join(""); keep(KEYS, keys); } return keys[id];
}
const firstFilter = (): Filter => { const asked = new URLSearchParams(location.search).get("estado"); return FILTERS.find(([id]) => id === asked)?.[0] ?? "encontrado"; };

function Today({ summary, now }: { summary: ScoutSummary; now: number }) {
  const search = searchToday(summary), { budget, goal, run } = summary, lower = budget.allowed !== null && budget.allowed < 2;
  const tiles = [["Nuevas", search.found, search.partial ? "incompleto" : goal.target ? `meta ${goal.target}` : ""], ["Enviados", summary.sent, ""], ["Respondieron", summary.replied, ""], ["Entraron", summary.joined, ""]] as const;
  const today = summary.posted?.filter(row => row.day === summary.day) ?? [], before = summary.posted?.filter(row => row.day !== summary.day) ?? [];
  return <div data-testid="scouts-today">
    <dl aria-label="Hoy" className="flex justify-between gap-2">{tiles.map(([label, value, note]) => <div key={label} className="flex flex-col-reverse justify-end"><dt className="text-xs leading-tight text-[#c4bfd2]">{label}{note && <span className="block text-[#a9a4b8]">{note}</span>}</dt><dd className={value === null ? "flex min-h-9 items-center text-sm font-semibold text-[#ffcf8a]" : "min-h-9 text-3xl font-bold leading-9 tracking-tight"}>{value ?? "Sin dato"}</dd></div>)}</dl>
    <div className="mt-3 space-y-1.5 text-[15px] leading-snug">
      {!summary.enabled && <p role="alert" className="text-[#ffcf8a]">Los scouts están apagados en este servidor.</p>}
      {!run ? <p className="text-[#c4bfd2]">Todavía no se ha hecho ninguna búsqueda.</p> : !search.today ? <p className="text-[#ffcf8a]">Hoy todavía no se ha buscado. La última fue {run.startedAt ? kongAgo(run.startedAt, now) : `el ${run.day}`}.</p> : search.running ? <p className="text-[#c9b2ff]">Buscando ahora.</p> : run.state === "failed" && <p role="alert" className="text-[#ff8089]">La búsqueda de hoy falló.</p>}
      {search.missed.length > 0 && <div data-testid="scouts-missed"><p className="text-[#ffcf8a]">No se pudo revisar:</p><ul>{search.missed.map((row, index) => <li key={index} className={wrap}><bdi className="font-medium">{sourceName(row.source)}</bdi>: {row.reason || "no dijo por qué"}</li>)}</ul></div>}
      {goal.why && <p className={wrap}>{goal.why}</p>}
      <details><summary className={`flex min-h-11 cursor-pointer items-center gap-1.5 rounded text-[#c9b2ff] underline underline-offset-4 ${focus}`}>{budget.spent === null ? "No se sabe cuánto se gastó hoy" : `Gastado hoy: ${usd(budget.spent)}${budget.allowed === null ? "" : ` de ${usd(budget.allowed)}`}`}<ChevronDown className="h-4 w-4" aria-hidden="true" /></summary>
        <div className="space-y-2 pb-2 text-[#c4bfd2]">{budget.why && !lower && <p className={wrap}>{budget.why}</p>}{search.checked.length > 0 && <p className={wrap}>Revisado: {search.checked.map(row => `${sourceName(row.source)} (${row.found === null ? "sin dato" : row.found === 1 ? "1 nueva" : `${row.found} nuevas`})`).join(", ")}.</p>}
          <div data-testid="scouts-posted"><p>Enviados por grupo, hoy:</p>{summary.posted === null ? <p>Sin dato.</p> : today.length ? <ul>{today.map((row, index) => <li key={index} className={wrap}><bdi>{row.group || sourceName(row.source)}</bdi>: {row.count}</li>)}</ul> : <p>Ninguno.</p>}
            {before.length > 0 && <><p className="mt-2">Días anteriores:</p><ul>{before.map((row, index) => <li key={index} className={wrap}>{row.day}, <bdi>{row.group || sourceName(row.source)}</bdi>: {row.count}</li>)}</ul></>}</div></div></details>
      {lower && <p className={`text-[#ffcf8a] ${wrap}`}>Hoy el tope bajó de $2 a {usd(budget.allowed!)}. {budget.why}</p>}
    </div>
  </div>;
}

const without = <T,>(all: Record<string, T>, id: string) => { const { [id]: _old, ...rest } = all; return rest; };

export default function ScoutsKongPage() {
  const client = useQueryClient(), [filter, setFilter] = useState<Filter>(firstFilter), [typed, setTyped] = useState(""), [q, setQ] = useState(""), [at, setAt] = useState(0), [openId, setOpenId] = useState<string | null>(null), [pinned, setPinned] = useState<ScoutLead | null>(null);
  const [edits, setEdits] = useState<Record<string, ScoutEdit>>(() => read(EDITS, {})), [busy, setBusy] = useState<Record<string, ScoutWork>>({}), [errors, setErrors] = useState<Record<string, string>>({}), [notice, setNotice] = useState(""), [now, setNow] = useState(() => Date.now()), [halting, setHalting] = useState(false);
  /** `gone`: he already finished with it. `backs`: it returned and needs him. */
  const [gone, setGone] = useState<Record<string, true>>({}), [backs, setBacks] = useState<Record<string, Back>>({}), [toasts, setToasts] = useState<Toast[]>([]), timers = useRef(new Map<string, ReturnType<typeof setTimeout>>()), flying = useRef(new Map<string, Promise<ScoutLead | null>>());
  const locks = useRef(new Set<string>()), restUntil = useRef(0), review = useRef<HTMLDivElement>(null), [turn, setTurn] = useState(0), still = useMemo(() => matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  const summary = useQuery({ queryKey: ["scouts", "summary"], queryFn: ({ signal }) => scoutsApi.summary(signal), retry: false, staleTime: 0, refetchInterval: 60_000, refetchOnWindowFocus: "always" }), returned = summary.data?.attention ?? 0;
  const attention = useQuery({ queryKey: ["scouts", "attention", returned], queryFn: ({ signal }) => scoutsApi.attention(signal), enabled: returned > 0, retry: false, staleTime: 0, refetchOnWindowFocus: false });
  const sheet = useQuery({ queryKey: ["scouts", "facts"], queryFn: ({ signal }) => scoutsApi.facts(signal), retry: false, staleTime: Infinity, refetchOnWindowFocus: false });
  const key = ["scouts", "leads", filter, q];
  // No reading again by itself: the card in front must not change under his finger.
  const pages = useInfiniteQuery({ queryKey: key, queryFn: ({ pageParam, signal }) => scoutsApi.leads(filter === "todas" ? null : filter, q, pageParam, signal), initialPageParam: null as string | null, getNextPageParam: (last: ScoutPage) => last.next, retry: false, staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const loaded = useMemo(() => { const seen = new Set<string>(), all = [...(pinned && !q ? [pinned] : []), ...(pages.data?.pages.flatMap(page => page.leads) ?? [])]; return all.filter(lead => !seen.has(lead.id) && seen.add(lead.id)); }, [pages.data, pinned, q]);
  const searched = pages.data?.pages[0]?.searched === true;
  const isHere = (lead: ScoutLead) => !backs[lead.id] && lead.attention === null && !(gone[lead.id] && (filter === "encontrado" || filter === "fecha" || filter === "edad" || lead.state === "encontrado"));
  const leads = useMemo(() => loaded.filter(lead => isHere(lead) && (!q || searched || plain(`${lead.group} ${lead.ask} ${lead.source} ${sourceName(lead.source)}`).includes(plain(q)))), [loaded, q, searched, gone, backs, filter]);
  const waiting: Back[] = [...Object.values(backs), ...(returned > 0 ? attention.data ?? [] : []).filter(lead => !backs[lead.id] && !toasts.some(toast => toast.id === lead.id)).map(lead => ({ lead, why: lead.attention ?? "Se mandó y no llegó la respuesta.", doubt: lead.unconfirmed }))];
  const oneByOne = (filter === "encontrado" || filter === "fecha" || filter === "edad") && !q, current = oneByOne ? leads[at] : undefined, stopped = summary.data?.stopped === true, { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = pages;

  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  useEffect(() => { const timer = setTimeout(() => setQ(typed.trim()), 350); return () => clearTimeout(timer); }, [typed]);
  useEffect(() => { keep(EDITS, edits); }, [edits]);
  useEffect(() => { const url = new URL(location.href); if (filter === "encontrado") url.searchParams.delete("estado"); else url.searchParams.set("estado", filter); history.replaceState(history.state, "", url); }, [filter]);
  // The next page is here before he gets to it.
  useEffect(() => { if (oneByOne && hasNextPage && !isFetching && !isFetchNextPageError && leads.length - at <= 8) void fetchNextPage(); }, [oneByOne, hasNextPage, isFetching, isFetchNextPageError, leads.length, at, fetchNextPage]);
  useEffect(() => { if (!turn) return; const title = review.current?.querySelector<HTMLElement>("[data-scout-title], [data-scout-end]"); title?.focus({ preventScroll: true }); review.current?.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" }); }, [turn, still]);

  const choose = (next: Filter, first: ScoutLead | null = null) => { setFilter(next); setTyped(""); setQ(""); setAt(0); setPinned(first); setOpenId(first?.id ?? null); setNotice(""); };
  const replace = (fresh: ScoutLead) => {
    client.setQueriesData<InfiniteData<ScoutPage, string | null>>({ queryKey: ["scouts", "leads"] }, data => data && { ...data, pages: data.pages.map(page => page.leads.some(lead => lead.id === fresh.id) ? { ...page, leads: page.leads.map(lead => lead.id === fresh.id ? fresh : lead) } : page) });
    setPinned(lead => lead?.id === fresh.id ? fresh : lead); setToasts(all => all.map(toast => toast.id === fresh.id ? { ...toast, lead: fresh } : toast)); setBacks(all => all[fresh.id] ? { ...all, [fresh.id]: { ...all[fresh.id], lead: fresh } } : all);
  };
  /** What he has written and the server does not have. If the page was lost before the answer, the same words may already be there. */
  const editOf = (lead: ScoutLead) => { const edit = edits[lead.id]; return edit && !(lead.draft && edit.base !== lead.draft.version && edit.text.trim() === lead.draft.text.trim()) ? edit : null; };
  const setEdit = (id: string, edit: ScoutEdit | null) => setEdits(all => edit ? { ...all, [id]: edit } : without(all, id));
  const setError = (id: string, text: string) => setErrors(all => text ? { ...all, [id]: text } : without(all, id));
  const reread = () => { void summary.refetch(); void client.invalidateQueries({ queryKey: ["scouts", "attention"] }); };
  const go = (next: number) => { restUntil.current = performance.now() + TAP_REST_MS; setAt(next); setTurn(value => value + 1); };
  const free = (id: string) => !locks.current.has(id) && performance.now() >= restUntil.current;

  /** Out of his sight at once; the next one takes its place. */
  const leave = (lead: ScoutLead) => { restUntil.current = performance.now() + TAP_REST_MS; setGone(all => ({ ...all, [lead.id]: true })); setBacks(all => without(all, lead.id)); setError(lead.id, ""); setNotice(""); if (oneByOne) setTurn(value => value + 1); else setOpenId(null); };
  const comeBack = (lead: ScoutLead) => { setGone(all => without(all, lead.id)); if (!oneByOne) return setOpenId(lead.id); const index = loaded.filter(row => row.id === lead.id || isHere(row)).findIndex(row => row.id === lead.id); if (index < 0) { setPinned(lead); go(0); } else go(index); };
  const needsHim = (lead: ScoutLead, why: string, doubt = false) => { dropToast(lead.id); setBacks(all => ({ ...all, [lead.id]: { lead, why, doubt } })); };
  const dropToast = (id: string) => { clearTimeout(timers.current.get(id)); timers.current.delete(id); setToasts(all => all.filter(toast => toast.id !== id)); };
  const showToast = (lead: ScoutLead, text: string) => { clearTimeout(timers.current.get(lead.id)); setToasts(all => [{ id: lead.id, lead, text }, ...all.filter(old => old.id !== lead.id)]); timers.current.set(lead.id, setTimeout(() => { dropToast(lead.id); setTimeout(reread, SETTLE_MS); }, UNDO_MS)); };

  /** One change at a time per lead. A change that another device already made counts as made. */
  async function change(lead: ScoutLead, work: ScoutWork, job: () => Promise<{ lead: ScoutLead }>, wanted?: ScoutState): Promise<ScoutLead | null> {
    if (!free(lead.id)) return null;
    locks.current.add(lead.id); setBusy(all => ({ ...all, [lead.id]: work })); setError(lead.id, "");
    try { const { lead: fresh } = await job(); replace(fresh); return fresh; }
    catch (reason) {
      const known = reason instanceof ScoutError ? reason : null;
      if (known?.lead) { replace(known.lead); if (wanted && known.lead.state === wanted) return known.lead; }
      if (known?.status === 409 && !known.lead) { setNotice(`${known.message} Volví a leer la lista; lo que escribiste sigue guardado en ella.`); setAt(0); void client.resetQueries({ queryKey: key }); }
      setError(lead.id, sayError(reason)); return null;
    } finally { locks.current.delete(lead.id); restUntil.current = performance.now() + TAP_REST_MS; setBusy(all => without(all, lead.id)); reread(); }
  }

  const fly = (id: string, job: Promise<ScoutLead | null>) => { flying.current.set(id, job); void job.finally(() => { if (flying.current.get(id) === job) flying.current.delete(id); }); };
  /** His one tap. It is saved on the server at once, so closing the page loses nothing; the server waits ten seconds before it leaves. */
  function send(lead: ScoutLead, words: string, base: number | null, copy: boolean, agreed: boolean): boolean {
    if (stopped || halting || !free(lead.id) || flying.current.has(lead.id)) return false;
    // The same key only to ask again about a tap that got no answer, never for one that the server already closed.
    const once = sendKey(lead.id, lead.send.over && !backs[lead.id]);
    setEdit(lead.id, { text: words, base }); leave(lead); showToast(lead, copy ? "Copiada: pégala y publícala tú" : lead.send.mode === "cola" ? "En la próxima tanda" : "Sale en unos segundos");
    fly(lead.id, (async () => {
      try {
        const { lead: fresh, result } = await scoutsApi.send(lead, words, base, once, copy, agreed); replace(fresh);
        // The server has it: if it ever comes back, the next tap is a new one.
        sendKey(lead.id, true);
        if (result === "unconfirmed") { needsHim(fresh, fresh.attention ?? "No sé si salió.", true); return null; }
        if (fresh.draft && fresh.draft.text.trim() !== words.trim()) setNotice("Esa ya estaba en camino con el texto de antes."); setEdit(lead.id, null); return fresh;
      } catch (reason) {
        // Nothing is repeated by itself: what failed, or is not known, goes back to him.
        const known = reason instanceof ScoutError ? reason : null, seen = known?.lead ?? lead; if (known?.code === "PALABRA_SIN_CONFIRMAR") void sheet.refetch(); if (known?.lead) replace(seen);
        if (seen.state === "enviado") { setEdit(lead.id, null); return seen; }
        if (!known || known.unsure) needsHim(seen, "No sé si llegó. Tócala otra vez: no se manda dos veces."); else { sendKey(lead.id, true); needsHim(seen, copy ? `No la publiques: ${known.message}` : known.message, seen.unconfirmed); }
        return null;
      } finally { reread(); }
    })()); return true;
  }
  function discard(lead: ScoutLead, reason: string) {
    if (!free(lead.id)) return; leave(lead); showToast(lead, "Descartada");
    fly(lead.id, (async () => {
      try { const { lead: fresh } = reason === SAID_NO ? await scoutsApi.optout(lead) : await scoutsApi.state(lead, "descartado", reason); replace(fresh); setEdit(lead.id, null); return fresh; }
      catch (error) { const known = error instanceof ScoutError ? error : null; if (known?.lead?.state === "descartado") { replace(known.lead); return known.lead; } needsHim(known?.lead ?? lead, `No se descartó. ${sayError(error)}`); return null; } finally { reread(); }
    })());
  }
  const takeBack = (lead: ScoutLead) => lead.send.queued ? scoutsApi.undo(lead) : scoutsApi.state(lead, lead.undoTo ?? "encontrado");
  async function undo(toast: Toast) {
    if (locks.current.has(toast.id)) return; locks.current.add(toast.id); setBusy(all => ({ ...all, [toast.id]: "state" })); clearTimeout(timers.current.get(toast.id));
    try {
      const job = flying.current.get(toast.id), lead = job ? await job : toast.lead; if (!lead) return;
      if (!lead.send.queued && !lead.undoTo) return setNotice("Eso ya no se puede deshacer.");
      const { lead: fresh } = await takeBack(lead); replace(fresh); if (fresh.state === "encontrado") { sendKey(fresh.id, true); comeBack(fresh); }
    } catch (error) { setNotice(`No se pudo deshacer. ${sayError(error)}`); } finally { locks.current.delete(toast.id); setBusy(all => without(all, toast.id)); dropToast(toast.id); reread(); }
  }
  async function move(lead: ScoutLead, to: ScoutState, reason?: string) {
    if (to === "descartado") return discard(lead, reason ?? "otro");
    const fresh = await change(lead, "state", () => scoutsApi.state(lead, to, reason), to); if (fresh) showToast(fresh, STATE_WORDS[to]);
  }
  async function unqueue(lead: ScoutLead) { if (!await change(lead, "state", () => takeBack(lead), "encontrado")) return; sendKey(lead.id, true); setGone(all => without(all, lead.id)); }
  /** No link to open: the server only keeps his text and that he said yes to it. */
  async function noted(lead: ScoutLead, words: string, base: number | null, agreed: boolean) { const kept = words.trim() === lead.draft?.text ? lead : (await scoutsApi.draft({ ...lead, draft: { text: words, version: base ?? 0 } }, words)).lead; return kept.state === "aprobado" ? { lead: kept } : scoutsApi.state(kept, "aprobado", undefined, agreed); }
  async function postedByHim(lead: ScoutLead, words: string, base: number | null, agreed: boolean) {
    const fresh = await change(lead, "state", async () => { const { lead: before } = lead.state === "aprobado" ? { lead } : lead.url ? await scoutsApi.send(lead, words, base, sendKey(lead.id), true, agreed) : await noted(lead, words, base, agreed); return before.state === "enviado" ? { lead: before } : scoutsApi.state(before, "enviado"); }, "enviado");
    if (fresh) { setEdit(lead.id, null); leave(fresh); showToast(fresh, "Enviado"); }
  }
  async function answer(lead: ScoutLead, sent: boolean) {
    if (!sent) return setError(lead.id, "No se vuelve a mandar sola, por si acaso salió. Si no está, pégala tú en la conversación y toca Sí; o descártala.");
    const fresh = await change(lead, "state", async () => scoutsApi.state(lead.state === "encontrado" ? (await scoutsApi.state(lead, "aprobado", undefined, true)).lead : lead, "enviado"), "enviado");
    if (fresh) { setEdit(lead.id, null); leave(fresh); showToast(fresh, "Enviado"); }
  }
  async function sayAge(lead: ScoutLead, said: RoughAge) {
    const fresh = await change(lead, "age", () => scoutsApi.age(lead, said)); if (!fresh) return;
    if (fresh.state === "descartado") { leave(fresh); return showToast(fresh, "Descartada"); } setNotice(fresh.bucket === "fecha" ? "Pasó a “Preguntar fecha”." : fresh.bucket === "espera" ? "Guardada. Sube sola cuando KONG tenga algo esas noches." : "Pasó a “Pendientes”."); setPinned(null); setAt(0); void client.resetQueries({ queryKey: key });
  }
  async function save(lead: ScoutLead) { const edit = editOf(lead); if (edit && await change(lead, "draft", () => scoutsApi.draft({ ...lead, draft: lead.draft && { ...lead.draft, version: edit.base } }, edit.text))) setEdit(lead.id, null); }
  async function halt(next: boolean) {
    if (halting) return; setHalting(true); setNotice("");
    try { await scoutsApi.stop(next); await summary.refetch(); } catch (reason) { setNotice(`${next ? "No se pudo parar." : "No se pudo reanudar."} ${sayError(reason)}`); } finally { setHalting(false); }
  }

  const card = (lead: ScoutLead, back?: Back) => <ScoutLeadCard key={lead.id} lead={lead} now={now} words={sheet.data ? sheet.data.words : sheet.isError ? null : []} stopped={stopped} busy={busy[lead.id] ?? null} error={errors[lead.id] ?? ""} edit={editOf(lead)} posted={postedToday(summary.data, lead)} doubt={back?.doubt ?? false} back={!!back && !back.doubt}
    onEdit={edit => setEdit(lead.id, edit)} onState={(to, reason) => void move(lead, to, reason)} onAge={said => void sayAge(lead, said)} onSave={() => void save(lead)} onWrite={() => void change(lead, "write", () => scoutsApi.write(lead))} onRules={state => void change(lead, "rules", () => scoutsApi.rules(lead, state))} onSend={(words, base, agreed) => void send(lead, words, base, false, agreed)} onCopied={(words, base, agreed) => send(lead, words, base, true, agreed)} onPosted={(words, base, agreed) => void postedByHim(lead, words, base, agreed)} onUnqueue={() => void unqueue(lead)} onAnswer={sent => void answer(lead, sent)} />;
  const totals = summary.data?.totals, left = totals && totals.encontrado !== null ? totals.encontrado : null, outbox = summary.data?.outbox ?? null;
  const robots = !summary.data || !summary.data.run || stopped || !summary.data.enabled ? "sin datos" as const : summary.data.run.state === "failed" ? "problema" as const : searchToday(summary.data).today ? "trabajando" as const : "parado" as const;
  const more = hasNextPage && <button type="button" disabled={isFetching} onClick={() => void fetchNextPage()} className={`${quiet} mt-4 w-full`}>{isFetching ? "Cargando…" : q && !searched ? "Buscar en más" : "Ver más"}</button>;
  const broken = <div role="alert" className="space-y-3 py-6"><p className={wrap}>No se pudieron leer las conversaciones. {pages.error instanceof ScoutError ? pages.error.message : ""}</p><button type="button" onClick={() => void pages.refetch()} className={main}>Volver a leer</button></div>;
  const row = (lead: ScoutLead, note: ReactNode, body: () => ReactNode) => <><button type="button" aria-expanded={openId === lead.id} onClick={() => setOpenId(id => id === lead.id ? null : lead.id)} className={`block min-h-14 w-full rounded py-3 text-left ${focus}`}><span className="block text-sm text-[#c4bfd2] [overflow-wrap:anywhere]"><bdi>{lead.partner?.name || lead.group || "Grupo sin nombre"}</bdi>. {note}</span><span dir="auto" className="mt-0.5 line-clamp-2 block text-base font-medium [overflow-wrap:anywhere]">{lead.ask || "Sin resumen"}</span></button>{openId === lead.id && <div className="mb-4 rounded-2xl border border-[#34303f] p-4 pb-5">{body()}</div>}</>;

  return <main className="min-h-screen bg-black text-white [color-scheme:dark]" data-testid="scouts-kong">
    <div className={`mx-auto max-w-xl px-4 pt-3 lg:grid lg:max-w-5xl lg:grid-cols-[20rem_minmax(0,1fr)] lg:grid-rows-[auto_1fr] lg:gap-x-12 ${toasts.length ? "pb-52" : "pb-12"}`}>
      <div>
        <Link href="/agents-office" className={`-ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 text-sm text-[#c4bfd2] ${focus}`}><ArrowLeft className="h-4 w-4" aria-hidden="true" />Oficina</Link>
        <header className="flex items-end justify-between gap-2"><div className="min-w-0 pb-2"><h1 className="text-[1.7rem] font-bold leading-tight tracking-[-0.02em]">Scouts KONG</h1><p className="mt-1 text-[15px] leading-snug text-[#c4bfd2]">Nada sale sin que tú lo toques.</p></div><div className="h-[6.5rem] w-36 shrink-0 max-[359px]:w-28"><Suspense fallback={null}><Robots state={robots} still={still} /></Suspense></div></header>
        <button type="button" disabled={halting || !summary.data} onClick={() => void halt(!stopped)} className={`${quiet} mb-4 w-full ${stopped ? "border-[#8be0b0] text-[#8be0b0]" : "border-[#ff8089] text-[#ffb3b8]"}`}>{halting ? "Un momento…" : stopped ? "Reanudar" : "Parar todo"}</button>
        {stopped && <p role="status" className="mb-3 text-[15px] text-[#ffcf8a]">Todo parado: ni busca, ni redacta, ni manda. Lo que ya aprobaste espera.</p>}
        {summary.data ? <>{summary.isError && <p role="alert" className="mb-2 text-[15px] text-[#ffcf8a]">No se pudo actualizar. Estos números son de {kongAgo(new Date(summary.dataUpdatedAt).toISOString(), now)}.</p>}<Today summary={summary.data} now={now} /></>
          : summary.isError ? <div role="alert" className="space-y-2 text-[15px]"><p className={wrap}>No se pudieron leer los números de hoy. {summary.error instanceof ScoutError ? summary.error.message : ""}</p><button type="button" onClick={() => void summary.refetch()} className={textLink}>Volver a leer</button></div> : <p role="status" className="py-4 text-[15px]">Leyendo el día…</p>}
      </div>

      <section aria-label="Conversaciones" className="mt-5 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mt-14">
        {summary.data && <PartnersAway count={summary.data.lists.negocio} away={summary.data.lists.away} onDone={() => { reread(); void client.resetQueries({ queryKey: key }); }} />}{summary.data && <TurnOnSources sources={summary.data.sources} />}
        {(waiting.length > 0 || (returned > 0 && attention.isError)) && <section aria-labelledby="scouts-attention" data-testid="scouts-attention" className="mb-5 rounded-2xl border-2 border-[#ff8089] px-4 pb-1 pt-3"><h2 id="scouts-attention" className="text-lg font-semibold">Necesitan tu atención</h2>
          {attention.isError && returned > 0 && <p role="alert" className="py-2 text-[15px]">No se pudieron leer las que volvieron. <button type="button" onClick={() => void attention.refetch()} className={textLink}>Volver a leer</button></p>}
          <ul role="list" aria-live="polite" className="divide-y divide-[#25212f]">{waiting.map(back => <li key={back.lead.id}>{row(back.lead, <strong className={`font-semibold ${back.doubt ? "text-[#ffcf8a]" : "text-[#ffb3b8]"}`}>{back.doubt ? "Sin confirmar. " : ""}{back.why}</strong>, () => card(back.lead, back))}</li>)}</ul></section>}
        {outbox !== null && outbox > 0 && filter !== "aprobado" && <button type="button" data-testid="scouts-outbox" onClick={() => choose("aprobado")} className={`mb-3 flex min-h-11 w-full items-center justify-between gap-3 rounded-xl bg-[#17131f] px-4 text-left text-[15px] text-[#c4bfd2] ${focus}`}><span>{outbox === 1 ? "1 espera" : `${outbox} esperan`} a la próxima tanda</span><span className="text-[#c9b2ff] underline underline-offset-4">Ver</span></button>}
        <div role="group" aria-label="Qué conversaciones ver" className="-mx-4 flex gap-2 overflow-x-auto px-4 py-1 [scrollbar-width:none] lg:mx-0 lg:flex-wrap lg:px-0">{FILTERS.map(([id, label]) => { const n = id === "todas" ? null : id === "fecha" || id === "edad" ? summary.data?.lists[id] ?? null : id === "encontrado" ? left : totals?.[id] ?? null; return <button key={id} type="button" aria-pressed={filter === id} onClick={() => choose(id)} className={`${chip} shrink-0 ${filter === id ? "!bg-white !text-black" : ""}`}>{label}{n !== null ? ` ${n}` : ""}</button>; })}</div>
        {filter === "encontrado" && (summary.data?.lists.espera ?? 0) > 0 && <p className="mt-2 text-sm text-[#c4bfd2]">{summary.data!.lists.espera} más con fecha, pero KONG todavía no tiene nada esas noches. Suben solas cuando lo tenga.</p>}
        <label className="mt-2 block"><span className="sr-only">Buscar por grupo o por lo que piden</span><input type="search" value={typed} onChange={event => setTyped(event.target.value)} placeholder="Buscar grupo o petición" autoComplete="off" className={field} /></label>
        {notice && <p role="alert" className={`mt-3 rounded-2xl border border-[#ffb648] px-4 py-3 text-[15px] ${wrap}`}>{notice}</p>}
        <ul role="list" aria-label="Lo último que tocaste" aria-live="polite" data-testid="scouts-toasts" className="pointer-events-none fixed inset-x-0 bottom-0 z-[200] mx-auto flex max-h-[45svh] max-w-xl flex-col gap-2 overflow-y-auto px-4 pb-[max(1rem,env(safe-area-inset-bottom))] empty:hidden">{toasts.map(toast => <li key={toast.id} className="pointer-events-auto relative flex min-h-14 shrink-0 items-center gap-3 overflow-hidden rounded-2xl border border-[#5d5870] bg-[#25212f] py-1 pl-4 pr-2 shadow-[0_8px_30px_#000]">
          <p className="min-w-0 flex-1 text-[15px] leading-snug"><strong className={toast.text === "Enviado" ? "text-[#8be0b0]" : ""}>{toast.text}</strong><bdi className="block truncate text-sm text-[#c4bfd2]">{toast.lead.partner?.name || toast.lead.group || toast.lead.ask}</bdi></p>
          {(toast.lead.undoTo || toast.lead.send.queued || flying.current.has(toast.id)) && <button type="button" disabled={!!busy[toast.id]} onClick={() => void undo(toast)} className={`min-h-11 rounded-full px-4 text-base font-semibold text-[#c9b2ff] disabled:opacity-60 ${focus}`}>{busy[toast.id] ? "Un momento…" : "Deshacer"}<span className="sr-only"> {toast.lead.group}</span></button>}
          <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-[#a274ff] motion-safe:animate-[scouts-undo_10s_linear_forwards] motion-reduce:hidden" /></li>)}</ul>

        <div ref={review} className="mt-4 scroll-mt-4">
          {pages.isPending ? <p role="status" className="py-8">Buscando conversaciones…</p> : pages.isError && !loaded.length ? broken
            : oneByOne ? <>
              {current ? card(current) : pages.isFetchingNextPage || hasNextPage ? isFetchNextPageError ? <div role="alert" className="space-y-3 py-6"><p data-scout-end="" tabIndex={-1} className="outline-none">No se pudieron traer más.</p><button type="button" onClick={() => void fetchNextPage()} className={main}>Volver a intentar</button></div> : <p role="status" data-scout-end="" tabIndex={-1} className="py-8 outline-none">Trayendo más…</p>
                : <div className="py-6"><p data-scout-end="" tabIndex={-1} className="text-xl font-bold outline-none">{loaded.length ? "Ya viste todas las pendientes." : "No hay pendientes."}</p><p className="mt-1 text-[15px] text-[#c4bfd2]">{!summary.data || searchToday(summary.data).checked.length ? "Cuando los scouts encuentren más, salen aquí. También puedes pegar una." : "Hoy no se ha podido revisar ningún sitio, así que puede haber más. También puedes pegar una."}</p><button type="button" onClick={() => { setAt(0); setPinned(null); void client.resetQueries({ queryKey: key }); }} className={`${quiet} mt-4`}>Volver a leer</button></div>}
              {leads.length > 0 && <nav aria-label="Pasar de una a otra" className="mt-5 flex items-center justify-between gap-2 border-t border-[#25212f] pt-3"><button type="button" disabled={at === 0} onClick={() => go(at - 1)} className={textLink}>Anterior</button><p className="text-sm text-[#c4bfd2]">{filter === "fecha" ? `${leads.length} sin fecha` : filter === "edad" ? `${leads.length} por confirmar` : left === null ? "" : left === 1 ? "Queda 1" : `Quedan ${left}`}</p><button type="button" disabled={!current} onClick={() => go(at + 1)} className={textLink}>Siguiente</button></nav>}
            </> : <>
              {filter === "aprobado" && !q && <p className="mb-2 text-[15px] leading-snug text-[#c4bfd2]">Ya dijiste que sí y todavía no han salido. No cuentan como enviadas.</p>}
              {q && !searched && <p className="mb-2 text-sm text-[#c4bfd2]">Busqué solo en las {loaded.length} que ya se cargaron.</p>}
              {!leads.length ? <p role="status" className="py-6 text-[15px] text-[#c4bfd2]">{q ? "Ninguna coincide." : "Aquí no hay ninguna."}</p> : <ul role="list" className="divide-y divide-[#25212f]">{leads.map(lead => <li key={lead.id} style={openId === lead.id ? undefined : { contentVisibility: "auto", containIntrinsicSize: "auto 84px" }}>{row(lead, <span className="text-[#c9b2ff]">{STATE_WORDS[lead.state]}</span>, () => card(lead))}</li>)}</ul>}
              {isFetchNextPageError && <p role="alert" className="mt-3 text-[15px] text-[#ff8089]">No se pudieron traer más.</p>}{more}
            </>}
        </div>
      </section>

      <div className="mt-8 lg:col-start-1 lg:row-start-2 lg:mt-6"><div className="pb-5"><PasteConversations onSaved={lead => { choose(lead.state === "encontrado" && (lead.bucket === "fecha" || lead.bucket === "edad") ? lead.bucket : lead.state, lead); setGone(all => without(all, lead.id)); reread(); }} /></div><GroupPosts /><ScoutsLearned /><ScoutsFacts /><ScoutsWords /></div>
    </div>
    <style>{"@keyframes scouts-undo{from{transform:scaleX(1)}to{transform:scaleX(0)}}"}</style>
  </main>;
}
