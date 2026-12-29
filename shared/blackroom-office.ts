// Oficina Black Room: one roster of every Black Room agent plus the pure helpers the office page uses.
// Pure module (no fs, no fetch, no React) so the client page and the tests read the same data.
import { BLACKROOM_TEAM } from "./blackroom-team";

export type BlackRoomOfficeDeskKind = "team" | "probe" | "bridge";
export type BlackRoomOfficeDesk = {
  id: string;
  name: string;
  role: string;
  description: string;
  /** team/probe: live status from the shared agent probes; bridge: /api/blackroom-bridge/status. */
  kind: BlackRoomOfficeDeskKind;
  href?: string;
};

export const BLACKROOM_OFFICE_DESKS: readonly BlackRoomOfficeDesk[] = [
  ...BLACKROOM_TEAM.map((entry) => ({ id: entry.id, name: entry.name, role: entry.role, description: entry.description, kind: "team" as const })),
  { id: "blackroom-videos", name: "Videos Black Room", role: "Sube los videos de Black Room", description: "Edita y programa los videos de Black Room con su dispositivo de publicación.", kind: "probe", href: "/clippers" },
  { id: "radio", name: "Black Room Radio", role: "Programa la radio", description: "Eventos y franjas de Black Room Radio del calendario.", kind: "probe" },
  { id: "blackroom-clips", name: "Clips Black Room", role: "Corta sets y programa clips", description: "Corrida diaria en la nube: set nuevo → clips 15/30/60 s → redes conectadas del Social Hub.", kind: "bridge" },
  { id: "blackroom-mac-bridge", name: "Puente Mac", role: "YouTube → Drive", description: "Tu Mac baja los sets nuevos de @blackroom_us con tu sesión del navegador y los sube a Drive.", kind: "bridge" },
];

/** Social Hub networks the Black Room clips publish to. */
export const BLACKROOM_CLIP_NETWORKS = ["facebook", "tiktok", "instagram", "youtube"] as const;

/** Splits Black Room networks into connected/missing from /api/social-hub/networks accounts. */
export function blackRoomNetworkCoverage(accounts: Array<{ network: string; brand?: string; connected?: boolean }> | undefined) {
  const list = (accounts ?? []).filter((a) => /^black\s*room$/i.test(a.brand ?? ""));
  const connected = BLACKROOM_CLIP_NETWORKS.filter((n) => list.some((a) => a.network === n && a.connected));
  const missing = BLACKROOM_CLIP_NETWORKS.filter((n) => !connected.includes(n));
  return { connected, missing };
}

/** The cloud clips workflow runs every 3 hours at :41 UTC (.github/workflows/blackroom-cloud-clips.yml). */
export const BLACKROOM_CLOUD_CLIPS_CRON_UTC = { everyHours: 3, minute: 41 } as const;
export function nextBlackRoomCloudClipsRun(now: number): Date {
  const { everyHours, minute } = BLACKROOM_CLOUD_CLIPS_CRON_UTC;
  const d = new Date(now);
  const base = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, minute);
  for (let h = 0; h <= 24; h += everyHours) { const t = base + h * 3_600_000; if (t > now) return new Date(t); }
  return new Date(base + 86_400_000);
}

/** z-index for Black Room modals: above every office overlay (highest is z-[9999]). */
export const BLACKROOM_MODAL_OVERLAY_CLASS = "z-[10000] bg-black/80 backdrop-blur-sm";
export const BLACKROOM_MODAL_CONTENT_CLASS = "z-[10001] max-h-[90dvh] w-[min(96vw,32rem)] overflow-y-auto overscroll-contain border-white/15 bg-slate-950 text-slate-100 shadow-2xl";
export const BLACKROOM_PRIVATE_VIDEOS_HINT = "Los videos privados no se procesan: ponlos en Público o No listado";

export type BlackRoomAgentControlInput = {
  loaded: boolean;
  paused: boolean;
  pending: boolean;
  /** Mac bridge only. */
  online?: boolean;
  phase?: string | null;
  queueLength?: number;
  lastError?: string | null;
};

export type BlackRoomAgentControlView = {
  chip: "Trabajando" | "En pausa" | "Esperando sets nuevos" | "Sin datos";
  action: "start" | "pause";
  label: "Iniciar" | "Pausar";
  disabled: boolean;
  disabledReason: string | null;
  privateHint: string | null;
};

/** One status chip and one relevant action, with the reason whenever the action is disabled. */
export function blackRoomAgentControl(i: BlackRoomAgentControlInput): BlackRoomAgentControlView {
  const action = i.loaded && !i.paused ? "pause" : "start";
  const label = action === "pause" ? "Pausar" : "Iniciar";
  const isBridge = i.queueLength !== undefined;
  const waiting = isBridge && (i.queueLength === 0) && (!i.phase || i.phase === "idle" || i.phase === "checking");
  const chip = !i.loaded ? "Sin datos" : i.paused ? "En pausa" : waiting ? "Esperando sets nuevos" : "Trabajando";
  let disabledReason: string | null = null;
  if (!i.loaded) disabledReason = "Cargando el estado…";
  else if (i.pending) disabledReason = "Enviando la orden…";
  const privateError = /private video|privad|YOUTUBE_VIDEO_UNAVAILABLE/i.test(i.lastError ?? "");
  const privateHint = isBridge && i.loaded && i.queueLength === 0 && (privateError || waiting) ? BLACKROOM_PRIVATE_VIDEOS_HINT : null;
  return { chip, action, label, disabled: disabledReason !== null, disabledReason, privateHint };
}
