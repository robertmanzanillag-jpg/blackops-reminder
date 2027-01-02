import { useEffect, useState, type FormEvent } from "react";
import { Copy, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { KONG_OWN_MUSIC, NETWORK_NAME, formatName, fullText, handPending, hands, isPast, linkPending, pieceName, scheduledAt, whenOf } from "./kong-social-model";
import { PieceFile, focus, main, other, type Files } from "./kong-social-piece";
import type { KongHandNetwork, KongPiece } from "./kong-social-types";

const FIRST = 3, keyOf = (piece: KongPiece, network: KongHandNetwork) => `${network}-${piece.id}`;
/** What never goes out by itself: TikTok, and the Reels that take their music inside Instagram. The owner posts them and says when it is done. */
export function ByHandList({ pieces, files, now, busy, onDone }: { pieces: KongPiece[]; files: Files; now: number; busy: ReadonlySet<string>; onDone: (piece: KongPiece, network: KongHandNetwork, scheduled: boolean) => void }) {
  // One that gets its mark stays in its place: a second tap never lands on the next piece.
  const [listed, setListed] = useState<ReadonlySet<string>>(new Set()), [copied, setCopied] = useState<{ id: string; what: "song" | "text"; text: string; ok: boolean } | null>(null), [all, setAll] = useState(false);
  const pending = pieces.flatMap(piece => handPending(piece).map(network => keyOf(piece, network)));
  const rows = pieces.flatMap(piece => hands(piece).map(network => ({ piece, network, id: keyOf(piece, network) }))).filter(row => pending.includes(row.id) || (listed.has(row.id) && !!scheduledAt(row.piece, row.network))).sort((a, b) => a.piece.slotAt.localeCompare(b.piece.slotAt) || a.id.localeCompare(b.id));
  const fresh = pending.filter(id => !listed.has(id)).join("\n");
  useEffect(() => { if (fresh) setListed(old => new Set([...old, ...fresh.split("\n")])); }, [fresh]);
  if (!rows.length) return null;
  const copy = async (id: string, what: "song" | "text", text: string) => { let ok = true; try { await navigator.clipboard.writeText(text); } catch { ok = false; } setCopied({ id, what, text, ok }); };
  return <section id="a-mano" aria-labelledby="kong-by-hand" className="mt-6 scroll-mt-4 rounded-2xl border border-[#4a4458] bg-[#100d16] p-4" data-testid="kong-social-by-hand">
    <h2 id="kong-by-hand" className="text-lg font-semibold">{rows.some(row => row.network === "instagram") ? "Para programar a mano" : "Para programar en TikTok"}{pending.length > 0 && ` (${pending.length})`}</h2>
    <p className="mt-1 text-[15px] leading-snug text-[#c4bfd2]">{!pending.length ? "Ya están todas programadas." : `Descarga el video, copia el texto, busca la canción dentro de la app (si el video no la lleva ya) y prográmalo a esta hora de Miami.${rows.some(row => row.network === "instagram") ? " En Instagram va como Reel, sin compartirlo en el feed." : ""}`}</p>
    <ul className="mt-2 divide-y divide-[#25212f]">{(all ? rows : rows.slice(0, FIRST)).map(({ piece, network, id }) => {
      const media = (network === "tiktok" ? piece.tiktok?.media : null) ?? piece.media, done = !!scheduledAt(piece, network), name = `${NETWORK_NAME[network]}, ${pieceName(piece)}`, { song } = piece, mine = copied?.id === id ? copied : null, good = (what: "song" | "text") => mine?.what === what && mine.ok;
      return <li key={id} className="flex gap-3 py-4" data-testid={`hand-${id}`}>
        {media && <PieceFile piece={piece} media={media} files={files} eager className="w-14 shrink-0 self-start rounded-md" />}
        <div className="min-w-0 flex-1"><h3 className="text-[15px] font-semibold">{NETWORK_NAME[network]} · {whenOf(piece.slotAt)} · {piece.venue}</h3><p className="text-sm text-[#a9a4b8]">{formatName(piece)}</p>
          {!done && isPast(piece, now) && <p className="text-sm text-[#ffb98a]">Su hora ya pasó.</p>}
          {song !== undefined && <p className="mt-1 text-[15px] leading-snug [overflow-wrap:anywhere]" data-testid="hand-song">{song ? <><span className="text-[#a9a4b8]">Canción: </span><span lang="en">{song.title}</span>, de {song.dj}</> : <span className="text-[#ffb98a]">Falta la canción</span>}</p>}
          {media?.sound === "own" && <p className="mt-1 text-[15px] font-medium leading-snug text-[#c9b2ff]" data-testid="hand-own-music">{KONG_OWN_MUSIC}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {media && <Button asChild variant="outline" className={other}><a href={media.url} download={`kong-${network}-${piece.slotAt.slice(0, 10)}-${piece.id}.${piece.kind === "flyer_photo" ? "jpg" : "mp4"}`.replace(/[^\w.-]/g, "-")} aria-label={`Descargar el video de ${name}`}><Download aria-hidden="true" />Descargar</a></Button>}
            <Button variant="outline" className={other} aria-label={`Copiar texto de ${name}`} onClick={() => void copy(id, "text", fullText(piece))}><Copy aria-hidden="true" />{good("text") ? "Texto copiado" : "Copiar texto"}</Button>
            {song && <Button variant="outline" className={`${other} px-3 text-sm`} aria-label={`Copiar nombre de la canción de ${name}`} onClick={() => void copy(id, "song", song.searchText)}><Copy aria-hidden="true" />{good("song") ? "Canción copiada" : "Copiar nombre de la canción"}</Button>}
            {done ? <><span className="inline-flex min-h-11 items-center px-3 text-[15px] font-semibold text-[#86efac]">Programado</span><Button variant="ghost" className={`min-h-11 rounded-full px-3 text-[15px] text-[#c4bfd2] underline underline-offset-4 sm:ml-16 max-sm:ml-auto ${focus}`} disabled={busy.has(piece.id)} aria-label={`Deshacer: no está programada la de ${name}`} onClick={() => onDone(piece, network, false)}>Deshacer</Button></>
              : <Button className={main} disabled={busy.has(piece.id)} aria-label={`Ya lo programé: ${name}`} onClick={() => onDone(piece, network, true)}>Ya lo programé</Button>}
          </div>
          <p role="status" className="sr-only">{good("text") ? "Texto copiado" : good("song") ? "Nombre de la canción copiado" : ""}</p>
          {mine && !mine.ok && <div role="alert" className="mt-2 text-sm text-[#ffb98a]">No se pudo copiar. Mantén pulsado este texto para copiarlo:<p lang="en" className="mt-1 select-all whitespace-pre-wrap text-white [overflow-wrap:anywhere]">{mine.text}</p></div>}
        </div></li>; })}</ul>
    {rows.length > FIRST && <Button variant="ghost" aria-expanded={all} className={`min-h-11 rounded-full px-3 text-[15px] underline underline-offset-4 ${focus}`} onClick={() => setAll(!all)}>{all ? "Ver menos" : `Ver las ${rows.length}`}</Button>}
  </section>;
}

/** One that he posted in the app: with its link, its numbers count like the rest. */
function LinkRow({ piece, network, busy, onLink }: { piece: KongPiece; network: KongHandNetwork; busy: boolean; onLink: (piece: KongPiece, network: KongHandNetwork, url: string) => void }) {
  const [url, setUrl] = useState(""), id = `enlace-${keyOf(piece, network)}`, send = (event: FormEvent) => { event.preventDefault(); if (url.trim()) onLink(piece, network, url.trim()); };
  return <li className="py-4" data-testid={`link-${keyOf(piece, network)}`}><form onSubmit={send}>
    <label htmlFor={id} className="text-[15px] leading-snug"><span className="font-semibold">{NETWORK_NAME[network]} · {whenOf(piece.slotAt)} · {piece.venue}</span><span className="block text-sm text-[#a9a4b8]">{formatName(piece)}. Enlace del post:</span></label>
    <div className="mt-2 flex flex-wrap gap-2"><input id={id} aria-label={`Enlace de ${NETWORK_NAME[network]}, ${pieceName(piece)}`} type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={url} onChange={event => setUrl(event.target.value)} placeholder={network === "tiktok" ? "tiktok.com/@kongnightlife/video/…" : "instagram.com/reel/…"} className={`min-h-11 min-w-0 flex-1 basis-56 rounded-xl border border-[#4a4458] bg-black px-3 text-base text-white placeholder:text-[#8a8399] ${focus}`} />
      <Button type="submit" variant="outline" className={other} disabled={busy || !url.trim()} aria-label={`Guardar el enlace de ${NETWORK_NAME[network]}, ${pieceName(piece)}`}>Ya salió: guardar</Button></div>
  </form></li>;
}
export function LinkList({ pieces, now, busy, onLink }: { pieces: KongPiece[]; now: number; busy: ReadonlySet<string>; onLink: (piece: KongPiece, network: KongHandNetwork, url: string) => void }) {
  const [all, setAll] = useState(false), rows = pieces.flatMap(piece => linkPending(piece, now).map(network => ({ piece, network }))).sort((a, b) => b.piece.slotAt.localeCompare(a.piece.slotAt)); if (!rows.length) return null;
  return <section aria-labelledby="kong-links" className="mt-4 rounded-2xl border border-[#25212f] bg-[#100d16] p-4" data-testid="kong-social-links">
    <h2 id="kong-links" className="text-lg font-semibold">¿Ya las publicaste? Pega el enlace</h2>
    <p className="mt-1 text-[15px] leading-snug text-[#c4bfd2]">Con el enlace se leen sus vistas donde la red lo permite. En TikTok usa el enlace largo, el que lleva «/video/» y un número.</p>
    <ul className="divide-y divide-[#25212f]">{(all ? rows : rows.slice(0, FIRST)).map(({ piece, network }) => <LinkRow key={keyOf(piece, network)} piece={piece} network={network} busy={busy.has(piece.id)} onLink={onLink} />)}</ul>
    {rows.length > FIRST && <Button variant="ghost" aria-expanded={all} className={`min-h-11 rounded-full px-3 text-[15px] underline underline-offset-4 ${focus}`} onClick={() => setAll(!all)}>{all ? "Ver menos" : `Ver las ${rows.length}`}</Button>}
  </section>;
}
