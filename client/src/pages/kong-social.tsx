import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { KONG_SOCIAL_API, KongSocialError, approvePieces, changeFormats, readWeek, markScheduled, rejectPiece, savePieceLink, stopAll, switchAuto } from "@/components/kong-social/kong-social-api";
import { NETWORK_NAME, addDays, allByHand, aloneNetworks, byDay, canApprove, count, dayName, dayWords, destinations, dayOf, groupPieces, hands, isApproved, isPast, needsOwner, networkList, weekdayShort, whenOf, type DayGroup, type PieceGroup } from "@/components/kong-social/kong-social-model";
import { GroupCard, focus, main, other, type Files } from "@/components/kong-social/kong-social-piece";
import { ApproveWeek, EditGroup, PieceViewer, RejectGroup } from "@/components/kong-social/kong-social-dialogs";
import { AutoPanel, DailyReport, Guestlists, Missing, MixFormats, Working } from "@/components/kong-social/kong-social-side";
import { MyFiles } from "@/components/kong-social/kong-social-mine";
import { ByHandList, LinkList } from "@/components/kong-social/kong-social-by-hand";
import type { KongHandNetwork, KongMedia, KongPiece, KongWeek } from "@/components/kong-social/kong-social-types";

// "Redes KONG": the owner sees the week, and only what he says yes to goes out. This screen publishes nothing by itself.
type Open = { kind: "view"; piece: KongPiece; media: KongMedia } | { kind: "edit" | "reject"; group: PieceGroup } | { kind: "week"; groups: PieceGroup[]; leftOut: string[] } | null;
type Notice = { bad: boolean; text: string; session?: boolean } | null;

/** One short word for the strip: what the owner has to know of that day. */
function dayState(pieces: KongPiece[]) {
  const has = (...states: KongPiece["state"][]) => pieces.some(piece => states.includes(piece.state));
  return has("waiting_owner") ? { text: "por ver", tone: "text-[#ffb98a]" } : has("held", "needs_media", "failed") ? { text: "parada", tone: "text-[#ff8b96]" } : has("approved", "queued") ? { text: "lista", tone: "text-[#c9b2ff]" } : has("published") ? { text: "salió", tone: "text-[#86efac]" } : { text: "", tone: "" };
}
function DayStrip({ days, onOpen }: { days: DayGroup[]; onOpen: (day: string) => void }) {
  const cell = "flex min-h-[4.5rem] flex-col items-center justify-start rounded-xl border border-[#25212f] bg-[#100d16] py-2";
  return <nav aria-label="Días de la semana" className="grid grid-cols-7 gap-1 sm:gap-2" data-testid="kong-social-days">{days.map(({ day, pieces }) => {
    const alive = pieces.filter(piece => piece.state !== "rejected"), active = groupPieces(alive), state = dayState(alive), name = `${dayName(day)}: ${count(active.length, "pieza", "piezas")}${state.text ? `, ${state.text}` : ""}`;
    const inside = <><span className="text-xs text-[#a9a4b8]">{weekdayShort(day)} {Number(day.slice(8))}</span><span className={cn("mt-0.5 text-lg font-semibold leading-tight", !active.length && "text-[#8a8399]")}>{active.length}</span><span className={`text-[11px] sm:text-xs ${state.tone}`}>{state.text}</span></>;
    if (!pieces.length) return <div key={day} className={cell} role="img" aria-label={name}>{inside}</div>;
    return <a key={day} href={`#dia-${day}`} aria-label={name} className={`${cell} hover:border-[#5d5870] ${focus}`} onClick={event => { event.preventDefault(); onOpen(day); const title = document.getElementById(`dia-${day}`); title?.scrollIntoView({ block: "start" }); title?.focus({ preventScroll: true }); }}>{inside}</a>;
  })}</nav>;
}

export default function KongSocialPage() {
  const client = useQueryClient(), [picked, setPicked] = useState<string | null>(null), key = useMemo(() => [KONG_SOCIAL_API, "week", picked ?? "suggested"], [picked]);
  const query = useQuery({ queryKey: key, queryFn: () => readWeek(picked), retry: false, staleTime: 0, refetchOnWindowFocus: true });
  const week = query.data, [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState<Open>(null), [notice, setNotice] = useState<Notice>(null), [busy, setBusy] = useState<ReadonlySet<string>>(new Set()), sending = useRef(false);
  /** Hash of each piece as the owner first saw it, or as he said that he saw it again. */
  const [seen, setSeen] = useState<Record<string, string>>({}), [fileState, setFileState] = useState<Files["state"]>({});
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  const look = useCallback((pieces: KongPiece[], again: boolean) => setSeen(old => { const fresh = pieces.filter(piece => again ? old[piece.id] !== piece.hash : !(piece.id in old)); return fresh.length ? { ...old, ...Object.fromEntries(fresh.map(piece => [piece.id, piece.hash])) } : old; }), []);
  useEffect(() => { if (week) look(week.items, false); }, [week, look]);
  const files = useMemo<Files>(() => ({ state: fileState, tell: (url, state) => setFileState(old => old[url] === state ? old : { ...old, [url]: state }) }), [fileState]);
  const changed = (piece: KongPiece) => piece.id in seen && seen[piece.id] !== piece.hash;

  const put = (items: KongPiece[]) => client.setQueryData<KongWeek>(key, old => old && { ...old, items: old.items.map(item => items.find(next => next.id === item.id) ?? item) });
  const fail = (error: unknown, what: string) => {
    const known = error instanceof KongSocialError ? error : new KongSocialError("server", "El servidor no pudo responder.");
    setNotice({ bad: true, session: known.kind === "session", text: known.kind === "no-answer" ? `No hubo respuesta: no sé si ${what}. Revisa cómo quedó antes de repetir.` : known.kind === "changed" ? "Esa pieza cambió desde que la viste. Mírala otra vez." : [...new Set([known.message, ...known.problems])].join(" ") });
    if (known.kind !== "session") void query.refetch();
  };
  /** One order at a time: a second tap on any button does nothing. */
  const order = async (ids: string[], what: string, work: () => Promise<void>) => {
    if (sending.current) return;
    sending.current = true; setBusy(new Set(ids)); setNotice(null);
    // A reading that left before this order would bring the old state back.
    try { await client.cancelQueries({ queryKey: key }); await work(); } catch (error) { setOpen(null); fail(error, what); } finally { sending.current = false; setBusy(new Set()); }
  };
  const approve = (pieces: KongPiece[]) => order(pieces.map(piece => piece.id), groupPieces(pieces).length === 1 ? "quedó aprobada" : "quedaron aprobadas", async () => {
    const answer = await approvePieces(pieces), yes = pieces.filter(piece => answer.approved.includes(piece.id)), groups = groupPieces(yes), lost = groupPieces(pieces.filter(piece => !yes.includes(piece))).length, alone = yes.flatMap(aloneNetworks), hand = yes.flatMap(hands);
    put(answer.items); setOpen(null);
    void client.invalidateQueries({ queryKey: [KONG_SOCIAL_API, "report"] });
    const first = !groups.length ? "No se aprobó ninguna."
      : groups.length > 1 ? `${groups.length} piezas aprobadas. Cada una sale a su hora.${hand.length ? " Las que programas tú te quedan en la lista." : ""}`
        : !alone.length ? `Aprobada. Queda en la lista para que la programes en ${networkList(hand)}.` : `Aprobada. Sale el ${whenOf(yes[0].slotAt)} en ${networkList(alone)}.${hand.length ? ` En ${networkList(hand)} la programas tú.` : ""}`;
    setNotice({ bad: lost > 0, text: lost ? `${first} ${lost === 1 ? "1 cambió desde que la viste: mírala otra vez." : `${lost} cambiaron desde que las viste: míralas otra vez.`}` : first });
    if (lost) void query.refetch();
  });
  const reject = (pieces: KongPiece[], all: boolean) => order(pieces.map(piece => piece.id), "quedó rechazada", async () => {
    // One by one: if it stops half way, the ones that were rejected are shown like that.
    for (const piece of pieces) { const { item } = await rejectPiece(piece); put([item]); look([item], true); }
    setOpen(null); setNotice({ bad: false, text: all ? "Rechazada. No sale en ninguna red." : `Rechazada en ${networkList(pieces.flatMap(piece => piece.networks))}. En las otras sigue igual.` });
  });
  const mark = (piece: KongPiece, network: KongHandNetwork, scheduled: boolean) => order([piece.id], "quedó marcada", async () => { const { item } = await markScheduled(piece, network, scheduled); put([item]); setNotice({ bad: false, text: scheduled ? `Marcada como programada en ${NETWORK_NAME[network]}.` : "Vuelve a la lista para programar." }); });
  const link = (piece: KongPiece, network: KongHandNetwork, url: string) => order([piece.id], "se guardó el enlace", async () => { const { item } = await savePieceLink(piece, network, url); put([item]); void client.invalidateQueries({ queryKey: [KONG_SOCIAL_API, "report"] }); setNotice({ bad: false, text: `Guardado. Sus vistas de ${NETWORK_NAME[network]} se leen cuando pase un día, si la red lo permite.` }); });
  const mix = () => { const rows = week?.proposal ?? []; return order(rows.map(row => row.id), "cambiaron", async () => { const { items: next, changed: left } = await changeFormats(rows), done = rows.length - left.length; put(next); look(next, true); setNotice({ bad: left.length > 0, text: `${done === 1 ? "1 video nuevo en camino" : `${done} videos nuevos en camino`}. Cuando estén hechos, míralos y apruébalos.${left.length ? ` ${left.length === 1 ? "1 no cambió" : `${left.length} no cambiaron`}, porque ya no esperaba tu sí o su hora está cerca.` : ""}` }); void query.refetch(); }); };
  const obey = (what: string, work: () => ReturnType<typeof stopAll>) => order(["auto"], what, async () => {
    const { auto, back, late, inApp } = await work(); client.setQueryData<KongWeek>(key, old => old && { ...old, auto }); void query.refetch();
    setNotice({ bad: late > 0 || inApp > 0, text: auto.on ? "Encendido. En unos minutos verás en cada pieza a qué hora sale." : [back ? `${back === 1 ? "1 pieza vuelve" : `${back} piezas vuelven`} a esperar tu sí.` : "Nada más sale solo.", late ? `${late === 1 ? "1 ya estaba" : `${late} ya estaban`} saliendo y no se pudo parar.` : "", inApp ? `${inApp === 1 ? "1 ya está programada" : `${inApp} ya están programadas`} dentro de la app: quítala${inApp === 1 ? "" : "s"} allí.` : ""].filter(Boolean).join(" ") });
  });
  const saved = (rows: KongPiece[], voided: boolean, done: boolean) => { put(rows); look(rows, true); if (!done) return; setOpen(null); setNotice({ bad: false, text: rows.every(isApproved) ? "Guardado." : voided ? "Guardado. La aprobación se anuló: mírala y apruébala otra vez." : rows.some(needsOwner) ? "Guardado. Falta tu sí." : "Guardado." }); void query.refetch(); };

  // Everything is counted as he sees it: one post, whatever the number of networks.
  const items = week?.items ?? [], tally = (test: (piece: KongPiece) => boolean) => groupPieces(items.filter(test)).length, able = items.filter(piece => canApprove(piece, now)), movedKeys = groupPieces(able).filter(group => group.pieces.some(changed)), batch = groupPieces(able).filter(group => !group.pieces.some(changed)), days = week ? byDay(week.weekOf, items) : [];
  const waiting = tally(needsOwner), stopped = tally(piece => ["held", "needs_media", "failed"].includes(piece.state)), approved = tally(isApproved), published = tally(piece => piece.state === "published"), moved = movedKeys.length, late = tally(piece => needsOwner(piece) && isPast(piece, now));
  const leftOut = [...moved ? [moved === 1 ? "1 pieza no entra porque cambió. Mírala y pulsa «Ya vi el cambio»." : `${moved} piezas no entran porque cambiaron. Míralas y pulsa «Ya vi el cambio» en cada una.`] : [], ...late ? [late === 1 ? "1 pieza no entra porque su hora ya pasó." : `${late} piezas no entran porque su hora ya pasó.`] : []];
  // Open by itself: today, and the days where he has something to do. Once open it stays: nothing moves under his finger when he approves the last one.
  const wasOpen = useRef(new Set<string>()), [turned, setTurned] = useState<Record<string, boolean>>({}), today = dayOf(now); for (const { day, pieces } of days) if (day === today || pieces.some(needsOwner)) wasOpen.current.add(day);
  const isOpen = (day: string) => turned[day] ?? wasOpen.current.has(day), turn = (day: string, on: boolean) => setTurned(old => ({ ...old, [day]: on }));
  const error = query.error instanceof KongSocialError ? query.error : query.error ? new KongSocialError("server", "El servidor no pudo responder.") : null;
  const go = (days: number) => { if (week) { setNotice(null); setPicked(addDays(week.weekOf, days)); } }, step = `h-11 w-11 rounded-full ${focus}`;
  const enter = <Button className={main} onClick={() => window.location.reload()}>Entrar otra vez</Button>;
  return <main className="min-h-screen bg-black text-white [color-scheme:dark]" data-testid="kong-social">
    <div className="mx-auto max-w-6xl px-4 pb-44 pt-3">
      <Link href="/agents-office" className={`-ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 text-sm text-[#c4bfd2] ${focus}`}><ArrowLeft className="h-4 w-4" aria-hidden="true" />Oficina</Link>
      <h1 className="mt-1 text-[1.7rem] font-bold leading-tight tracking-[-0.02em]">Redes KONG</h1>
      {query.isPending && <div className="mt-6" data-testid="kong-social-loading"><p role="status" className="text-[15px] text-[#c4bfd2]">Buscando la semana…</p><div aria-hidden="true" className="mt-4 grid gap-4 lg:grid-cols-2">{[0, 1].map(item => <Skeleton key={item} className="h-72 rounded-2xl bg-[#17131f]" />)}</div></div>}
      {error && <div role="alert" className="mt-6 max-w-xl space-y-3" data-testid="kong-social-error" data-kind={error.kind}>
        <p className="text-[17px] leading-snug">{week ? "No se pudo actualizar. Lo de abajo es lo último que se leyó." : ["session", "owner", "absent"].includes(error.kind) ? "" : "No se pudo leer la semana."} {error.message}</p>
        {error.kind === "session" ? enter : error.kind !== "owner" && <Button className={main} disabled={query.isFetching} onClick={() => void query.refetch()}>{query.isFetching ? "Leyendo…" : "Volver a leer"}</Button>}
        {!week && picked && error.kind !== "session" && <Button variant="outline" className={`ml-2 ${other}`} onClick={() => setPicked(null)}>Ir a la semana de ahora</Button>}
      </div>}
      {week && !week.enabled && <p className="mt-6 max-w-xl text-[17px] leading-snug" data-testid="kong-social-off">Las redes de KONG están apagadas en este servidor. No se prepara ni se publica nada.</p>}
      {week && <>
        {week.enabled && <div className="mt-2 flex items-center gap-1"><Button variant="ghost" size="icon" className={`-ml-2 ${step}`} aria-label="Semana anterior" onClick={() => go(-7)}><ChevronLeft className="!size-5" /></Button><p className="text-[17px] font-medium" aria-live="polite" data-testid="kong-social-week">{dayWords(week.weekOf)} al {dayWords(addDays(week.weekOf, 6))}</p><Button variant="ghost" size="icon" className={step} aria-label="Semana siguiente" onClick={() => go(7)}><ChevronRight className="!size-5" /></Button></div>}
        {week.enabled && week.auto && <div className="mt-3"><AutoPanel auto={week.auto} queued={items.filter(isApproved).length} busy={busy.size > 0} onSwitch={on => void obey(on ? "se encendió" : "se apagó", () => switchAuto(on))} onStop={() => void obey("se paró todo", stopAll)} /></div>}
        {items.length > 0 && <p className="mb-4 mt-1 text-[15px] leading-relaxed text-[#c4bfd2]" data-testid="kong-social-summary">{[waiting && `${waiting} ${waiting === 1 ? "espera" : "esperan"} tu sí`, approved && count(approved, "aprobada", "aprobadas"), published && count(published, "publicada", "publicadas"), stopped && `${stopped} no ${stopped === 1 ? "sale" : "salen"} todavía`].filter(Boolean).join(" · ")}{week.missing.length > 0 && <span className="lg:hidden"> · <a href="#falta" className={`underline decoration-[#5d5870] underline-offset-4 ${focus}`}>{count(week.missing.length, "cosa falta", "cosas faltan")} para publicar solo</a></span>}</p>}
        {week.enabled && week.guestlists && <Guestlists count={week.guestlists} />}
        {week.note && <p className="mb-4 text-[15px] leading-relaxed text-[#c4bfd2]" data-testid="kong-social-note">{week.note}</p>}
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
          <div className="min-w-0">
            {items.length > 0 && <DayStrip days={days.filter(day => day.inWeek)} onOpen={day => turn(day, true)} />}
            {!items.length && week.enabled && <p className="mt-4 rounded-2xl border border-dashed border-[#4a4458] px-5 py-10 text-[17px] leading-snug" data-testid="kong-social-empty">Todavía no hay piezas para esta semana. Cuando la fábrica las prepare, aparecen aquí para que las apruebes.</p>}
            <ByHandList key={week.weekOf} pieces={items} files={files} now={now} busy={busy} onDone={(piece, network, scheduled) => void mark(piece, network, scheduled)} />
            <LinkList pieces={items} now={now} busy={busy} onLink={(piece, network, url) => void link(piece, network, url)} />
            {days.filter(day => day.pieces.length).map(({ day, inWeek, pieces }) => { const shown = isOpen(day), groups = groupPieces(pieces), state = dayState(pieces.filter(piece => piece.state !== "rejected")); return <section key={day} aria-labelledby={`dia-${day}`} className="mt-4 first-of-type:mt-6"><h2><button id={`dia-${day}`} type="button" aria-expanded={shown} onClick={() => turn(day, !shown)} className={`flex min-h-12 w-full scroll-mt-4 items-center gap-3 rounded-md text-left ${focus}`} data-testid="kong-social-day"><span className="min-w-0 flex-1 text-xl font-semibold first-letter:uppercase">{dayName(day)}{!inWeek && <span className="text-base font-normal text-[#a9a4b8]"> (fuera de esta semana)</span>}</span><span className="shrink-0 text-sm text-[#a9a4b8]">{count(groups.length, "pieza", "piezas")}{state.text && <span className={state.tone}> · {state.text}</span>}</span><ChevronRight aria-hidden="true" className={cn("h-5 w-5 shrink-0 text-[#a9a4b8]", shown && "rotate-90")} /></button></h2>
              {shown && <div className="mt-2 grid gap-4">{groups.map(group => <GroupCard key={group.key} group={group} now={now} accounts={week.accounts} files={files} changed={group.pieces.some(changed)} busy={group.pieces.some(piece => busy.has(piece.id))} onSeen={() => look(group.pieces, true)} onOpen={(piece, media) => setOpen({ kind: "view", piece, media })} onApprove={able => void approve(able)} onEdit={() => setOpen({ kind: "edit", group })} onReject={() => setOpen({ kind: "reject", group })} onUndo={(piece, network) => void mark(piece, network, false)} />)}</div>}</section>; })}
          </div>
          <div className="space-y-4">{(week.enabled || week.missing.length > 0) && <Missing rows={week.missing} />}{week.proposal && <MixFormats proposal={week.proposal} busy={busy.size > 0} onMix={() => void mix()} />}{week.enabled && week.working && <Working rows={week.working} designs={week.designs} />}{week.enabled && <MyFiles />}{week.enabled && <DailyReport now={now} />}</div>
        </div>
      </>}
    </div>
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40">
      <div role="status" aria-live="polite" className="mx-auto max-w-6xl px-4">{notice && <div className={cn("pointer-events-auto mb-2 flex flex-wrap items-center justify-between gap-2 rounded-2xl border bg-[#17131f] px-4 py-2 text-[15px] leading-snug shadow-2xl", notice.bad ? "border-[#ff9a52]" : "border-[#a274ff]")} data-testid="kong-social-notice"><p className="min-w-0 flex-1 py-1">{notice.text}</p>{notice.session ? enter : <Button variant="ghost" className={`min-h-11 rounded-full ${focus}`} onClick={() => setNotice(null)}>Cerrar</Button>}</div>}</div>
      {batch.length > 0 && <div className="pointer-events-auto border-t border-[#2f2a3b] bg-[#0b0910]/95 pb-[env(safe-area-inset-bottom)] backdrop-blur" data-testid="kong-social-approve-bar"><div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
        <p className="text-sm leading-snug text-[#c4bfd2]"><strong className="text-white">{count(batch.length, "pieza", "piezas")}</strong>: {destinations(batch.flatMap(group => group.pieces)).map(row => `${row.pieces} a ${NETWORK_NAME[row.network]}`).join(", ")}</p>
        <Button className={`${main} max-sm:w-full`} aria-haspopup="dialog" disabled={busy.size > 0} onClick={() => setOpen({ kind: "week", groups: batch, leftOut })} data-testid="approve-week">Aprobar toda la semana</Button>
      </div></div>}
    </div>
    {open?.kind === "view" && week && <PieceViewer piece={open.piece} media={open.media} accounts={week.accounts} files={files} onClose={() => setOpen(null)} />}
    {open?.kind === "edit" && week && <EditGroup group={open.group} accounts={week.accounts} onSaved={saved} onStale={() => void query.refetch()} onClose={() => setOpen(null)} />}
    {open?.kind === "reject" && <RejectGroup group={open.group} busy={busy.size > 0} onReject={pieces => void reject(pieces, pieces.length === open.group.pieces.length)} onClose={() => setOpen(null)} />}
    {open?.kind === "week" && week && <ApproveWeek weekOf={week.weekOf} groups={open.groups} leftOut={open.leftOut} accounts={week.accounts} files={files} busy={busy.size > 0} onApprove={pieces => void approve(pieces)} onClose={() => setOpen(null)} />}
  </main>;
}
