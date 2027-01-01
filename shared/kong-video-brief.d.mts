export type KongBriefRow = { videoId?: string; postId?: string; publishedAt?: string | null; views?: number | null; likes?: number | null; comments?: number | null; shares?: number | null; text?: string | null; durationSec?: number | null };
export type KongBriefPost = { postId: string; publishedAt: string | null; views: number; hook: string | null };
export function measuredPosts(rows?: readonly KongBriefRow[], options?: { now?: number; windowDays?: number }): KongBriefPost[];
export function buildKongVideoBrief(options?: { posts?: readonly KongBriefPost[]; now?: number }): { totals: { posts: number; views: number; medianViews: number | null }; top: { postId: string; views: number; hook: string | null }[]; recommendations: { hour: string | null } };
