import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { KONG_SOCIAL_API, KongSocialError, readReport } from "./kong-social-api";
import { KONG_FORMAT_NAME, KONG_WEEK_DESIGN, NETWORK_NAME, UNKNOWN, addDays, count, dayName, dayOf, hourOf, networkList, readNumber, whenOf } from "./kong-social-model";
import { focus, main, other } from "./kong-social-piece";
import type { KongAuto, KongDesigns, KongWeek, KongWorking } from "./kong-social-types";

export function Missing({ rows }: { rows: string[] }) {
  return <section aria-labelledby="kong-missing" id="falta" className="scroll-mt-4 rounded-2xl border border-[#25212f] bg-[#100d16] p-4" data-testid="kong-social-missing">
    <h2 id="kong-missing" className="text-lg font-semibold">Falta para publicar solo</h2>
    {rows.length ? <ul className="mt-2 list-disc space-y-2 pl-5 text-[15px] leading-snug text-[#dcd8e6]">{rows.map(row => <li key={row} className="[overflow-wrap:anywhere]">{row}</li>)}</ul> : <p className="mt-2 text-[15px] text-[#c4bfd2]">Nada.</p>}
  </section>;
}

/** His standing yes. What it does is said before he switches it on, and stopping everything asks once more. */
export function AutoPanel({ auto, queued, busy, onSwitch, onStop }: { auto: KongAuto; queued: number; busy: boolean; onSwitch: (on: boolean) => void; onStop: () => void }) {
  const [asking, setAsking] = useState(false), said = auto.at ? ` ${auto.on ? "Lo encendiste" : "Lo apagaste"} tú el ${whenOf(auto.at)}` : "";
  return <section aria-labelledby="kong-auto" className={`mb-4 rounded-2xl border bg-[#100d16] p-4 ${auto.on ? "border-[#a274ff]" : "border-[#4a4458]"}`} data-testid="kong-social-auto" data-on={auto.on}>
    <h2 id="kong-auto" className="text-lg font-semibold">Publicar solo: {auto.on ? "encendido" : "apagado"}</h2>
    <p className="mt-1 max-w-2xl text-[15px] leading-snug text-[#c4bfd2]">{auto.on ? "Lo que hace el equipo sale a su hora sin esperar tu sí. Lo ves aquí al menos dos horas antes y puedes pulsar «No publicar». Lo que cambies tú espera tu sí." : "Cada pieza espera tu sí. Si lo enciendes, lo que hace el equipo con los eventos de KONG sale a su hora, y aquí lo puedes parar."}{said}</p>
    <p className="mt-2 max-w-2xl text-[15px] leading-snug text-[#c4bfd2]" data-testid="auto-limits">TikTok no sale solo por ahora: te queda en la lista para programarlo. En Instagram, la mitad sale sola y sin canción; la otra mitad la programas tú, con la canción del DJ.</p>
    {asking ? <div role="group" aria-label="Parar todo" className="mt-3"><p className="text-[15px] leading-snug text-[#ffb98a]">¿Parar todo? Apaga «Publicar solo» y saca de la cola también lo que aprobaste tú. Todo vuelve a esperar tu sí. Solo para lo que hace este equipo: lo que pusiste tú u otros en el Social Hub sigue igual.</p><div className="mt-2 flex flex-wrap gap-2"><Button className={`${main} bg-[#b4232f] hover:bg-[#c92d3a]`} disabled={busy} onClick={() => { setAsking(false); onStop(); }}>Sí, parar todo</Button><Button variant="outline" className={other} onClick={() => setAsking(false)}>No</Button></div></div>
      : <div className="mt-3 flex flex-wrap gap-2"><Button variant={auto.on ? "outline" : undefined} className={auto.on ? other : main} disabled={busy} onClick={() => onSwitch(!auto.on)}>{auto.on ? "Apagar" : "Encender"}</Button>{(auto.on || queued > 0) && <Button variant="outline" className={`${other} border-[#ff3347] text-[#ff8b96]`} disabled={busy} onClick={() => setAsking(true)}>Parar todo</Button>}</div>}
  </section>;
}
/** One line: what is open in the app and what has its post. */
export function Guestlists({ count: { open, posted, missing, warning } }: { count: NonNullable<KongWeek["guestlists"]> }) {
  return <div className="mb-4 text-[15px] leading-relaxed" data-testid="kong-social-guestlists"><p>Guestlists abiertas esta semana: {open}. Con post: {posted}.</p>{missing.length > 0 && <p className="text-sm text-[#a9a4b8] [overflow-wrap:anywhere]">Sin post: {missing.join("; ")}.</p>}{warning && <p className="text-[#ffb98a]">{warning}</p>}</div>;
}
/** What was tried in each network and what can be said of it today. */
export function Working({ rows, designs }: { rows: KongWorking[]; designs?: KongDesigns }) {
  const tried = rows.filter(row => row.formats.length), quiet = rows.filter(row => !row.formats.length);
  return <section aria-labelledby="kong-working" className="rounded-2xl border border-[#25212f] bg-[#100d16] p-4" data-testid="kong-social-working">
    <h2 id="kong-working" className="text-lg font-semibold">Qué está funcionando</h2>
    {!tried.length ? <p className="mt-2 text-[15px] leading-snug text-[#c4bfd2]">Todavía es pronto: no ha salido nada que se pueda comparar.</p> : <div className="mt-2 divide-y divide-[#25212f]">{tried.map(row => <div key={row.network} className="py-3 first:pt-0" data-testid={`working-${row.network}`}>
      <h3 className="text-[15px] font-semibold">{NETWORK_NAME[row.network]}</h3><p className="mt-0.5 text-[15px] leading-snug text-[#dcd8e6]">{row.text}</p>
      <ul className="mt-2 space-y-1 text-sm text-[#a9a4b8]">{row.formats.map(item => <li key={item.format}><span className={item.format === row.lead ? "font-medium text-[#c9b2ff]" : "text-white"}>{KONG_FORMAT_NAME[item.format]}</span>: {count(item.posts, "publicación", "publicaciones")}{item.measured ? `, ${item.measured} con vistas leídas; lo normal, ${readNumber(item.views)}` : ", sin vistas leídas todavía"}</li>)}</ul>
      {row.sound && <p className="mt-2 text-[15px] leading-snug text-[#dcd8e6]" data-testid="working-sound">{row.sound.text} <span className="text-sm text-[#a9a4b8]">Sin canción: {row.sound.arms.find(arm => arm.sound === "none")?.posts ?? 0}. Con canción: {row.sound.arms.find(arm => arm.sound === "song")?.posts ?? 0}.</span></p>}
    </div>)}</div>}
    {designs?.arms.some(arm => arm.posts > 0) && <div className="mt-3 border-t border-[#25212f] pt-3" data-testid="working-designs"><h3 className="text-[15px] font-semibold">Qué diseño de la agenda va ganando</h3><p className="mt-0.5 text-[15px] leading-snug text-[#dcd8e6]">{designs.text}</p><ul className="mt-2 space-y-1 text-sm text-[#a9a4b8]">{designs.arms.map(arm => <li key={arm.design}><span className={arm.design === designs.lead ? "font-medium text-[#c9b2ff]" : "text-white"}>{KONG_WEEK_DESIGN[arm.design].name}</span>: {count(arm.posts, "publicación", "publicaciones")}, {arm.measured} con vistas leídas</li>)}</ul></div>}
    {tried.length > 0 && quiet.length > 0 && <p className="text-sm text-[#a9a4b8]">En {networkList(quiet.map(row => row.network))} todavía no ha salido nada.</p>}
  </section>;
}
/** The week was planned before there were kinds: he can mix what still waits for him. Nothing changes without this tap. */
export function MixFormats({ proposal, busy, onMix }: { proposal: NonNullable<KongWeek["proposal"]>; busy: boolean; onMix: () => void }) {
  if (!proposal.length) return null; const kinds = [...new Set(proposal.map(row => row.format))].map(format => `${proposal.filter(row => row.format === format).length} a «${KONG_FORMAT_NAME[format]}»`);
  return <section aria-labelledby="kong-mix" className="rounded-2xl border border-[#4a4458] bg-[#100d16] p-4" data-testid="kong-social-mix">
    <h2 id="kong-mix" className="text-lg font-semibold">Probar varios tipos de video</h2>
    <p className="mt-2 text-[15px] leading-snug text-[#dcd8e6]">{count(proposal.length, "pieza", "piezas")} de TikTok e Instagram que {proposal.length === 1 ? "espera" : "esperan"} tu sí {proposal.length === 1 ? "podría" : "podrían"} cambiar: {kinds.join(", ")}. Lo aprobado no se toca. El texto, la hora y la canción quedan igual; los videos nuevos tardan un rato en hacerse y te los enseño para aprobar.</p>
    <Button variant="outline" className={`mt-3 h-auto whitespace-normal py-2 ${other}`} disabled={busy} onClick={onMix}>{busy ? "Un momento…" : proposal.length === 1 ? "Cambiarla" : `Cambiar las ${proposal.length}`}</Button>
  </section>;
}

const unknown = UNKNOWN.replace("no", "No") + ".";
const Row = ({ title, children }: { title: string; children: ReactNode }) => <div><dt className="text-sm text-[#a9a4b8]">{title}</dt><dd className="mt-0.5 text-[15px] leading-snug [overflow-wrap:anywhere]">{children}</dd></div>;
export function DailyReport({ now }: { now: number }) {
  const today = dayOf(now), [picked, setPicked] = useState<string | null>(null), day = picked ?? today;
  const query = useQuery({ queryKey: [KONG_SOCIAL_API, "report", day], queryFn: () => readReport(day), retry: false, staleTime: 60_000 });
  useEffect(() => { if (picked && picked >= today) setPicked(null); }, [picked, today]);
  const report = query.data, step = `h-11 w-11 rounded-full ${focus}`;
  return <section aria-labelledby="kong-report" className="rounded-2xl border border-[#25212f] bg-[#100d16] p-4" data-testid="kong-social-report">
    <div className="flex items-center justify-between gap-2"><h2 id="kong-report" className="text-lg font-semibold">Reporte del día</h2>
      <div className="-mr-2 flex"><Button variant="ghost" size="icon" className={step} aria-label="Reporte del día anterior" onClick={() => setPicked(addDays(day, -1))}><ChevronLeft className="!size-5" /></Button><Button variant="ghost" size="icon" className={step} aria-label="Reporte del día siguiente" disabled={day >= today} onClick={() => setPicked(addDays(day, 1))}><ChevronRight className="!size-5" /></Button></div></div>
    <p className="text-sm text-[#a9a4b8]" aria-live="polite">{day === today ? "Hoy, " : ""}{dayName(day)}{report?.generatedAt && ` · Escrito a las ${hourOf(report.generatedAt)}`}</p>
    {query.isPending ? <p role="status" className="mt-4 text-[15px]">Leyendo el reporte…</p>
      : query.isError ? <div role="alert" className="mt-4 space-y-3 text-[15px]"><p>No se pudo leer el reporte. {query.error instanceof KongSocialError ? query.error.message : ""}</p><Button variant="outline" className={other} onClick={() => void query.refetch()}>Volver a leer</Button></div>
        : !report!.generatedAt ? <p className="mt-4 text-[15px] text-[#c4bfd2]">{day === today ? "Todavía no está escrito." : "Ese día no hubo reporte."}</p>
          : <dl className="mt-4 space-y-4">
            <Row title="Publicado">{!report!.published ? unknown : !report!.published.length ? "Nada." : <ul className="space-y-2">{report!.published.map(row => <li key={row.id}>{hourOf(row.at)} · {row.title}, en {networkList(row.networks)}{row.alone && " (salió solo)"}{row.url && /^https:\/\//.test(row.url) && <> <a href={row.url} target="_blank" rel="noreferrer" className={`text-[#c9b2ff] underline underline-offset-4 ${focus}`}>Ver<span className="sr-only"> {row.title} en la red</span></a></>}</li>)}</ul>}</Row>
            <Row title="Qué funcionó">{!report!.results ? unknown : !report!.results.length ? "Todavía no hay resultados." : <ul className="space-y-1">{report!.results.map(row => <li key={row}>{row}</li>)}</ul>}</Row>
            <Row title="Esperan tu sí">{typeof report!.waiting !== "number" ? unknown : count(report!.waiting, "pieza", "piezas")}</Row>
            <Row title="Fallas">{!report!.failures ? unknown : !report!.failures.length ? "Ninguna." : <ul className="space-y-2">{report!.failures.map((row, index) => <li key={index}>{row.title}: {row.reason}{row.alone && " (iba solo)"}</li>)}</ul>}</Row>
            <Row title="Scouts">Personas a las que se escribió: {readNumber(report!.scouts?.written)}.<br />Personas que respondieron: {readNumber(report!.scouts?.replies)}.</Row>
          </dl>}
  </section>;
}
