import type { KongSignalsView } from "@shared/kong-watch-signals";

/** What KONG says about money, readers, deliveries and the app. Display only. */
export function KongSignalsSection({ view }: { view: KongSignalsView | "unreadable" }) {
  if (view === "unreadable") return <p role="alert">No se pudieron leer las señales de KONG (dinero, lectores, envíos y app).</p>;
  return <div data-testid="kong-signals">
    <h4 className="font-medium">Dinero, lectores, envíos y app</h4>
    <p className="text-xs text-muted-foreground">{view.checkedAt ? `KONG lo midió el ${new Date(view.checkedAt).toLocaleString("es", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}.` : "KONG todavía no envía estos datos."} La fábrica solo avisa: nunca manda arreglos de pagos.</p>
    <ul className="mt-1 space-y-1 text-xs">{view.rows.map(row => <li key={row.id}><strong>{row.label}:</strong> {row.text}</li>)}</ul>
  </div>;
}
