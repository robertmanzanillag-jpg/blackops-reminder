import { useQuery } from "@tanstack/react-query";
import { KONG_LEGAL_CHECKS, type KongTechView } from "@shared/kong-tech-team";
import type { KongWatchView } from "@shared/kong-watch-view";
import { KongWatchSection } from "@/components/kong-watch-section";
import { KongSignalsSection } from "@/components/kong-signals-section";
import type { KongSignalsView } from "@shared/kong-watch-signals";

// Read-only. Data: GET /api/kong-tech-team, written by the watcher round of the cloud office. No AI, no actions:
// Robert decides when KONG is published.
const endpoint = "/api/kong-tech-team";
const UNREADABLE = "KONG_TECH_UNAVAILABLE";
const when = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleString("es", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "sin registro";
const seconds = (ms: number) => `${(ms / 1000).toFixed(1).replace(".", ",")} s`;
const megabytes = (bytes: number) => bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1).replace(".", ",")} MB` : `${Math.round(bytes / 1024)} KB`;
const SEVERITY = { critica: "Crítico", alta: "Alto", media: "Medio" } as const;
const badge = (tone: "ok" | "bad" | "idle") => `shrink-0 rounded-full border px-2 py-0.5 text-xs ${tone === "ok" ? "border-emerald-400/30 bg-emerald-400/15 text-emerald-300" : tone === "bad" ? "border-rose-400/30 bg-rose-500/15 text-rose-300" : "border-slate-400/20 bg-slate-400/10 text-slate-300"}`;

export function KongTechTeamSection() {
  const query = useQuery<{ enabled: boolean; view: KongTechView | null; watch?: KongWatchView | "unreadable" | null; signals?: KongSignalsView | "unreadable" }>({
    // Polls only once the server says the team is on.
    queryKey: [endpoint], refetchInterval: current => current.state.data?.enabled || current.state.error?.message === UNREADABLE ? 60_000 : false, retry: false,
    queryFn: async () => {
      const response = await fetch(endpoint, { credentials: "same-origin" });
      if (!response.ok) await response.text().catch(() => ""); // unread bodies keep the connection busy
      if (!response.ok) throw new Error(response.status === 503 ? UNREADABLE : "UNAVAILABLE");
      return response.json();
    },
  });
  // Without a positive "on" from the server, an error says nothing about KONG.
  if (query.isError && !query.data?.enabled && query.error.message !== UNREADABLE) return null;
  if (query.isError) return <p role="alert" className="text-sm">No se pudo leer el equipo técnico de KONG. No sé cómo está KONG ahora.</p>;
  const view = query.data?.view, watch = query.data?.watch;
  if (!view) return null;
  return <section aria-labelledby="kong-tech-team" className="space-y-3 rounded-lg border p-4 text-sm" data-testid="kong-tech-team">
    <div>
      <h3 id="kong-tech-team" className="font-semibold">Equipo técnico de KONG</h3>
      <p className="text-xs text-muted-foreground">Última revisión: {when(view.checkedAt)}{view.version ? ` · versión publicada ${view.version}` : ""}. Tú decides cuándo se publica KONG.</p>
      {view.stale && <p role="alert" className="mt-1">El vigilante no revisa KONG desde hace más de 2 horas. Lo de abajo puede estar viejo.</p>}
    </div>

    <ul className="grid gap-2 sm:grid-cols-2">{view.teams.map(team => <li key={team.id} className="rounded-lg border p-3" data-testid={`kong-team-${team.id}`} data-state={team.state}>
      <div className="flex items-start justify-between gap-2"><p className="font-medium">{team.name}</p><span className={badge(team.state === "trabajando" ? "ok" : "idle")}>{team.state}</span></div>
      <p className="text-xs text-muted-foreground">Último resultado: {when(team.resultAt)}</p>
      {team.notes.map(note => <p key={note} className="mt-1 text-xs">{note}</p>)}
    </li>)}</ul>

    <div>
      <h4 className="font-medium">Qué falla o va lento</h4>
      {view.open.length === 0 ? <p>{view.stale ? "Sin datos recientes." : "Nada abierto en lo que se revisa."}</p> : <ul className="space-y-2">{view.open.map(row => <li key={row.cause} className="rounded-lg border p-3">
        <span className={badge("bad")}>{SEVERITY[row.severity]}</span> <span>{row.text}</span>
        <p className="text-xs text-muted-foreground">{row.seen}{row.confirmed ? "" : " En la última revisión no se volvió a ver; falta confirmarlo."} Reparación: {row.repair}{row.prNumber ? ` (#${row.prNumber})` : ""}</p>
      </li>)}</ul>}
    </div>

    {watch === "unreadable" ? <p role="alert">No se pudo leer la segunda vigilancia (errores internos, números, seguridad y publicación).</p> : watch && <KongWatchSection view={watch} />}
    {query.data?.signals && <KongSignalsSection view={query.data.signals} />}

    <details><summary className="cursor-pointer font-medium">Velocidad de cada parte</summary>
      <table className="mt-2 w-full text-left text-xs"><thead><tr><th>Parte</th><th>Última</th><th>Lo peor de hoy</th><th>Tendencia</th></tr></thead>
        <tbody>{view.targets.map(row => <tr key={row.id} className="border-t"><td className="py-1 pr-2">{row.label}</td>
          <td>{row.ok === null ? "no medido" : row.ok ? `${seconds(row.ms!)}${row.bytes ? ` · ${megabytes(row.bytes)}` : ""}` : row.detail}</td>
          <td>{row.p95 === null ? "no medido" : seconds(row.p95)}</td><td>{row.trend ?? "faltan datos"}</td></tr>)}</tbody></table>
    </details>

    <div>
      <h4 className="font-medium">Listo para publicar</h4>
      {!view.ready?.measured ? <p>No medido{view.ready?.reason ? `: ${view.ready.reason}` : ""}.</p> : view.ready.count === 0 ? <p>No hay cambios pendientes de publicar.</p> : <>
        <p>{view.ready.count} {view.ready.count === 1 ? "cambio fusionado" : "cambios fusionados"} sin publicar.</p>
        <ul className="list-disc pl-5 text-xs">{view.ready.changes.map((row, index) => <li key={`${row.pr}-${index}`}>{row.title}{row.pr ? ` (#${row.pr})` : ""}</li>)}</ul></>}
      {!!view.ready?.awaitingApproval && <p>{view.ready.awaitingApproval} esperan tu aprobación.</p>}
    </div>

    <div>
      <h4 className="font-medium">Reparación automática</h4>
      {!view.flow ? <p>No medido.</p> : view.flow.canRepair ? <p>Disponible.</p> : <><p>Frenada:</p><ul className="list-disc pl-5 text-xs">{view.flow.blockers.map(item => <li key={item.code}>{item.text}</li>)}</ul></>}
    </div>

    <div>
      <h4 className="font-medium">Errores que registra KONG</h4>
      {!view.bugs ? <p>No medido.</p> : <><p>{view.bugs.open} abiertos.</p><ul className="list-disc pl-5 text-xs">{view.bugs.top.map((text, index) => <li key={index}>{text}</li>)}</ul></>}
    </div>

    {view.recovered.length > 0 && <details><summary className="cursor-pointer font-medium">Qué se recuperó y qué aprendimos</summary>
      <ul className="mt-2 space-y-2 text-xs">{view.recovered.map(row => <li key={`${row.id}-${row.closedAt}`}>
        <p className="font-medium">{row.label} ({row.kind}) · {when(row.closedAt)}{row.times > 1 ? ` · ya pasó ${row.times} veces` : ""}</p>
        <p>Causa: {row.cause}. Arreglo: {row.fix}. Prueba: {row.test}.</p>
      </li>)}</ul>
    </details>}

    <details><summary className="cursor-pointer font-medium">Comprobaciones legales de KONG</summary>
      <p className="mt-1 text-xs text-muted-foreground">Son revisiones automáticas. No dicen si KONG está en regla: eso lo decide un abogado.</p>
      <ul className="mt-2 space-y-1 text-xs">{view.legal.map(row => <li key={row.type} data-status={row.status}><strong>{KONG_LEGAL_CHECKS[row.type] ?? row.type}: {row.status}.</strong> {row.detail}</li>)}</ul>
    </details>

    {view.academy && <p className="text-xs">Academia: {view.academy.withExam} graduados con examen aprobado{view.academy.withoutExam.length ? ` · ${view.academy.withoutExam.length} sin examen (${view.academy.withoutExam.join(", ")})` : ""}.</p>}

    <details><summary className="cursor-pointer font-medium">Lo que no se mide</summary>
      <ul className="mt-2 list-disc pl-5 text-xs">{view.notMeasured.map(text => <li key={text}>{text}</li>)}</ul>
    </details>

    {view.report && <details><summary className="cursor-pointer font-medium">Informe del día</summary><pre className="mt-2 whitespace-pre-wrap font-sans text-xs">{view.report.text}</pre></details>}
  </section>;
}
