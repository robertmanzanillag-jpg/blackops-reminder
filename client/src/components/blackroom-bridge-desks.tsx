import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clapperboard, Laptop, Pause, Play, CalendarClock, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { apiRequest } from "@/lib/queryClient";
import { BLACKROOM_MODAL_CONTENT_CLASS, BLACKROOM_MODAL_OVERLAY_CLASS, blackRoomAgentControl, type BlackRoomAgentControlView } from "@shared/blackroom-office";

export const BLACKROOM_BRIDGE_STATUS = "/api/blackroom-bridge/status";
const DAY_LABELS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
const when = (v?: string | null) => (v && Number.isFinite(Date.parse(v)) ? new Intl.DateTimeFormat("es", { dateStyle: "short", timeStyle: "short" }).format(Date.parse(v)) : "Sin registro");
const gb = (n: number) => `${(n / 2 ** 30).toFixed(2)} GB`;
const PHASE: Record<string, string> = {
  idle: "Esperando sets nuevos", checking: "Revisando el canal", downloading: "Descargando", uploading: "Subiendo a Drive",
  paused: "En pausa", blocked: "YouTube pidió verificación", error: "Error (reintenta solo)", offline: "Mac apagado",
};

export interface BlackRoomBridgeStatus {
  bridge: { paused: boolean; online: boolean; device: any; devices: any[]; lastSet: any; queue: Array<{ videoId: string; title: string }>; processedCount: number };
  clips: { paused: boolean; schedule: { days: number[]; times: string[]; perDay: number; timezone: string }; lastSet: any; lastYoutube: any; upcoming: any[]; setsCount: number };
}

function Dot({ tone }: { tone: "on" | "off" | "warn" }) {
  return <span className={`inline-block h-2 w-2 rounded-full ${tone === "on" ? "bg-emerald-400" : tone === "warn" ? "bg-amber-300" : "bg-slate-500"}`} />;
}

export function BlackRoomBridgeDesks() {
  const qc = useQueryClient();
  const { data, isError } = useQuery<BlackRoomBridgeStatus>({
    queryKey: [BLACKROOM_BRIDGE_STATUS],
    queryFn: async () => (await apiRequest("GET", BLACKROOM_BRIDGE_STATUS)).json(),
    refetchInterval: 20_000,
  });
  const refresh = (next: BlackRoomBridgeStatus) => qc.setQueryData([BLACKROOM_BRIDGE_STATUS], next);
  const control = useMutation({
    mutationFn: async (body: { agent: "bridge" | "clips"; action: "start" | "pause" }) => (await apiRequest("POST", "/api/blackroom-bridge/control", body)).json(),
    onSuccess: refresh,
  });
  const bridge = data?.bridge;
  const clips = data?.clips;
  const clipsView = clips ? blackRoomAgentControl({ loaded: true, paused: clips.paused, pending: control.isPending }) : null;
  const bridgeView = bridge ? blackRoomAgentControl({ loaded: true, paused: bridge.paused, pending: control.isPending, online: bridge.online, phase: bridge.device?.heartbeat?.phase, queueLength: bridge.queue.length, lastError: bridge.device?.heartbeat?.lastError }) : null;
  const macTone = !bridge ? "off" : bridge.paused ? "warn" : bridge.online ? "on" : "off";
  const clipsTone = !clips ? "off" : clips.paused ? "warn" : "on";
  return (
    <div className="flex flex-wrap gap-2" data-testid="blackroom-bridge-desks">
      <Dialog>
        <DialogTrigger asChild>
          <button type="button" data-testid="desk-blackroom-clips" className="flex items-center gap-2 rounded-xl border border-fuchsia-300/35 bg-fuchsia-400/10 px-3 py-2 text-xs font-semibold text-fuchsia-100">
            <Clapperboard className="h-4 w-4" /> Clips Black Room <Dot tone={clipsTone} />
          </button>
        </DialogTrigger>
        <DialogContent className={BLACKROOM_MODAL_CONTENT_CLASS} overlayClassName={BLACKROOM_MODAL_OVERLAY_CLASS}>
          <DialogHeader>
            <DialogTitle>Clips Black Room</DialogTitle>
            <DialogDescription className="text-slate-300">Corta los sets en la nube y los programa en Facebook, TikTok y las demás redes conectadas.</DialogDescription>
          </DialogHeader>
          {isError && <p className="text-sm text-red-400">No pude leer el estado.</p>}
          {clips && <div className="space-y-3 text-sm">
            <p>Sets procesados: {clips.setsCount}</p>
            <p>Último set: {clips.lastSet ? `${clips.lastSet.dj} (${when(clips.lastSet.processedAt)})` : "Ninguno"}</p>
            {clips.lastYoutube && <p className="text-xs text-muted-foreground">YouTube: {clips.lastYoutube.reason} ({when(clips.lastYoutube.at)})</p>}
            <div>
              <p className="font-semibold">Próximas publicaciones</p>
              {clips.upcoming.length ? <ul className="text-xs">{clips.upcoming.map((u, i) => <li key={i}>{when(u.publishAt)} · {u.dj} · {u.networks.join(", ")}</li>)}</ul> : <p className="text-xs text-muted-foreground">Nada programado.</p>}
            </div>
            <ControlRow view={clipsView!} testId="clips" onAct={(action) => control.mutate({ agent: "clips", action })} />
            <ScheduleEditor schedule={clips.schedule} onSaved={refresh} />
          </div>}
        </DialogContent>
      </Dialog>

      <Dialog>
        <DialogTrigger asChild>
          <button type="button" data-testid="desk-blackroom-mac-bridge" className="flex items-center gap-2 rounded-xl border border-sky-300/35 bg-sky-400/10 px-3 py-2 text-xs font-semibold text-sky-100">
            <Laptop className="h-4 w-4" /> Puente Mac <Dot tone={macTone} /> {bridge ? (bridge.online ? "online" : "offline") : ""}
          </button>
        </DialogTrigger>
        <DialogContent className={BLACKROOM_MODAL_CONTENT_CLASS} overlayClassName={BLACKROOM_MODAL_OVERLAY_CLASS}>
          <DialogHeader>
            <DialogTitle>Puente Mac (YouTube → Drive)</DialogTitle>
            <DialogDescription className="text-slate-300">Tu Mac baja los sets nuevos de @blackroom_us con tu sesión del navegador y los sube a la carpeta de sets en Drive.</DialogDescription>
          </DialogHeader>
          {bridge && <div className="space-y-3 text-sm">
            <p>Mac: <b>{bridge.online ? "online" : "offline"}</b>{bridge.device ? ` · ${bridge.device.name} · último latido ${when(bridge.device.lastSeenAt)}` : " · ningún Mac instalado"}</p>
            <p>Estado: <b>{bridge.paused ? "En pausa" : PHASE[bridge.device?.heartbeat?.phase] || "Sin datos"}</b></p>
            {bridge.device?.heartbeat?.current && <p className="text-xs">Ahora: {bridge.device.heartbeat.current.title} · {gb(bridge.device.heartbeat.current.bytesDone)}{bridge.device.heartbeat.current.bytesTotal ? ` / ${gb(bridge.device.heartbeat.current.bytesTotal)}` : ""}</p>}
            {bridge.device?.heartbeat?.lastError && <p className="text-xs text-amber-300">{bridge.device.heartbeat.lastError}</p>}
            <p>Último set: {bridge.lastSet ? `${bridge.lastSet.title} (${when(bridge.lastSet.at)})` : "Ninguno"} · procesados: {bridge.processedCount}</p>
            <div>
              <p className="font-semibold">Cola ({bridge.queue.length})</p>
              {bridge.queue.length ? <ul className="text-xs">{bridge.queue.slice(0, 8).map((q) => <li key={q.videoId}>{q.title}</li>)}</ul> : <p className="text-xs text-muted-foreground">Sin videos pendientes.</p>}
            </div>
            <ControlRow view={bridgeView!} testId="bridge" onAct={(action) => control.mutate({ agent: "bridge", action })} />
            <DeviceInstaller devices={bridge.devices} onChanged={refresh} />
          </div>}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function ControlRow({ view, testId, onAct }: { view: BlackRoomAgentControlView; testId: string; onAct: (action: "start" | "pause") => void }) {
  const tone = view.chip === "En pausa" ? "bg-amber-400/20 text-amber-100" : view.chip === "Trabajando" ? "bg-emerald-400/20 text-emerald-100" : "bg-sky-400/20 text-sky-100";
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${tone}`} data-testid={`${testId}-status-chip`}>{view.chip}</span>
        <Button size="sm" variant={view.action === "pause" ? "outline" : "default"} disabled={view.disabled} onClick={() => onAct(view.action)} data-testid={`${testId}-${view.action}`}>
          {view.action === "pause" ? <Pause className="mr-1 h-4 w-4" /> : <Play className="mr-1 h-4 w-4" />}{view.label}
        </Button>
        {view.disabledReason && <span className="text-xs text-slate-400" data-testid={`${testId}-disabled-reason`}>{view.disabledReason}</span>}
      </div>
      {view.privateHint && <p className="text-xs text-amber-200" data-testid={`${testId}-private-hint`}>{view.privateHint}</p>}
    </div>
  );
}

export function ScheduleEditor({ schedule, onSaved }: { schedule: BlackRoomBridgeStatus["clips"]["schedule"]; onSaved: (s: BlackRoomBridgeStatus) => void }) {
  const [days, setDays] = useState<number[]>(schedule.days);
  const [times, setTimes] = useState(schedule.times.join(", "));
  const [perDay, setPerDay] = useState(schedule.perDay);
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/blackroom-bridge/schedule", { days, times: times.split(/[,\s]+/).filter(Boolean), perDay })).json(),
    onSuccess: (s) => { setError(""); onSaved(s); },
    onError: (e: any) => setError(String(e?.message || e)),
  });
  return (
    <div className="space-y-2 rounded-lg border border-white/10 p-3" data-testid="clips-schedule">
      <p className="flex items-center gap-1 font-semibold"><CalendarClock className="h-4 w-4" />Horario de publicación (hora de Nueva York)</p>
      <div className="flex flex-wrap gap-1">
        {DAY_LABELS.map((label, d) => (
          <button key={d} type="button" onClick={() => setDays((x) => (x.includes(d) ? x.filter((y) => y !== d) : [...x, d].sort()))}
            className={`rounded px-2 py-1 text-xs ${days.includes(d) ? "bg-fuchsia-500 text-white" : "bg-white/10"}`}>{label}</button>
        ))}
      </div>
      <label className="block text-xs">Horas (HH:MM, separadas por coma)
        <input className="mt-1 w-full rounded border border-white/15 bg-transparent px-2 py-1" value={times} onChange={(e) => setTimes(e.target.value)} data-testid="clips-schedule-times" />
      </label>
      <label className="block text-xs">Publicaciones por día
        <input type="number" min={1} max={8} className="mt-1 w-20 rounded border border-white/15 bg-transparent px-2 py-1" value={perDay} onChange={(e) => setPerDay(Number(e.target.value))} />
      </label>
      {error && <p className="text-xs text-red-400">{error}</p>}
      <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending} data-testid="clips-schedule-save">Guardar horario</Button>
      <p className="text-xs text-muted-foreground">Aplica a los clips que se programen desde la próxima corrida en la nube.</p>
    </div>
  );
}

function DeviceInstaller({ devices, onChanged }: { devices: any[]; onChanged: (s: BlackRoomBridgeStatus) => void }) {
  const qc = useQueryClient();
  const [issued, setIssued] = useState<{ token: string; installCommand: string; uninstallCommand: string } | null>(null);
  const create = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/blackroom-bridge/devices", { name: "Mac de Robert" })).json(),
    onSuccess: (r) => { setIssued(r); qc.invalidateQueries({ queryKey: [BLACKROOM_BRIDGE_STATUS] }); },
  });
  const revoke = useMutation({
    mutationFn: async (id: string) => (await apiRequest("POST", `/api/blackroom-bridge/devices/${id}/revoke`)).json(),
    onSuccess: onChanged,
  });
  return (
    <div className="space-y-2 rounded-lg border border-white/10 p-3" data-testid="bridge-installer">
      <p className="flex items-center gap-1 font-semibold"><KeyRound className="h-4 w-4" />Instalar en el Mac</p>
      {devices.map((d) => (
        <div key={d.id} className="flex items-center justify-between text-xs">
          <span>{d.name} · {d.online ? "online" : "offline"} · creado {when(d.createdAt)}</span>
          <Button size="sm" variant="ghost" onClick={() => revoke.mutate(d.id)} disabled={revoke.isPending}>Revocar</Button>
        </div>
      ))}
      {!issued && <Button size="sm" variant="outline" onClick={() => create.mutate()} disabled={create.isPending} data-testid="bridge-new-token">Generar token del Mac</Button>}
      {issued && <div className="space-y-1 text-xs">
        <p>1. Abre Terminal en el Mac y pega:</p>
        <code className="block select-all break-all rounded bg-black/40 p-2">{issued.installCommand}</code>
        <p>2. Cuando lo pida, pega este token (se muestra una sola vez):</p>
        <code className="block select-all break-all rounded bg-black/40 p-2" data-testid="bridge-token">{issued.token}</code>
        <p className="text-muted-foreground">Desinstalar: <code className="select-all">{issued.uninstallCommand}</code></p>
      </div>}
    </div>
  );
}
