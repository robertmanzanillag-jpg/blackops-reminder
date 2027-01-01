// The one place where the maker of the pictures and videos (server/kong-social-media) is plugged in. Without one (null) the
// team says so in "missing" and its pieces wait without a file.
import type { KongGuestlist, KongSocialKind } from "@shared/kong-social";
import { kongMediaMissing, renderKongPiece } from "./kong-social-media";

export type KongRenderInput = {
  kind: KongSocialKind; events: { title: string; venue: string; startsAt: string; /** The hour is written only with true. */ timeConfirmed: boolean; flyerUrl: string; artists: string[]; guestlistFor: KongGuestlist }[];
  /** The place in the week: the layouts take turns with it. */ variant: number; /** false = without the web address on the picture (TikTok). */ webAddress?: boolean; /** "2160p" = 4K, only when the clip is that large; otherwise it comes in 1080x1920. */ resolution?: "2160p"; songPath?: string; /** Where the song starts. */ songStartSeconds?: number; clipPath?: string;
};
export type KongRendered = { path: string; sha256: string; width: number; height: number; seconds?: number } | { heldReason: string };
export type KongRenderer = (input: KongRenderInput) => Promise<KongRendered>;
export const kongRenderer: KongRenderer | null = input => renderKongPiece(input);
/** What this server lacks to make the files. It does not change while it runs, so it is looked at once. */
let lacks: Promise<string[]> | null = null;
export const kongRendererLacks = () => lacks ??= kongMediaMissing();
