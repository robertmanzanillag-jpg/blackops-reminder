// KONG video brief (cloud, $0 AI): KONG analytics -> learning -> docs/kong-video-brief.md + office state.
//
// Codex is the only KONG video publisher (shared/agent-integrations.ts "kong-videos"). This job never schedules or
// posts: it reads TikTok post analytics for the KONG brands through the analytics seam (SOCIAL_ANALYTICS_PROVIDER),
// builds a deterministic brief and stores it where Codex and the Videos/Metricas KONG desks read it.
// KONG_CLIPS_PUBLISH is reserved for a future in-house publisher; with this build it only logs a refusal.
//
// Usage: node --import tsx script/kong-video-brief.mjs [--dry-run] [--out docs/kong-video-brief.md]
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveSocialAnalyticsProvider } from './social-analytics/provider.mjs';
import { KONG_ANALYTICS_BRANDS, BRIEF_WINDOW_DAYS, measuredPosts, buildKongVideoBrief, renderKongVideoBriefMarkdown, briefSummary } from '../shared/kong-video-brief.mjs';

const code = e => String(e?.message ?? e ?? 'error').replace(/[^\w:.-]+/g, '_').slice(0, 80);

/** Publishing stays with Codex; any request to publish from here is refused (fail closed). */
export function publishDecision(env = process.env) {
  return String(env.KONG_CLIPS_PUBLISH ?? '').trim().toLowerCase() === 'true'
    ? { publish: false, reason: 'kong_publish_refused:codex_is_the_only_publisher' }
    : { publish: false, reason: 'kong_publish_off' };
}

export async function collectKongAnalytics({ env = process.env, now = Date.now(), fetcher = globalThis.fetch, registry } = {}) {
  const held = [];
  const resolved = resolveSocialAnalyticsProvider(env, registry);
  if (!resolved.provider) return { rows: [], heldReasons: [resolved.reason] };
  const toDate = new Date(now).toISOString().slice(0, 10);
  const fromDate = new Date(now - BRIEF_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const rows = [];
  for (const blogId of KONG_ANALYTICS_BRANDS) {
    try { rows.push(...await resolved.provider.getPostAnalytics({ blogId, fromDate, toDate, fetcher, env })); }
    catch (e) { held.push(`analytics:${blogId}:${code(e)}`); }
  }
  return { rows, heldReasons: held };
}

export async function runKongVideoBrief({ env = process.env, now = Date.now(), fetcher, registry, dryRun = false, out = 'docs/kong-video-brief.md', ops = null, write = writeFile } = {}) {
  const decision = publishDecision(env);
  const { rows, heldReasons } = await collectKongAnalytics({ env, now, fetcher, registry });
  const posts = measuredPosts(rows, { now });
  const brief = buildKongVideoBrief({ posts, now, heldReasons });
  const markdown = renderKongVideoBriefMarkdown(brief);
  await mkdir(path.dirname(path.resolve(out)), { recursive: true });
  await write(path.resolve(out), markdown, 'utf8');
  let office = 'skipped';
  if (!dryRun && ops) {
    try { await ops.observe({ posts, brief: briefSummary(brief) }); office = 'stored'; }
    catch (e) { office = `failed:${code(e)}`; }
  }
  return { status: posts.length ? 'measured' : 'no_measured_posts', dryRun, publish: decision, counts: { rows: rows.length, posts: posts.length, ideas: brief.ideas.length },
    heldReasons: brief.heldReasons, office, out };
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const outIndex = args.indexOf('--out');
  const out = outIndex >= 0 ? args[outIndex + 1] : 'docs/kong-video-brief.md';
  let ops = null;
  if (!dryRun && process.env.DATABASE_URL?.trim()) {
    try { ops = (await import('../server/kong-operations.ts')).getKongOperations(); }
    catch (e) { console.log(`::warning::KONG office state unavailable: ${code(e)}`); }
  }
  const report = await runKongVideoBrief({ dryRun, out, ops });
  if (report.publish.reason !== 'kong_publish_off') console.log(`::notice::${report.publish.reason}`);
  // Counts and codes only (public logs).
  console.log(JSON.stringify(report));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then(() => process.exit(0)).catch(e => { console.error(`kong video brief failed: ${code(e)}`); process.exit(1); });
}
