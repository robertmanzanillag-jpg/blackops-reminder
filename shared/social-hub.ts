// BlackOps Social Hub — in-house replacement for Metricool.
// Shared types used by server (publisher/scheduler/analytics) and client (panel).

export const SOCIAL_NETWORKS = [
  "facebook",
  "instagram",
  "threads",
  "tiktok",
  "youtube",
  "x",
  "linkedin",
  "reddit",
] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];

export type SocialMediaKind = "none" | "image" | "video" | "carousel";

export interface NetworkCapabilities {
  text: boolean;
  image: boolean;
  video: boolean;
  carousel: boolean;
  maxCaptionChars: number;
  needsMedia: boolean;
  analytics: boolean;
  inbox: boolean;
}

export const NETWORK_CAPABILITIES: Record<SocialNetwork, NetworkCapabilities> = {
  facebook: { text: true, image: true, video: true, carousel: true, maxCaptionChars: 63206, needsMedia: false, analytics: true, inbox: true },
  instagram: { text: false, image: true, video: true, carousel: true, maxCaptionChars: 2200, needsMedia: true, analytics: true, inbox: true },
  threads: { text: true, image: true, video: true, carousel: true, maxCaptionChars: 500, needsMedia: false, analytics: true, inbox: true },
  tiktok: { text: false, image: true, video: true, carousel: true, maxCaptionChars: 2200, needsMedia: true, analytics: true, inbox: false },
  youtube: { text: false, image: false, video: true, carousel: false, maxCaptionChars: 5000, needsMedia: true, analytics: true, inbox: true },
  x: { text: true, image: true, video: true, carousel: true, maxCaptionChars: 280, needsMedia: false, analytics: true, inbox: true },
  linkedin: { text: true, image: true, video: true, carousel: false, maxCaptionChars: 3000, needsMedia: false, analytics: true, inbox: false },
  reddit: { text: true, image: true, video: true, carousel: false, maxCaptionChars: 40000, needsMedia: false, analytics: true, inbox: true },
};

/** Which business the post belongs to (the "empresa" side of BlackOps). */
export type SocialBrand = "blackroom" | "blackroom-femmes" | "blackroom-clothing" | "kong" | "ultimo-set" | string;

export type SocialPostStatus =
  | "draft"
  | "pending_approval"
  | "scheduled"
  | "publishing"
  | "published"
  | "partially_published"
  /** It waits in the owner's app (TikTok inbox): nobody can see it until the owner publishes it there. */
  | "draft_sent"
  | "failed"
  | "cancelled";

export interface SocialPostTarget {
  network: SocialNetwork;
  accountId: string;
  /** Per-network caption override (e.g. shorter for X). */
  caption?: string;
  /** Reddit subreddit, YouTube title, etc. */
  options?: Record<string, string | boolean | number>;
}

export interface SocialPostInput {
  brand: SocialBrand;
  caption: string;
  mediaKind: SocialMediaKind;
  mediaUrls: string[];
  targets: SocialPostTarget[];
  /** ISO datetime. Omit or "best" to let the hub pick the best time. */
  publishAt?: string | "best";
  /** ISO datetime. Past it the post is cancelled instead of published late. Omit for no limit. */
  expiresAt?: string;
  /** Who created it: "robert", "factory:<role>", "office:<agent>". */
  createdBy: string;
}

export interface SocialTargetResult {
  network: SocialNetwork;
  accountId: string;
  status: "pending" | "published" | "failed" | "draft";
  externalId?: string;
  /** Public id when the network first answers with a job id (TikTok's publish_id). Metrics are read with it. */
  postId?: string;
  url?: string;
  /** Draft: the network confirmed that it is in the owner's inbox, so it already has its own copy of the file. */
  inInbox?: boolean;
  /** When the network accepted it. A snapshot carries the network's own time when it reports one. */
  publishedAt?: string;
  error?: string;
  /** It was sent and the answer never came: it may be live. Nobody sends it again. */
  unconfirmed?: boolean;
  /** Proof that it did not go out: how many attempts there were when the network refused it or nothing had been sent. */
  notSent?: number;
  /** When it was last sent, with or without an answer. */
  triedAt?: string;
  attempts: number;
}

export interface SocialPost extends SocialPostInput {
  id: string;
  status: SocialPostStatus;
  publishAt: string;
  createdAt: string;
  approvedBy?: string;
  results: SocialTargetResult[];
  /** Only while publishing: the claim this version of the server takes before it sends anything. */
  claim?: string;
  /** When that claim was asked for. */
  startedAt?: string;
  /** How many times publishing it came to an end, whatever the outcome. */
  tries?: number;
  /** Why it waits for the owner instead of going out by itself (plain Spanish). */
  held?: string;
  /** It waits for something that is looked at again on every visit, and then goes out by itself if it is still in time. */
  recheck?: boolean;
}

/** The owner's standing yes ("Publicar solo"), and not a tap of his. It is worth only for the posts of the team "Redes KONG". */
export const KONG_STANDING_YES = "robert:publicar-solo", KONG_TEAM = "factory:redes-kong";

export interface SocialMetricSnapshot {
  network: SocialNetwork;
  accountId: string;
  externalId?: string;
  capturedAt: string;
  /** Publication time reported by the network itself. */
  publishedAt?: string;
  followers?: number;
  impressions?: number;
  reach?: number;
  views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  clicks?: number;
  /** Seconds that each person watched, on average. */
  watchSeconds?: number;
  /** What the network said about the music of this post: it muted it, blocked it or found an owner. In plain Spanish. */
  musicNotice?: string;
}

/** Every stored reading of one published target, for agents that learn from their own posts. */
export interface SocialPostHistory {
  hubPostId: string;
  network: SocialNetwork;
  accountId: string;
  externalId: string;
  publishedAt: string | null;
  snapshots: SocialMetricSnapshot[];
}

export function engagementOf(m: SocialMetricSnapshot): number {
  return (m.likes ?? 0) + (m.comments ?? 0) * 2 + (m.shares ?? 0) * 3 + (m.saves ?? 0) * 2;
}

/** Returns validation problems for a post (empty = ok). */
export function validateSocialPost(input: SocialPostInput): string[] {
  const problems: string[] = [];
  if (!input.targets.length) problems.push("Elige al menos una red.");
  for (const t of input.targets) {
    const cap = NETWORK_CAPABILITIES[t.network];
    if (!cap) { problems.push(`Red desconocida: ${t.network}`); continue; }
    const caption = t.caption ?? input.caption;
    if (caption.length > cap.maxCaptionChars) problems.push(`${t.network}: el texto pasa de ${cap.maxCaptionChars} caracteres.`);
    if (cap.needsMedia && input.mediaKind === "none") problems.push(`${t.network}: necesita imagen o video.`);
    if (input.mediaKind !== "none" && !cap[input.mediaKind]) problems.push(`${t.network}: no acepta ${input.mediaKind}.`);
    if (t.network === "reddit" && !t.options?.subreddit) problems.push("reddit: falta el subreddit.");
    if (t.network === "youtube" && !t.options?.title) problems.push("youtube: falta el título.");
  }
  if (input.expiresAt !== undefined) {
    const end = Date.parse(input.expiresAt), start = Date.parse(input.publishAt ?? "");
    if (!Number.isFinite(end) || !(end > start)) problems.push("expiresAt debe ser una fecha posterior a publishAt.");
  }
  if (input.mediaKind !== "none" && !input.mediaUrls.length) problems.push("Falta la URL del archivo.");
  return problems;
}
