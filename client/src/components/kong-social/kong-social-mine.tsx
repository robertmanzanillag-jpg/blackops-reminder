import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { KONG_SOCIAL_API, KongSocialError, judgeVideo, readSongNames, readSongs, readVideos, uploadSong, uploadVideo } from "./kong-social-api";
import { Body, Panel } from "./kong-social-dialogs";
import { count, momentText, plainName, readMoment, whenOf } from "./kong-social-model";
import { focus, main, other } from "./kong-social-piece";
import type { KongMySongs, KongMyVideo, KongMyVideos } from "./kong-social-types";

// What only the owner can give: his own videos, watched by him, and the files of the songs.
const VIDEOS = [KONG_SOCIAL_API, "clips"], SONGS = [KONG_SOCIAL_API, "songs"], NAMES = [KONG_SOCIAL_API, "song-names"];
const field = "min-h-11 w-full rounded-md border border-[#4a4458] bg-[#0d0b12] px-3 text-base text-white", help = "text-[15px] leading-snug text-[#c4bfd2]", warn = "text-[15px] leading-snug text-[#ffb98a]";
const words = (error: unknown, lost: string) => { const known = error instanceof KongSocialError ? error : new KongSocialError("server", "El servidor no pudo responder."); return known.kind === "no-answer" ? lost : known.kind === "session" ? "Tu sesión terminó. Recarga la página, entra otra vez y repítelo." : [known.message, ...known.problems.filter(text => text !== known.message)].join(" "); };

/** One order at a time, with its progress and its answer in words. */
function useOrder() {
  const [busy, setBusy] = useState<string | null>(null), [percent, setPercent] = useState<number | null>(null), [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null), sending = useRef(false);
  const run = async (id: string, lost: string, work: (progress: (percent: number) => void) => Promise<string>) => {
    if (sending.current) return; sending.current = true; setBusy(id); setSaid(null); setPercent(null);
    try { setSaid({ bad: false, text: await work(setPercent) }); } catch (error) { setSaid({ bad: true, text: words(error, lost) }); } finally { sending.current = false; setBusy(null); setPercent(null); }
  };
  return { busy, percent, said, say: setSaid, run };
}
/** A picker that reads as a button and also works with the keyboard. */
function PickFile({ label, accept, disabled, onFile }: { label: string; accept: string; disabled: boolean; onFile: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return <><Button type="button" className={main} disabled={disabled} onClick={() => input.current?.click()}>{label}</Button><input ref={input} type="file" accept={accept} hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) onFile(file); }} /></>;
}
function Said({ order }: { order: ReturnType<typeof useOrder> }) {
  return <><div role="status" aria-live="polite">{order.busy && order.percent !== null && <div className="mt-3"><p className={help}>{order.percent < 100 ? `Subiendo, ${order.percent} %` : "Ya subió. Guardando…"}</p><div aria-hidden="true" className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#2f2a3b]"><div className="h-full bg-[#a274ff]" style={{ width: `${order.percent}%` }} /></div></div>}{order.said && !order.said.bad && <p className="mt-3 text-[15px] text-[#86efac]">{order.said.text}</p>}</div>{order.said?.bad && <p role="alert" className={`mt-3 ${warn}`}>{order.said.text}</p>}</>;
}
const Lost = ({ what, again }: { what: string; again: () => void }) => <div role="alert" className="space-y-3"><p className={warn}>No se pudo leer {what}.</p><Button variant="outline" className={other} onClick={again}>Volver a leer</Button></div>;

/** The choice of a video that is of no club. */
const GENERAL = "*";
const STATE = { pending: { name: "Por ver", tone: "text-[#ffb98a]" }, usable: { name: "Se puede usar", tone: "text-[#86efac]" }, refused: { name: "No se usa", tone: "text-[#a9a4b8]" } } as const;
function MyVideo({ video, open, busy, onToggle, onJudge }: { video: KongMyVideo; open: boolean; busy: boolean; onToggle: () => void; onJudge: (use: boolean) => void }) {
  // "Se puede usar" means that he saw all of it, so it waits until the last second has been on screen.
  const [watched, setWatched] = useState(false), [broken, setBroken] = useState(false), id = useId();
  return <li className="py-2" data-testid={`video-${video.id}`} data-state={video.state}>
    <button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle} className={`flex min-h-12 w-full items-center gap-3 rounded-md text-left ${focus}`}><span className="min-w-0 flex-1"><span className="block text-[15px] font-semibold">{video.general ? "Video general de la noche" : video.venue}</span>{video.general && <span className="block text-sm text-[#a9a4b8]">Grabado en {video.venue} (solo lo ves tú)</span>}<span className="block text-sm text-[#a9a4b8]">Subido el {whenOf(video.createdAt)}</span></span><span className={`text-sm font-medium ${STATE[video.state].tone}`}>{STATE[video.state].name}</span><ChevronRight aria-hidden="true" className={`h-5 w-5 shrink-0 text-[#a9a4b8] ${open ? "rotate-90" : ""}`} /></button>
    {open && <div id={id} className="pb-3 pt-2">
      <video src={video.url} controls playsInline preload="metadata" aria-label={video.general ? "Video general de la noche" : `Video de ${video.venue}`} className="mx-auto max-h-[52svh] w-full rounded-xl bg-black object-contain" onError={() => setBroken(true)} onEnded={() => setWatched(true)} onTimeUpdate={event => { const { currentTime, duration } = event.currentTarget; if (duration > 0 && currentTime >= duration - 0.3) setWatched(true); }} />
      {broken ? <p role="alert" className={`mt-3 ${warn}`}>Este navegador no puede abrir el video, así que aquí no se puede aprobar. Prueba en Safari o súbelo en MP4.</p> : video.state !== "usable" && !watched && <p id={`${id}-why`} className={`mt-3 ${help}`}>Míralo hasta el final. Si tú sales en el video, pulsa «No usar».</p>}
      <div className="mt-3 flex flex-wrap gap-2">{video.state !== "usable" && <Button className={main} disabled={busy || !watched || broken} aria-describedby={watched ? undefined : `${id}-why`} onClick={() => onJudge(true)}>Se puede usar</Button>}{video.state !== "refused" && <Button variant="outline" className={other} disabled={busy} onClick={() => onJudge(false)}>No usar</Button>}</div>
      {video.state === "usable" && <p className={`mt-3 ${help}`}>Si pulsas «No usar», se detienen las piezas hechas con él.</p>}
    </div>}
  </li>;
}
function Videos({ onClose }: { onClose: () => void }) {
  const client = useQueryClient(), query = useQuery({ queryKey: VIDEOS, queryFn: readVideos, retry: false }), order = useOrder(), [venue, setVenue] = useState(""), [place, setPlace] = useState(""), general = venue === GENERAL, from = general ? place.trim() : venue, where = useId(), [open, setOpen] = useState<string | null>(null), select = useId(), data = query.data;
  const first = data?.clips.find(video => video.state === "pending")?.id ?? null, begun = useRef(false);
  useEffect(() => { if (data && !begun.current) { begun.current = true; setOpen(first); } }, [data, first]);
  const put = (answer: KongMyVideos) => client.setQueryData(VIDEOS, answer), reload = () => void client.invalidateQueries({ queryKey: [KONG_SOCIAL_API, "week"] });
  const upload = (file: File) => void order.run("upload", "Se cortó la subida. Prueba otra vez con buena conexión.", async progress => { const known = new Set(data?.clips.map(video => video.id)), answer = await uploadVideo(from, file, progress, general); put(answer); setOpen(answer.clips.find(video => !known.has(video.id))?.id ?? null); return "Subido. Ahora míralo y di si se puede usar."; });
  const judge = (video: KongMyVideo, use: boolean) => void order.run(video.id, "No hubo respuesta: no sé si quedó guardado. Cierra y vuelve a abrir esta ventana.", async () => { const answer = await judgeVideo(video.id, use); put(answer); reload(); setOpen(answer.clips.find(item => item.state === "pending")?.id ?? null); return use ? video.general ? "Listo. Entra en las próximas agendas de la semana." : "Listo. Entra en las próximas piezas de ese local." : answer.late ? `No se usa más, pero ${answer.late === 1 ? "1 pieza ya estaba saliendo" : `${answer.late} piezas ya estaban saliendo`}.` : "No se usa. Las piezas hechas con él quedaron detenidas."; });
  return <Panel testId="kong-social-videos" title="Mis videos" onClose={onClose}><Body>
    <p className={help}>Videos reales tuyos de los locales. La fábrica solo usa los que tú viste y aprobaste, y les quita el sonido del lugar.</p>
    {query.isPending ? <p role="status" className="py-6">Leyendo tus videos…</p> : query.isError || !data ? <div className="py-4"><Lost what="la lista de videos" again={() => void query.refetch()} /></div> : <>
      <div className="mt-4 rounded-2xl border border-[#2f2a3b] p-4"><h3 className="font-semibold">Subir un video</h3><label htmlFor={select} className="mb-1.5 mt-3 block text-[15px]">¿De qué local es?</label><select id={select} value={venue} onChange={event => setVenue(event.target.value)} className={`${field} ${focus}`}><option value="">Elige el local</option><option value={GENERAL}>Video general de la noche</option>{data.venues.map(name => <option key={name}>{name}</option>)}</select>
        {general && <><label htmlFor={where} className="mb-1.5 mt-3 block text-[15px]">¿Dónde lo grabaste?</label><Input id={where} value={place} maxLength={80} onChange={event => setPlace(event.target.value)} aria-describedby={`${where}-help`} className={`${field} md:text-base ${focus}`} /><p id={`${where}-help`} className="mt-1 text-sm text-[#a9a4b8]">Es solo para ti: no se publica. El video va debajo de la agenda de la semana, nunca para una sola fiesta.</p></>}
        <div className="mt-3"><PickFile label={order.busy === "upload" ? "Subiendo…" : "Elegir el video"} accept="video/mp4,video/quicktime,video/webm,.mov,.mp4" disabled={from.length < 2 || !!order.busy} onFile={upload} /></div><p className="mt-2 text-sm text-[#a9a4b8]">En vertical y en la mejor calidad que tengas. No cierres esta ventana mientras sube.</p></div>
      <Said order={order} />
      {data.clips.length ? <ul className="mt-4 divide-y divide-[#2f2a3b]">{data.clips.map(video => <MyVideo key={video.id} video={video} open={open === video.id} busy={!!order.busy} onToggle={() => setOpen(open === video.id ? null : video.id)} onJudge={use => judge(video, use)} />)}</ul> : <p className={`mt-4 ${help}`}>Todavía no has subido ninguno. Mientras tanto se usan los flyers.</p>}
    </>}
  </Body></Panel>;
}

function Songs({ onClose }: { onClose: () => void }) {
  const client = useQueryClient(), query = useQuery({ queryKey: SONGS, queryFn: readSongs, retry: false }), names = useQuery({ queryKey: NAMES, queryFn: readSongNames, retry: false }), order = useOrder(), [open, setOpen] = useState<string | null>(null), [start, setStart] = useState("0:00"), at = useId(), data = query.data, moment = readMoment(start);
  const fileOf = (dj: string) => data?.songs.find(song => plainName(song.dj) === plainName(dj)), nameOf = (dj: string) => names.data?.songs.find(song => plainName(song.dj) === plainName(dj));
  const djs = data ? [...data.djs, ...data.songs.map(song => song.dj).filter(dj => !data.djs.some(name => plainName(name) === plainName(dj)))] : [];
  const pick = (dj: string) => { order.say(null); setOpen(open === dj ? null : dj); setStart(momentText(fileOf(dj)?.startSeconds ?? 0)); };
  const upload = (dj: string, file: File) => void order.run(dj, "Se cortó la subida. Prueba otra vez con buena conexión.", async progress => { const answer = await uploadSong(dj, moment!, file, progress); client.setQueryData<KongMySongs>(SONGS, answer); return `Guardada la canción de ${dj}. Se usa en los videos que se hagan desde ahora.`; });
  return <Panel testId="kong-social-songs" title="Canciones de los DJ" onClose={onClose}><Body>
    <p className={help}>Si subes el archivo, la canción va dentro del video. Sin archivo, YouTube y Facebook salen sin música, y en Instagram y TikTok la pones tú desde la app. Sube solo canciones que tengas permiso de usar.</p>
    {names.isError && <p className={`mt-3 ${warn}`}>No se pudo leer qué canción buscar de cada DJ.</p>}
    {query.isPending ? <p role="status" className="py-6">Leyendo las canciones…</p> : query.isError ? <div className="py-4"><Lost what="la lista de canciones" again={() => void query.refetch()} /></div> : !djs.length ? <p className={`mt-4 ${help}`}>Todavía no hay DJ en las próximas piezas.</p> : <ul className="mt-3 divide-y divide-[#2f2a3b]">{djs.map(dj => { const file = fileOf(dj), name = nameOf(dj), shown = open === dj; return <li key={dj} className="py-2" data-testid="song-dj">
      <button type="button" aria-expanded={shown} onClick={() => pick(dj)} className={`flex min-h-12 w-full items-center gap-3 rounded-md text-left ${focus}`}><span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="block text-[15px] font-semibold">{dj}</span><span className="block text-sm text-[#a9a4b8]">{name ? <>En la app: <span lang="en">{name.title}</span></> : names.isPending || names.isError ? "" : "Falta saber qué canción buscar"}</span></span><span className={`shrink-0 text-sm font-medium ${file ? "text-[#86efac]" : "text-[#ffb98a]"}`}>{file ? "Con archivo" : "Sin archivo"}</span><ChevronRight aria-hidden="true" className={`h-5 w-5 shrink-0 text-[#a9a4b8] ${shown ? "rotate-90" : ""}`} /></button>
      {shown && <div className="pb-3 pt-2"><label htmlFor={at} className="mb-1.5 block text-[15px]">¿Desde qué minuto suena?</label><Input id={at} inputMode="text" value={start} onChange={event => setStart(event.target.value)} aria-invalid={moment === null} aria-describedby={`${at}-help`} className={`max-w-32 ${field} md:text-base ${focus}`} /><p id={`${at}-help`} className={`mt-1 text-sm ${moment === null ? "text-[#ffb98a]" : "text-[#a9a4b8]"}`}>{moment === null ? "Escríbelo así: 1:30" : "Minuto y segundos, por ejemplo 1:30."}</p>
        <div className="mt-3"><PickFile label={order.busy === dj ? "Subiendo…" : file ? "Cambiar el archivo" : "Elegir la canción"} accept="audio/*,.mp3,.wav,.m4a,.flac,.aiff" disabled={moment === null || !!order.busy} onFile={chosen => upload(dj, chosen)} /></div><Said order={order} /></div>}
    </li>; })}</ul>}
  </Body></Panel>;
}

const Line = ({ title, note, alert, onOpen }: { title: string; note: string; alert: boolean; onOpen: () => void }) => <button type="button" aria-haspopup="dialog" onClick={onOpen} className={`flex min-h-14 w-full items-center gap-3 rounded-md py-2 text-left ${focus}`}><span className="flex-1"><span className="block text-[15px] font-semibold">{title}</span><span className={`block text-sm ${alert ? "text-[#ffb98a]" : "text-[#a9a4b8]"}`}>{note}</span></span><ChevronRight aria-hidden="true" className="h-5 w-5 text-[#a9a4b8]" /></button>;
export function MyFiles() {
  const videos = useQuery({ queryKey: VIDEOS, queryFn: readVideos, retry: false }), songs = useQuery({ queryKey: SONGS, queryFn: readSongs, retry: false }), [open, setOpen] = useState<"videos" | "songs" | null>(null);
  const clips = videos.data?.clips ?? [], pending = clips.filter(video => video.state === "pending").length, usable = clips.filter(video => video.state === "usable").length, without = songs.data ? songs.data.djs.filter(dj => !songs.data.songs.some(song => plainName(song.dj) === plainName(dj))).length : 0;
  return <section aria-labelledby="kong-mine" className="rounded-2xl border border-[#25212f] bg-[#100d16] p-4" data-testid="kong-social-mine"><h2 id="kong-mine" className="text-lg font-semibold">Lo que pones tú</h2><div className="mt-1 divide-y divide-[#25212f]">
    <Line title="Mis videos" alert={pending > 0 || videos.isError} note={videos.isPending ? "Leyendo…" : videos.isError ? "No se pudo leer" : pending ? `${pending} por ver` : usable ? count(usable, "se puede usar", "se pueden usar") : "Ninguno subido"} onOpen={() => setOpen("videos")} />
    <Line title="Canciones de los DJ" alert={songs.isError} note={songs.isPending ? "Leyendo…" : songs.isError ? "No se pudo leer" : !songs.data.djs.length ? "Sin DJ en las próximas piezas" : without ? `${without} de ${songs.data.djs.length} DJ sin archivo` : "Todas con archivo"} onOpen={() => setOpen("songs")} />
  </div>{open === "videos" && <Videos onClose={() => setOpen(null)} />}{open === "songs" && <Songs onClose={() => setOpen(null)} />}</section>;
}
