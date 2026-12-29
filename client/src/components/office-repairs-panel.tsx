import { useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { BLACKROOM_MODAL_OVERLAY_CLASS } from "@shared/blackroom-office";
import type { RepairOrder as StoredOrder, RepairStage } from "../../../server/repair-inbox";

type RepairOrder = StoredOrder & { linked: boolean };
const KEY = ["/api/office-repairs"];
const STAGES: Record<RepairStage, string> = { diagnosing: "Buscando la causa", repairing: "Reparando en una copia", testing: "Probando", reviewing: "En revisión", awaiting_approval: "Lista para tu aprobación", applied: "Aplicada en la copia privada", failed: "No se pudo reparar", reverted: "Revertida" };
const RECEPTION = { queued: "En espera de la Mac", awaiting_ack: "Confirmando que llegó", recorded: "Recibida por la Mac" } as const;
const when = (iso: string) => new Date(iso).toLocaleString("es", { dateStyle: "short", timeStyle: "short" });
const FINAL: RepairStage[] = ["applied", "failed", "reverted"];
function title(order: RepairOrder) {
  const latest = order.events.at(-1);
  if (order.closedAt) return "Cerrada por ti";
  if (latest?.stage === "awaiting_approval" && order.decision) return order.decision.value === "approved" ? "Aprobada" : "Rechazada";
  return latest ? STAGES[latest.stage] : RECEPTION[order.state];
}
type View = { configured: boolean; lastSeenAt: string | null; orders: RepairOrder[] };

export function OfficeRepairsPanel() {
  const [open, setOpen] = useState(false), [problem, setProblem] = useState(""), [expected, setExpected] = useState("");
  // The same id is reused until the server confirms, so a retry never creates a second order.
  const pending = useRef<{ text: string; id: string } | undefined>(undefined);
  const view = useQuery<View>({ queryKey: KEY, enabled: open, refetchInterval: 5_000, retry: false });
  const refresh = () => queryClient.invalidateQueries({ queryKey: KEY });
  const create = useMutation({
    mutationFn: async () => {
      const text = JSON.stringify([problem.trim(), expected.trim()]);
      if (pending.current?.text !== text) pending.current = { text, id: crypto.randomUUID() };
      await apiRequest("POST", "/api/office-repairs", { requestId: pending.current.id, problem: problem.trim(), expected: expected.trim() });
    },
    onSuccess: () => { pending.current = undefined; setProblem(""); setExpected(""); void refresh(); },
  });
  const decide = useMutation({
    mutationFn: async (input: { ticket: string; candidate: string; value: "approved" | "rejected" }) => { await apiRequest("POST", `/api/office-repairs/${input.ticket}/decision`, { candidate: input.candidate, value: input.value }); },
    onSettled: () => void refresh(),
  });
  const close = useMutation({ mutationFn: async (ticket: string) => { await apiRequest("POST", `/api/office-repairs/${ticket}/close`, {}); }, onSettled: () => void refresh() });
  const data = view.data, online = !!data?.lastSeenAt && Date.now() - Date.parse(data.lastSeenAt) < 90_000;
  return (
    <>
      <button type="button" className="rounded-xl border border-emerald-300/35 bg-emerald-400/10 px-3 py-2 text-xs font-semibold text-emerald-100" onClick={() => setOpen(true)} data-testid="office-repairs-open">Reparaciones</button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent overlayClassName={BLACKROOM_MODAL_OVERLAY_CLASS} className="z-[10001] max-h-[90dvh] w-[min(96vw,40rem)] overflow-y-auto bg-slate-950 text-slate-100">
          <DialogHeader>
            <DialogTitle>Reparaciones del CEO</DialogTitle>
            <DialogDescription className="text-slate-300">Escribe el fallo. Tu Mac lo repara en una copia. Tu aprobación lo aplica en una segunda copia privada, no en la app publicada.</DialogDescription>
          </DialogHeader>
          <p className="text-sm" role="status" data-testid="office-repairs-link">{view.isError ? "No pude leer el estado." : !data ? "Cargando…" : !data.configured ? "Falta vincular tu Mac." : online ? "Mac conectada" : data.lastSeenAt ? `Mac sin conexión desde ${when(data.lastSeenAt)}` : "La Mac todavía no se ha conectado"}</p>
          <form className="space-y-2" onSubmit={e => { e.preventDefault(); create.mutate(); }}>
            <label className="block text-sm">Qué falla<textarea className="mt-1 w-full rounded border border-white/20 bg-slate-900 p-2" rows={3} minLength={10} maxLength={1500} required value={problem} onChange={e => setProblem(e.target.value)} data-testid="office-repairs-problem" /></label>
            <label className="block text-sm">Cómo debería funcionar<textarea className="mt-1 w-full rounded border border-white/20 bg-slate-900 p-2" rows={2} minLength={5} maxLength={600} required value={expected} onChange={e => setExpected(e.target.value)} data-testid="office-repairs-expected" /></label>
            <Button type="submit" disabled={create.isPending || !data?.configured || problem.trim().length < 10 || expected.trim().length < 5} data-testid="office-repairs-send">{create.isPending ? "Enviando…" : "Enviar reparación"}</Button>
            {create.isError && <p role="alert" className="text-sm text-red-300">{String(create.error?.message).includes("REPAIR_INBOX_FULL") ? "Hay demasiadas órdenes abiertas. Cierra alguna primero." : "No se confirmó el envío. Puedes reintentar: no se duplicará."}</p>}
          </form>
          {decide.isError && <p role="alert" className="text-sm text-red-300">No se registró tu decisión. Revisa el estado más reciente.</p>}
          <ul className="min-w-0 space-y-3">
            {data?.orders.map(order => {
              const latest = order.events.at(-1);
              return <li key={order.ticket} className="min-w-0 rounded border border-white/15 p-3 text-sm [overflow-wrap:anywhere]" data-testid={`office-repair-${order.ticket}`}>
                <p className="font-semibold">{title(order)}</p>
                <p className="whitespace-pre-wrap">{order.problem}</p>
                <p className="text-xs text-slate-400">{order.ticket} · {when(order.created)}</p>
                {order.events.length > 0 && <ol className="mt-2 space-y-1 text-slate-300">{order.events.map(item => <li key={item.seq}>{when(item.at)} · {STAGES[item.stage]}: {item.summary}{item.tests && ` (${item.tests.passed} pruebas bien, ${item.tests.failed} mal)`}</li>)}</ol>}
                {latest?.candidate && <p className="mt-2 text-xs text-slate-400">Cambio {latest.candidate.slice(0, 12)}{latest.evidence.length > 0 && ` · Evidencias: ${latest.evidence.map(item => item.label).join(", ")}`}</p>}
                {!order.linked && !order.closedAt && <p className="mt-2 text-amber-200">Se envió a otra vinculación de la Mac. Ciérrala y créala de nuevo.</p>}
                {!order.closedAt && latest?.stage === "awaiting_approval" && latest.candidate && (order.decision
                  ? <div className="mt-2 space-y-2"><p>{order.decision.value === "approved" ? `Aprobada el ${when(order.decision.at)}. Esperando a que la Mac la aplique en la copia privada.` : "Rechazada."}</p>
                    {order.decision.value === "approved" && <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => decide.mutate({ ticket: order.ticket, candidate: latest.candidate!, value: "approved" })} data-testid="office-repair-renew">Renovar aprobación</Button>}</div>
                  : <div className="mt-2 flex gap-2">
                    <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ ticket: order.ticket, candidate: latest.candidate!, value: "approved" })} data-testid="office-repair-approve">Aprobar en copia privada</Button>
                    <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => decide.mutate({ ticket: order.ticket, candidate: latest.candidate!, value: "rejected" })} data-testid="office-repair-reject">Rechazar</Button>
                  </div>)}
                {!order.closedAt && !(latest && FINAL.includes(latest.stage)) && <Button size="sm" variant="ghost" className="mt-2" disabled={close.isPending} onClick={() => { if (window.confirm("¿Cerrar esta orden? La Oficina dejará de seguirla.")) close.mutate(order.ticket); }} data-testid="office-repair-close">Cerrar orden</Button>}
              </li>;
            })}
          </ul>
        </DialogContent>
      </Dialog>
    </>
  );
}
