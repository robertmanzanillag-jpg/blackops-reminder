// What the server answers in /api/kong-social/*. A number that could not be read is null, never 0.
export const KONG_SOCIAL_NETWORKS = ["facebook", "instagram", "tiktok", "youtube"] as const;
export type KongNetwork = (typeof KONG_SOCIAL_NETWORKS)[number];
/** Where the owner may have to post by hand. */
export type KongHandNetwork = "tiktok" | "instagram";
export type KongPieceState = "draft" | "needs_media" | "waiting_owner" | "approved" | "queued" | "published" | "failed" | "held" | "rejected";
export type KongMetric = "views" | "likes" | "comments" | "shares";
export type KongMetrics = Partial<Record<KongNetwork, Record<KongMetric, number | null>>>;
export type KongMedia = { url: string; sha256: string; width: number; height: number; seconds?: number; /** "own": it already has its music. */ sound?: "own" };
export type KongWeekDesign = "list" | "one" | "ask" | "days" | "strip";
/** The looks of the agenda of the week against each other. lead only with enough posts of all of them. */
export type KongDesigns = { arms: { design: KongWeekDesign; posts: number; measured: number }[]; lead: KongWeekDesign | null; sure: boolean; text: string };
export type KongFormat = "animated" | "still" | "short" | "hook" | "club" | "list" | "week" | "photo";
/** What is known of each kind of post in one network. views: the one in the middle; null = nobody could read it. */
export type KongWorking = { network: KongNetwork; formats: { format: KongFormat; posts: number; measured: number; views: number | null }[]; lead: KongFormat | null; hint?: KongFormat | null; text: string; sound?: { arms: { sound: "none" | "song"; posts: number; measured: number; views: number | null }[]; text: string } };
export type KongPiece = {
  id: string; weekOf: string; slotAt: string; networks: KongNetwork[];
  kind: "flyer_photo" | "flyer_video" | "real_video";
  /** Which kind of video it is. Absent = an older server: the kind says it. */
  format?: KongFormat;
  /** The look of an agenda of the week. */
  design?: KongWeekDesign;
  /** A guestlist that has just opened. sound: on Instagram, "none" goes by itself and "song" is his. */
  news?: boolean; sound?: "none" | "song";
  eventIds: string[]; venue: string; guestlistFor: "ladies" | "everyone" | "men" | null;
  caption: string; hashtags: string[];
  media: KongMedia | null;
  /** The same video in 4K, for YouTube and Facebook. */
  media4k?: KongMedia | null;
  youtubeTitle?: string | null;
  /** Most played song of the DJ, to look for inside the app. null = it needs one and there is none. Absent = no music needed. */
  song?: { dj: string; title: string; searchText: string } | null;
  /** Only when Instagram is posted by hand, because its music is added there. */
  instagram?: { scheduledAt: string | null; /** Its link, when he pasted it. */ url?: string | null };
  /** TikTok is scheduled by hand, by the owner. media = the version without the web address; null = the same file. */
  tiktok?: { media: KongMedia | null; scheduledAt: string | null; url?: string | null };
  state: KongPieceState; heldReason?: string;
  /** Current hash of text, file, networks and time, made by the server. An approval sends back the one that was on screen. */
  hash: string; approvedHash?: string;
  /** "standing": "Publicar solo" gave it its yes. waits: why this one still needs his. */
  approvedBy?: "owner" | "standing"; waits?: string;
  experiment?: { variable: "caption" | "time" | "format"; variant: string };
  results?: { at24h?: KongMetrics; at7d?: KongMetrics };
};
export type KongAccount = { network: KongNetwork; label: string; connected: boolean };
export type KongWeek = { enabled: boolean; weekOf: string; items: KongPiece[]; accounts: KongAccount[]; missing: string[]; working?: KongWorking[]; designs?: KongDesigns; /** Pieces that wait for him and could take another kind of video, if he wants. */ proposal?: { id: string; hash: string; format: KongFormat }[]; note?: string; auto?: KongAuto; guestlists?: { open: number; posted: number; missing: string[]; warning?: string } };
export type KongAuto = { on: boolean; at: string | null };
/** back: pieces that wait for him again. late: already going out. inApp: scheduled inside TikTok or Instagram. */
export type KongAutoAnswer = { auto: KongAuto; back: number; late: number; inApp: number };
export type KongApproveAnswer = { items: KongPiece[]; approved: string[]; changed: string[] };
export type KongPieceEdit = { caption: string; hashtags: string[]; slotAt: string; networks: KongNetwork[]; youtubeTitle: string | null };
export type KongMyVideo = { id: string; venue: string; /** A night in Miami that is of no event. venue = where it was filmed, only for him. */ general?: boolean; url: string; createdAt: string; state: "pending" | "usable" | "refused" };
export type KongMyVideos = { clips: KongMyVideo[]; venues: string[]; late?: number };
export type KongMySongs = { songs: { id: string; dj: string; startSeconds: number }[]; djs: string[] };
export type KongSongNames = { songs: { dj: string; title: string; searchText: string }[] };
export type KongReport = {
  day: string; generatedAt: string | null;
  published: { id: string; at: string; networks: KongNetwork[]; title: string; url?: string; alone?: boolean }[] | null;
  results: string[] | null; waiting: number | null;
  failures: { title: string; reason: string; alone?: boolean }[] | null;
  scouts: { written: number | null; replies: number | null };
};
