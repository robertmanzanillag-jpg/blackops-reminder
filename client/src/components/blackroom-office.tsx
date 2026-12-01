import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useAgentLiveStatuses } from "@/components/agents-building/agents-building";
import { BLACKROOM_BRIDGE_STATUS, ScheduleEditor, type BlackRoomBridgeStatus } from "@/components/blackroom-bridge-desks";
import { BLACKROOM_OFFICE_DESKS, blackRoomNetworkCoverage, nextBlackRoomCloudClipsRun } from "@shared/blackroom-office";

const station = "rounded-lg border border-white/20 px-3 py-2 text-sm text-slate-100 hover:bg-white/10 focus-visible:outline focus-visible:outline-fuchsia-200";
const btn = "rounded-lg border border-white/25 px-3 py-1.5 text-xs font-semibold disabled:opacity-40";
const when = (v?: string | number | Date | null) => {
  const t = v instanceof Date ? v.getTime() : typeof v === "number" ? v : v ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? new Date(t).toLocaleString("es", { timeZone: "America/New_York", dateStyle: "short", timeStyle: "short" }) : "Sin registro";
};
const probeIds = BLACKROOM_OFFICE_DESKS.filter(d => d.kind !== "bridge").map(d => d.id);

/** Oficina Black Room: every Black Room desk with live status, plus the Clips control panel (same pattern as Oficina KONG). */
export function BlackRoomOffice({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState("");
  useEffect(() => {
    const panel = dialog.current;
    panel?.showModal();
    return () => panel?.close();
  }, []);
  const qc = useQueryClient();
  const live = useAgentLiveStatuses(probeIds, { data: null, isError: false });
  const bridgeQ = useQuery<BlackRoomBridgeStatus>({
    queryKey: [BLACKROOM_BRIDGE_STATUS],
    queryFn: async () => (await apiRequest("GET", BLACKROOM_BRIDGE_STATUS)).json(),
    refetchInterval: 20_000, retry: false,
  });
  const networksQ = useQuery<{ accounts?: Array<{ network: string; brand?: string; connected?: boolean }> }>({ queryKey: ["/api/social-hub/networks"], retry: false });
  const refresh = (next: BlackRoomBridgeStatus) => qc.setQueryData([BLACKROOM_BRIDGE_STATUS], next);
  const control = useMutation({
    mutationFn: async (body: { agent: "bridge" | "clips"; action: "start" | "pause" }) => (await apiRequest("POST", "/api/blackroom-bridge/control", body)).json(),
    onSuccess: refresh,
  });
  const bridge = bridgeQ.data?.bridge;
  const clips = bridgeQ.data?.clips;
  const coverage = blackRoomNetworkCoverage(networksQ.data?.accounts);
  const statusOf = (id: string): string => {
    if (id === "blackroom-clips") return !clips ? (bridgeQ.isError ? "Sin datos" : "Consultando…") : clips.paused ? "En pausa" : "Activo";
    if (id === "blackroom-mac-bridge") return !bridge ? (bridgeQ.isError ? "Sin datos" : "Consultando…") : bridge.paused ? "En pausa" : bridge.online ? "Mac online" : "Mac offline";
    return live[id]?.label ?? "Sin evidencia reciente";
  };
  const desk = BLACKROOM_OFFICE_DESKS.find(d => d.id === selected);
  const lastClip = clips?.lastSet ? `${clips.lastSet.dj} (${when(clips.lastSet.processedAt)})` : "Ninguno";
  return (
    <dialog ref={dialog} aria-labelledby="blackroom-office-title" data-testid="blackroom-office" onClose={onClose} onCancel={event => { event.preventDefault(); onClose(); }}
      className="m-auto max-h-[90dvh] w-[min(96vw,75rem)] overflow-auto rounded-2xl border border-fuchsia-300/30 bg-slate-950 p-4 text-slate-100 backdrop:bg-black/75 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="blackroom-office-title" className="text-xl font-bold text-fuchsia-200">Oficina Black Room</h2>
        <button type="button" className={station} onClick={onClose}>Volver a la oficina principal</button>
      </header>
      <p className="mt-2 text-sm text-slate-300">{BLACKROOM_OFFICE_DESKS.length} puestos de Black Room</p>
      <section aria-label="Puestos Black Room" className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {BLACKROOM_OFFICE_DESKS.map(agent => (
          <button key={agent.id} type="button" className={`${station} text-left`} aria-pressed={agent.id === selected} data-testid={`blackroom-office-desk-${agent.id}`} onClick={() => setSelected(agent.id)}>
            <span className="block font-semibold">{agent.name}</span>
            <span className="block text-xs text-slate-300">{agent.role}</span>
            <span className="block text-xs text-fuchsia-200">{statusOf(agent.id)}</span>
          </button>
        ))}
      </section>
      {desk && <section aria-live="polite" className="mt-4 rounded-xl border border-fuchsia-300/30 bg-slate-900 p-4">
        <h3 className="font-semibold">{desk.name}</h3>
        <p className="text-sm">{desk.description}</p>
        <p className="mt-2 text-sm">{statusOf(desk.id)}</p>
        {live[desk.id]?.detail && <p className="text-sm">{live[desk.id]?.detail}</p>}
        {live[desk.id]?.activity?.map(line => <p key={line} className="text-sm">{line}</p>)}
        {desk.href && <Link href={desk.href} className="text-sm text-cyan-200 underline">Abrir</Link>}
      </section>}

      <section aria-label="Clips" data-testid="blackroom-office-clips" className="mt-6 space-y-4 rounded-2xl border border-fuchsia-300/25 p-3 sm:p-5">
        <h3 className="text-lg font-semibold text-fuchsia-100">Clips</h3>
        {bridgeQ.isError && <p role="status" className="text-sm text-amber-200">No pude leer el estado de los clips y del puente.</p>}
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2 rounded-xl bg-slate-900 p-3 text-sm">
            <p className="font-semibold">Clips Black Room · {statusOf("blackroom-clips")}</p>
            <p>Sets procesados: {clips?.setsCount ?? "—"} · Último: {lastClip}</p>
            <div className="flex gap-2">
              <button type="button" className={btn} data-testid="clips-start" disabled={!clips || control.isPending || !clips.paused} onClick={() => control.mutate({ agent: "clips", action: "start" })}>Iniciar / Reanudar</button>
              <button type="button" className={btn} data-testid="clips-pause" disabled={!clips || control.isPending || clips.paused} onClick={() => control.mutate({ agent: "clips", action: "pause" })}>Pausar</button>
            </div>
            {/* No safe server path dispatches the cloud workflow, so show the next scheduled run instead of a "Run now" button. */}
            <p data-testid="clips-next-run">Próxima corrida en la nube: {when(nextBlackRoomCloudClipsRun(Date.now()))} (diaria, si está habilitada{clips?.paused ? "; en pausa" : ""})</p>
          </div>
          <div className="space-y-2 rounded-xl bg-slate-900 p-3 text-sm">
            <p className="font-semibold">Puente Mac · {statusOf("blackroom-mac-bridge")}</p>
            <p>Último set: {bridge?.lastSet ? `${bridge.lastSet.title} (${when(bridge.lastSet.at)})` : "Ninguno"}</p>
            <p>Cola: {bridge ? bridge.queue.length : "—"}{bridge?.queue.length ? ` · ${bridge.queue.slice(0, 3).map(q => q.title).join(" · ")}` : ""}</p>
            <div className="flex gap-2">
              <button type="button" className={btn} data-testid="bridge-start" disabled={!bridge || control.isPending || !bridge.paused} onClick={() => control.mutate({ agent: "bridge", action: "start" })}>Iniciar / Reanudar</button>
              <button type="button" className={btn} data-testid="bridge-pause" disabled={!bridge || control.isPending || bridge.paused} onClick={() => control.mutate({ agent: "bridge", action: "pause" })}>Pausar</button>
            </div>
          </div>
        </div>
        <div className="rounded-xl bg-slate-900 p-3 text-sm" data-testid="clips-networks">
          <p>Redes conectadas: {networksQ.isError ? "sin datos" : coverage.connected.join(", ") || "ninguna"}</p>
          <p>Sin conectar: {networksQ.isError ? "sin datos" : coverage.missing.join(", ") || "ninguna"}</p>
          <Link href="/social-hub" className="text-cyan-200 underline">Conectar redes en Social Hub</Link>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-xl bg-slate-900 p-3 text-sm">
            <p className="font-semibold">Próximos clips</p>
            {clips?.upcoming.length ? <ul className="text-xs">{clips.upcoming.map((u, i) => <li key={i}>{when(u.publishAt)} · {u.dj} · {u.networks.join(", ")}</li>)}</ul> : <p className="text-xs text-slate-400">Nada programado.</p>}
            <p className="mt-2 font-semibold">Recientes</p>
            <p className="text-xs">{lastClip}</p>
          </div>
          {clips && <ScheduleEditor key={JSON.stringify(clips.schedule)} schedule={clips.schedule} onSaved={refresh} />}
        </div>
      </section>
    </dialog>
  );
}
