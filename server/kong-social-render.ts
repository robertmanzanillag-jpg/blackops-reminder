// The one place where the maker of the pictures and videos (server/kong-social-media) is plugged in. Without one (null) the
// team says so in "missing" and its pieces wait without a file.
import type { KongFormat, KongGuestlist, KongSocialKind, KongWeekDesign } from "@shared/kong-social";
import { kongMediaMissing, renderKongPiece } from "./kong-social-media";

export type KongRenderInput = {
  kind: KongSocialKind; events: { title: string; venue: string; startsAt: string; /** The hour is written only with true. */ timeConfirmed: boolean; flyerUrl: string; artists: string[]; guestlistFor: KongGuestlist }[];
  /** The place in the week: the layouts take turns with it. */ variant: number; /** false = without the web address on the picture (TikTok). */ webAddress?: boolean; /** The file may not weigh more than this. */ maxBytes?: number; /** Another kind of video. Absent = the animated flyer. */ format?: Extract<KongFormat, "still" | "short" | "hook" | "list" | "week">; /** Only for the agenda of a week. */ look?: KongWeekDesign; /** Every night is of this weekend. */ weekend?: boolean; /** The list is of guestlists that just opened. */ open?: boolean; songPath?: string; /** Where the song starts. */ songStartSeconds?: number; clipPath?: string;
};
export type KongRendered = { path: string; sha256: string; width: number; height: number; seconds?: number; /** clip: the music of the video itself. */ audio?: "song" | "clip" | "none" } | { heldReason: string };
export type KongRenderer = (input: KongRenderInput) => Promise<KongRendered>;
export const kongRenderer: KongRenderer | null = input => renderKongPiece(input);
/** What this server lacks to make the files. It does not change while it runs, so it is looked at once. */
let lacks: Promise<string[]> | null = null;
export const kongRendererLacks = () => lacks ??= kongMediaMissing();
