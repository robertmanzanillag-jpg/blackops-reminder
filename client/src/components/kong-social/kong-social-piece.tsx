import { useEffect, useRef, useState } from "react";
import { Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { GUESTLIST_NAME, NETWORK_NAME, STATE, canApprove, canChange, formatName, goesAlone, handPending, hands, hashtagText, hourOf, isApproved, isPast, linkOf, mediaOf, metricLines, networkList, notConnected, pieceName, readingAt, readingDue, scheduledIn, groupState, stoppedReason, type PieceGroup } from "./kong-social-model";
import type { KongAccount, KongHandNetwork, KongMedia, KongPiece } from "./kong-social-types";

export const focus = "outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black";
export const main = `min-h-11 rounded-full border-transparent bg-[#7c3aed] px-5 text-[15px] font-semibold text-white hover:bg-[#8b4df5] ${focus}`;
export const other = `min-h-11 rounded-full border-[#4a4458] bg-transparent px-4 text-[15px] text-white hover:bg-[#1d1927] ${focus}`;

/** What the browser could really show of each file. Nobody can approve a file that did not open. */
export type Files = { state: Record<string, "ok" | "error" | undefined>; tell: (url: string, state: "ok" | "error" | undefined) => void };
export function filesState(piece: KongPiece, files: Files): "ok" | "error" | undefined {
  const states = mediaOf(piece).map(media => files.state[media.url]);
  return states.includes("error") ? "error" : states.length && states.every(state => state === "ok") ? "ok" : undefined;
}

/** A still taken from each video that opened. Dozens of live videos at once are too much for a phone. */
const stills = new Map<string, string>();
function keepStill(video: HTMLVideoElement, url: string): boolean {
  if (stills.has(url)) return true; if (video.seeking || video.readyState < 2 || !video.videoWidth) return false;
  try { const canvas = document.createElement("canvas"); canvas.width = 360; canvas.height = Math.round(360 * video.videoHeight / video.videoWidth); canvas.getContext("2d")!.drawImage(video, 0, 0, canvas.width, canvas.height); stills.set(url, canvas.toDataURL("image/jpeg", 0.85)); return true; } catch { return false; }
}

export function PieceFile({ piece, media, files, eager = false, player = false, className }: { piece: KongPiece; media: KongMedia; files: Files; eager?: boolean; player?: boolean; className?: string }) {
  const video = piece.kind !== "flyer_photo", state = files.state[media.url], box = useRef<HTMLDivElement>(null), [near, setNear] = useState(eager), [, setTaken] = useState(0), still = player ? undefined : stills.get(media.url);
  useEffect(() => {
    if (near || !box.current) return;
    const watch = new IntersectionObserver(rows => { if (rows.some(row => row.isIntersecting)) setNear(true); }, { rootMargin: "500px" });
    watch.observe(box.current); return () => watch.disconnect();
  }, [near]);
  const good = () => files.tell(media.url, "ok"), bad = () => files.tell(media.url, "error"), fit = "h-full w-full object-contain", name = `${formatName(piece)} de ${pieceName(piece)}${media === piece.media ? "" : media === piece.media4k ? ", en 4K" : ", versión para TikTok"}`, take = (event: { currentTarget: HTMLVideoElement }) => { if (!player && keepStill(event.currentTarget, media.url)) setTaken(1); };
  return <div ref={box} className={cn("relative overflow-hidden bg-[#0d0b12]", className)} style={{ aspectRatio: `${media.width || 9} / ${media.height || 16}` }}>
    {state === "error" ? <p className="grid h-full place-items-center p-1 text-center text-[13px] leading-snug text-[#ff8b96]">El archivo no abrió</p>
      : still ? <img src={still} alt={name} className={fit} />
      : near && (video ? <video key={media.url} src={player ? media.url : `${media.url}#t=0.1`} aria-label={name} className={fit} playsInline preload="metadata" controls={player} autoPlay={player} muted={!player} tabIndex={player ? 0 : -1} onLoadedMetadata={good} onLoadedData={take} onSeeked={take} onError={bad} />
        : <img key={media.url} src={media.url} alt={name} className={fit} decoding="async" onLoad={good} onError={bad} />)}
    {!state && !player && <span className="pointer-events-none absolute inset-0 grid place-items-center text-[13px] text-[#a9a4b8] motion-safe:animate-pulse">Cargando…</span>}
    {video && !player && !eager && state === "ok" && <span aria-hidden="true" className="pointer-events-none absolute inset-0 grid place-items-center"><span className="grid h-11 w-11 place-items-center rounded-full bg-black/65"><Play className="ml-0.5 h-5 w-5 fill-white" /></span></span>}
  </div>;
}

const PieceTitle = ({ piece }: { piece: KongPiece }) => <p className="text-sm text-[#a9a4b8] [overflow-wrap:anywhere]">Título en YouTube: {piece.youtubeTitle ? <span lang="en" className="text-white">{piece.youtubeTitle}</span> : <span className="text-[#ffb98a]">falta</span>}</p>;
export function PieceText({ piece, title = true }: { piece: KongPiece; title?: boolean }) {
  return <div className="space-y-2 text-[15px] leading-relaxed [overflow-wrap:anywhere]" data-testid="piece-text">
    <p lang="en" className="whitespace-pre-wrap">{piece.caption}</p>{piece.hashtags.length > 0 && <p lang="en" className="text-[#c9b2ff]">{hashtagText(piece.hashtags)}</p>}{title && piece.networks.includes("youtube") && <PieceTitle piece={piece} />}
  </div>;
}

export function PieceNetworks({ piece, accounts }: { piece: KongPiece; accounts: KongAccount[] }) {
  const off = piece.state === "published" || piece.state === "rejected" ? [] : notConnected(accounts, piece.networks);
  return <p className="text-sm text-[#c4bfd2]"><span className="sr-only">Sale en: </span>{piece.networks.map((network, index) => <span key={network}>{index > 0 && " · "}{NETWORK_NAME[network] ?? network}{network === "instagram" && " (Reel)"}{hands(piece).some(hand => hand === network) ? " (lo programas tú)" : off.includes(network) && <span className="text-[#ffb98a]"> sin conectar</span>}</span>)}</p>;
}

function Results({ pieces, now }: { pieces: KongPiece[]; now: number }) {
  return <div className="mt-4 grid gap-4 border-t border-[#25212f] pt-4 sm:grid-cols-2" data-testid="piece-results">{([["A las 24 horas", 24, "at24h"], ["A los 7 días", 168, "at7d"]] as const).map(([title, hours, name]) => {
    const rows = pieces.filter(piece => piece.results?.[name] || readingDue(piece, hours, now)).flatMap(piece => metricLines(piece.networks, piece.results?.[name]));
    return <section key={title} aria-label={`Resultados ${title.toLowerCase()}`}><h4 className="text-sm font-semibold">{title}</h4>
      {!rows.length ? <p className="mt-1 text-sm text-[#a9a4b8]">Se mide el {readingAt(pieces[0], hours)}</p> : <ul className="mt-1 space-y-1 text-sm text-[#c4bfd2]">{rows.map(row => <li key={row.network}><span className="text-white">{NETWORK_NAME[row.network]}:</span> {row.text}</li>)}</ul>}
    </section>; })}</div>;
}

const EXPERIMENT = { caption: "el texto", time: "la hora", format: "el formato" } as const;
const wordsOf = (piece: KongPiece) => `${piece.caption}\n${piece.hashtags.join(" ")}`;
function StateText({ state, children }: { state: KongPiece["state"]; children?: string }) { return <span className={`inline-flex items-center gap-2 text-sm font-medium ${STATE[state]?.text ?? "text-white"}`}><span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${STATE[state]?.dot ?? "bg-white"}`} />{children ?? STATE[state]?.name ?? state}</span>; }
/** One post. Its versions for each network share the picture, the text and one yes; what is different in a network is said. */
export function GroupCard({ group, now, accounts, files, changed, busy, onSeen, onOpen, onApprove, onEdit, onReject, onUndo }: {
  group: PieceGroup; now: number; accounts: KongAccount[]; files: Files; changed: boolean; busy: boolean;
  onSeen: () => void; onOpen: (piece: KongPiece, media: KongMedia) => void; onApprove: (pieces: KongPiece[]) => void; onEdit: () => void; onReject: () => void; onUndo: (piece: KongPiece, network: KongHandNetwork) => void;
}) {
  const { lead, pieces } = group, many = pieces.length > 1, { state, mixed } = groupState(group), name = `${pieceName(lead)}${lead.kind === "flyer_photo" ? ", foto" : ["still", "short", "hook", "list"].includes(lead.format ?? "") ? `, ${formatName(lead)}` : ""}`, waiting = pieces.filter(piece => piece.state === "waiting_owner"), able = waiting.filter(piece => canApprove(piece, now)), late = waiting.some(piece => isPast(piece, now));
  const opened = able.map(piece => filesState(piece, files)), file = opened.includes("error") ? "error" : opened.length && opened.every(one => one === "ok") ? "ok" : undefined;
  const why = late ? "Su hora ya pasó. Cámbiala en Editar para poder aprobarla." : !able.length ? null : changed ? "Cambió desde que la viste. Mírala otra vez." : file === "error" ? "Un archivo no abrió, así que todavía no se puede aprobar." : null;
  const title = `piece-${lead.id}`, note = `${title}-note`, verb = lead.kind === "flyer_photo" ? "Ver en grande" : "Reproducir";
  // The same file and the same text are shown once, with the networks that they are for.
  const shown: { piece: KongPiece; media: KongMedia; of: KongPiece[] }[] = []; for (const piece of pieces) for (const media of mediaOf(piece)) { const there = shown.find(row => row.media.url === media.url); if (there) there.of.push(piece); else shown.push({ piece, media, of: [piece] }); }
  const texts: KongPiece[][] = []; for (const piece of pieces) { const there = texts.find(rows => wordsOf(rows[0]) === wordsOf(piece)); if (there) there.push(piece); else texts.push([piece]); }
  const alone = pieces.filter(piece => goesAlone(piece) && !hands(piece).length), readyByHand = pieces.filter(piece => goesAlone(piece) && hands(piece).length), waits = [...new Set(waiting.flatMap(piece => piece.waits ? [piece.waits] : []))], reasons = pieces.flatMap(piece => { const text = stoppedReason(piece); return text ? [{ piece, text }] : []; }), songs = pieces.filter(piece => piece.song !== undefined && hands(piece).length), song = songs[0]?.song, large = pieces.find(piece => piece.media4k), pending = pieces.flatMap(handPending), test = pieces.find(piece => piece.experiment)?.experiment, published = pieces.filter(piece => piece.state === "published"), youtube = pieces.find(piece => piece.networks.includes("youtube"));
  return <article aria-labelledby={title} data-testid={`piece-${lead.id}`} data-pieces={pieces.map(piece => piece.id).join(" ")} data-state={state} className={cn("rounded-2xl border border-[#25212f] bg-[#100d16] p-3 sm:p-4", state === "rejected" && "opacity-75", changed && waiting.length && "border-[#ff9a52]")}>
    <header className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h3 id={title} className="text-base font-semibold">{hourOf(lead.slotAt)} · {lead.venue || "Sin local"}</h3><p data-testid="piece-state"><StateText state={state} /></p>
    </header>
    {reasons.map(({ piece, text }) => <p key={piece.id} className="mb-3 border-l-4 border-[#ff3347] pl-3 text-[15px] leading-snug [overflow-wrap:anywhere]" data-testid="piece-reason">{many ? `${networkList(piece.networks)}. ` : ""}{piece.state === "failed" ? text.startsWith("Salió") ? "Aviso" : "No salió" : piece.state === "rejected" ? "Rechazada" : "No sale todavía"}: {text}</p>)}
    <div className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-3 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4">
      <div className="space-y-2">{!shown.length && <div className="grid aspect-[9/16] place-items-center rounded-lg border border-dashed border-[#4a4458] p-3 text-center text-sm text-[#a9a4b8]">Sin foto ni video</div>}
        {shown.map(({ piece, media, of }, index) => { const extra = index > 0, where = media === piece.media && !piece.networks.every(network => network === "tiktok") ? networkList(of.flatMap(one => one.networks)) : "TikTok"; return <div key={media.url} className={extra ? "flex items-center gap-2" : undefined}>
          {files.state[media.url] === "error" ? <div className="w-full"><PieceFile piece={piece} media={media} files={files} className="rounded-lg" /><Button variant="outline" className={`mt-2 w-full px-2 ${other}`} onClick={() => files.tell(media.url, undefined)}>Cargar otra vez</Button></div>
            : <button type="button" aria-haspopup="dialog" onClick={() => onOpen(piece, media)} className={`block shrink-0 rounded-lg ${extra ? "w-16" : "w-full"} ${focus}`}><PieceFile piece={piece} media={media} files={files} className="rounded-lg" /><span className="sr-only">{verb}</span></button>}
          {extra && files.state[media.url] !== "error" && <span className="text-xs leading-snug text-[#a9a4b8]">En {where}{where === "TikTok" ? ", sin la dirección web" : ""}</span>}</div>; })}</div>
      <div className="min-w-0 space-y-2">
        <ul className="space-y-1">{pieces.map(piece => <li key={piece.id} className="flex flex-wrap items-baseline gap-x-2"><PieceNetworks piece={piece} accounts={accounts} />{mixed && <StateText state={piece.state} />}</li>)}</ul>
        <p className="text-sm text-[#a9a4b8]" data-testid="piece-format"><span className="font-medium text-white">{formatName(lead)}</span>{shown[0]?.media.seconds ? `, ${Math.round(shown[0].media.seconds)} s` : ""}</p>
        {lead.news && <p className="text-sm font-medium text-[#c9b2ff]" data-testid="piece-news">Sale por su guestlist abierta</p>}
        {pieces.flatMap(piece => piece.sound && piece.networks.includes("instagram") ? [<p key={`${piece.id}-sound`} className="text-sm text-[#a9a4b8]" data-testid="piece-sound">{piece.sound === "none" ? piece.media?.sound === "own" ? "Instagram: sale solo, con la música del video" : "Instagram: sale solo, sin canción" : "Instagram: con la canción del DJ, a mano"}</p>] : [])}
        {large && <Button variant="ghost" aria-haspopup="dialog" className={`-ml-3 min-h-11 whitespace-normal rounded-full px-3 text-left text-sm underline underline-offset-4 ${focus}`} onClick={() => onOpen(large, large.media4k!)}>En YouTube y Facebook sale en 4K: verlo</Button>}
        {lead.guestlistFor && <p className="text-sm font-medium">{GUESTLIST_NAME[lead.guestlistFor]}</p>}
        {texts.map(rows => <div key={rows[0].id}>{texts.length > 1 && <p className="text-sm font-semibold">En {networkList(rows.flatMap(piece => piece.networks))}:</p>}<PieceText piece={rows[0]} title={false} /></div>)}
        {youtube && <PieceTitle piece={youtube} />}
        {songs.length > 0 && <p className="text-sm text-[#a9a4b8] [overflow-wrap:anywhere]">{song ? <>Canción que le pones tú: <span lang="en" className="text-white">{song.title}</span>, de {song.dj}</> : <span className="text-[#ffb98a]">Falta la canción</span>}</p>}
        {test && <p className="text-sm text-[#a9a4b8] [overflow-wrap:anywhere]">Prueba: solo cambia {EXPERIMENT[test.variable] ?? "una cosa"}{test.variable === "format" ? "" : ` (${test.variant})`}.</p>}
      </div>
    </div>
    {alone.length > 0 && <p className="mt-3 text-[15px] font-semibold text-[#c9b2ff]" data-testid="piece-alone">Sale solo a las {hourOf(alone[0].slotAt)} en {networkList(alone.flatMap(piece => piece.networks))}.</p>}
    {readyByHand.length > 0 && <p className="mt-3 text-[15px] text-[#c9b2ff]">{networkList(readyByHand.flatMap(piece => piece.networks))}: lista sin que tengas que aprobarla.</p>}
    {waits.length > 0 && <p className="mt-3 text-[15px] text-[#c4bfd2]" data-testid="piece-waits">No sale solo. {waits.join(" ")}</p>}
    {published.length > 0 && <Results pieces={published} now={now} />}
    {pending.length > 0 && <p className="mt-3 text-[15px] text-[#ffb98a]">En {networkList(pending)} falta que la programes tú. <a href="#a-mano" className={`underline underline-offset-4 ${focus}`}>Ir a la lista</a></p>}
    {pieces.flatMap(piece => hands(piece).flatMap(network => { const url = linkOf(piece, network); return url ? [<p key={`${piece.id}-${network}-link`} className="mt-1 text-[15px] text-[#c4bfd2]">{NETWORK_NAME[network]}: ya salió. <a href={url} target="_blank" rel="noreferrer" className={`text-[#c9b2ff] underline underline-offset-4 ${focus}`}>Ver en {NETWORK_NAME[network]}</a></p>] : []; }))}
    {pieces.flatMap(piece => scheduledIn(piece).filter(network => !linkOf(piece, network)).map(network => <p key={`${piece.id}-${network}`} className="mt-1 flex flex-wrap items-center gap-x-2 text-[15px] text-[#c4bfd2]">{NETWORK_NAME[network]}: ya la programaste.<Button variant="ghost" disabled={busy} className={`min-h-11 rounded-full px-3 text-[15px] underline underline-offset-4 ${focus}`} aria-label={`Deshacer: no está programada en ${NETWORK_NAME[network]} la pieza de ${name}`} onClick={() => onUndo(piece, network)}>Deshacer</Button></p>))}
    {why && <div id={note} className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[15px] text-[#ffb98a]" data-testid="piece-note"><p>{why}</p>{changed && !late && <Button variant="outline" className={other} onClick={onSeen}>Ya vi el cambio</Button>}</div>}
    {/* The first place is never taken by another button: a second tap on "Aprobar" finds only words. */}
    {pieces.some(canChange) && <div className="mt-3 flex flex-wrap items-center gap-2">
      {waiting.length ? <Button className={main} disabled={busy || !able.length || changed || file !== "ok"} aria-describedby={why ? note : undefined} aria-label={`Aprobar la pieza de ${name}`} onClick={() => onApprove(able)}>{busy ? "Un momento…" : "Aprobar"}</Button>
        : alone.length || readyByHand.length ? null : pieces.some(isApproved) ? <span className="inline-flex min-h-11 items-center px-5 text-[15px] font-semibold text-[#c9b2ff]">Aprobada</span> : null}
      <Button variant="outline" className={other} disabled={busy} aria-haspopup="dialog" aria-label={`Editar la pieza de ${name}`} onClick={onEdit}>Editar</Button>
      <Button variant="ghost" className={`min-h-11 rounded-full px-4 text-[15px] text-[#c4bfd2] ${focus}`} disabled={busy} aria-haspopup="dialog" aria-label={alone.length ? `No publicar la pieza de ${name}` : `Rechazar la pieza de ${name}`} onClick={onReject}>{alone.length ? "No publicar" : "Rechazar"}</Button>
    </div>}
  </article>;
}
