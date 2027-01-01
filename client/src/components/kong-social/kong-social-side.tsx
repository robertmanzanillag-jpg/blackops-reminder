import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { KONG_SOCIAL_API, KongSocialError, readReport } from "./kong-social-api";
import { UNKNOWN, addDays, count, dayName, dayOf, hourOf, networkList, readNumber } from "./kong-social-model";
import { focus, other } from "./kong-social-piece";

export function Missing({ rows }: { rows: string[] }) {
  return <section aria-labelledby="kong-missing" id="falta" className="scroll-mt-4 rounded-2xl border border-[#25212f] bg-[#100d16] p-4" data-testid="kong-social-missing">
    <h2 id="kong-missing" className="text-lg font-semibold">Falta para publicar solo</h2>
    {rows.length ? <ul className="mt-2 list-disc space-y-2 pl-5 text-[15px] leading-snug text-[#dcd8e6]">{rows.map(row => <li key={row} className="[overflow-wrap:anywhere]">{row}</li>)}</ul> : <p className="mt-2 text-[15px] text-[#c4bfd2]">Nada.</p>}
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
            <Row title="Publicado">{!report!.published ? unknown : !report!.published.length ? "Nada." : <ul className="space-y-2">{report!.published.map(row => <li key={row.id}>{hourOf(row.at)} · {row.title}, en {networkList(row.networks)}{row.url && /^https:\/\//.test(row.url) && <> <a href={row.url} target="_blank" rel="noreferrer" className={`text-[#c9b2ff] underline underline-offset-4 ${focus}`}>Ver<span className="sr-only"> {row.title} en la red</span></a></>}</li>)}</ul>}</Row>
            <Row title="Qué funcionó">{!report!.results ? unknown : !report!.results.length ? "Todavía no hay resultados." : <ul className="space-y-1">{report!.results.map(row => <li key={row}>{row}</li>)}</ul>}</Row>
            <Row title="Esperan tu sí">{typeof report!.waiting !== "number" ? unknown : count(report!.waiting, "pieza", "piezas")}</Row>
            <Row title="Fallas">{!report!.failures ? unknown : !report!.failures.length ? "Ninguna." : <ul className="space-y-2">{report!.failures.map((row, index) => <li key={index}>{row.title}: {row.reason}</li>)}</ul>}</Row>
            <Row title="Scouts">Personas a las que se escribió: {readNumber(report!.scouts?.written)}.<br />Personas que respondieron: {readNumber(report!.scouts?.replies)}.</Row>
          </dl>}
  </section>;
}
