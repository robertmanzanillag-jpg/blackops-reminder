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

/** The cloud clips workflow runs daily at 13:17 UTC (.github/workflows/blackroom-cloud-clips.yml). */
export const BLACKROOM_CLOUD_CLIPS_CRON_UTC = { hour: 13, minute: 17 } as const;

export function nextBlackRoomCloudClipsRun(now: number): Date {
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), BLACKROOM_CLOUD_CLIPS_CRON_UTC.hour, BLACKROOM_CLOUD_CLIPS_CRON_UTC.minute);
  return new Date(next > now ? next : next + 86_400_000);
}
