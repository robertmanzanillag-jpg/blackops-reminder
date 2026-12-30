import type { KongWatchView } from "@shared/kong-watch-view";

const when = (iso: string | null) => iso ? new Date(iso).toLocaleString("es", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "sin registro";
const value = (number: number | null | undefined) => number ?? "no medido";
const SEVERITY = { critica: "Crítico", alta: "Alto", media: "Medio" } as const;

/** Second watch of KONG, inside "Equipo técnico de KONG". Display only. */
export function KongWatchSection({ view }: { view: KongWatchView }) {
  const closed = view.doors.filter(door => door.verdict === "cerrada").length, { health, release } = view;
  return <div className="space-y-3" data-testid="kong-watch-v2">
    <div>
      <h4 className="font-medium">Avisos por dentro</h4>
      {view.alerts.length === 0 ? <p>Ninguno en lo que se pudo medir.</p> : <ul className="space-y-2">{view.alerts.map(row => <li key={row.id} className="rounded-lg border p-3" data-severity={row.severity}>
        <strong>{SEVERITY[row.severity]}.</strong> {row.text}<p className="text-xs text-muted-foreground">Desde la revisión de {when(row.since)}{row.confirmed ? "" : ` · visto por última vez ${when(row.seenAt)}; ${row.note}`}</p>
      </li>)}</ul>}
    </div>

    <div>
      <h4 className="font-medium">Errores internos de KONG, última hora</h4>
      {!health ? <p>No medido: KONG no está enviando su resumen de salud.</p> : <>
        {!health.judged && <p>KONG arrancó hace poco: esta hora incluye el arranque y no se juzga.</p>}
        {!health.measured && <p>El conteo de peticiones no es fiable en este momento.</p>}
        <p>{value(health.errors)} errores en {value(health.requests)} peticiones{health.rate ? ` (${health.rate})` : ""} · arranques: {value(health.restarts)} · esperas de base de datos: {value(health.dbWaiting)}</p>
        {health.routes.length > 0 && <ul className="list-disc pl-5 text-xs">{health.routes.map((row, index) => <li key={index} className="break-all">{row.route}: {row.errors5xx} errores de {row.requests}</li>)}</ul>}</>}
    </div>

    <details><summary className="cursor-pointer font-medium">Números de la semana{view.numbersDay ? ` (hasta el ${view.numbersDay})` : ""}</summary>
      {!view.numbers ? <p className="mt-1">No medido.</p> : <table className="mt-2 w-full text-left text-xs"><thead><tr><th>Número</th><th>Ayer</th><th>7 días</th><th>7 anteriores</th></tr></thead>
        <tbody>{view.numbers.map(row => <tr key={row.name} className="border-t"><td className="py-1 pr-2">{row.label}</td><td>{value(row.yesterday)}</td><td>{value(row.last7Days)}</td><td>{value(row.previous7Days)}</td></tr>)}</tbody></table>}
    </details>

    <details open={closed < view.doors.length || !view.privateDoors}><summary className="cursor-pointer font-medium">Seguridad: {closed} de {view.doors.length} puertas cerradas</summary>
      <p className="mt-1 text-xs text-muted-foreground">Se prueba cada día, y después de publicar, como un visitante sin cuenta.</p>
      {!view.privateDoors && <p className="mt-1 text-xs">Direcciones privadas: no medido. Falta la lista en la configuración privada.</p>}
      <ul className="mt-2 space-y-1 text-xs">{view.doors.map(door => <li key={door.id} data-verdict={door.verdict}><strong>{door.verdict}</strong> · {door.label}{door.at ? ` · ${when(door.at)}` : ""}</li>)}</ul>
    </details>

    <details open={!!view.screens?.rows.some(row => row.state === "failed")}><summary className="cursor-pointer font-medium">Pantallas en el teléfono</summary>
      {!view.screens ? <p className="mt-1">No medido.</p> : <><p className="mt-1 text-xs text-muted-foreground">Vistas el {when(view.screens.at)}.</p>
        <ul className="mt-1 space-y-1 text-xs">{view.screens.rows.map(row => <li key={row.id} data-state={row.state}><strong>{row.state === "ok" ? "bien" : row.state === "warning" ? "con un defecto" : row.state === "failed" ? "falla" : "no medida"}</strong> · {row.label}{row.detail ? `: ${row.detail}` : ""}</li>)}</ul></>}
    </details>

    <div>
      <h4 className="font-medium">Qué quedó fuera de la última publicación</h4>
      {!release?.measured ? <p>No medido{release?.reason ? `: ${release.reason}` : ""}.</p> : release.missing.length + release.more + release.direct === 0 ? <p>{release.reason ? `No lo pude comprobar del todo: ${release.reason}.` : `Nada: la versión ${release.version} lleva todo lo fusionado.`}</p> : <>
        <p className="text-xs text-muted-foreground">Versión {release.version}, en marcha desde {when(release.publishedAt)}.</p>
        <ul className="list-disc pl-5 text-xs">{release.missing.map(row => <li key={row.pr}>#{row.pr}: {row.security === null ? "no pude leer de qué es" : row.security ? <strong>seguridad</strong> : "cambio normal"}, {row.proof !== "falta" ? "no pude comprobar si falta" : row.before ? "ya estaba fusionado y no se publicó" : "espera a la próxima publicación"}</li>)}</ul>
        {release.more > 0 && <p className="text-xs">Y {release.more} más.</p>}
        {release.direct > 0 && <p className="text-xs">{release.direct} sin número de cambio.</p>}</>}
    </div>
  </div>;
}
