// Local, read-only KONG observations. No provider client or office connection.
import { mkdir, readFile, lstat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { KONG_TIKTOK_ACCOUNT, BRIEF_WINDOW_DAYS, measuredPosts, buildKongVideoBrief, renderKongVideoBriefMarkdown } from '../shared/kong-video-brief.mjs';

export function publishDecision(env = process.env) {
  return String(env.KONG_CLIPS_PUBLISH ?? '').trim().toLowerCase() === 'true'
    ? { publish: false, reason: 'kong_publish_refused:codex_is_the_only_publisher' }
    : { publish: false, reason: 'kong_publish_off' };
}

export async function collectKongAnalytics({ snapshot, now = Date.now() } = {}) {
  const unavailable = reason => ({ rows: [], heldReasons: [reason] });
  if (snapshot == null) return unavailable('METRICOOL_DISABLED');
  const at = Date.parse(snapshot.generatedAt);
  if (snapshot.account !== 'tiktok:@' + KONG_TIKTOK_ACCOUNT || !Number.isFinite(at) ||
      at > now || !Array.isArray(snapshot.rows) || snapshot.rows.length > 2000)
    return unavailable('LOCAL_SNAPSHOT_INVALID');
  if (now - at > BRIEF_WINDOW_DAYS * 86400000) return unavailable('LOCAL_SNAPSHOT_STALE');
  const rows = snapshot.rows.filter(r => typeof r?.publishedAt === 'string' &&
    Date.parse(r.publishedAt) <= at &&
    (r.account == null || r.account === snapshot.account) &&
    (r.network == null || r.network === 'tiktok') && (r.platform == null || r.platform === 'tiktok') && (r.text == null || typeof r.text === 'string'));
  return { rows, heldReasons: [], capturedAt: new Date(at).toISOString() };
}

async function save(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text, 'utf8');
}

export async function runKongVideoBrief({ env = process.env, now = Date.now(), snapshot, dryRun = false,
  out = 'docs/kong-video-brief.md', write = save } = {}) {
  const { rows, heldReasons, capturedAt } = await collectKongAnalytics({ snapshot, now });
  const posts = measuredPosts(rows, { now });
  const brief = buildKongVideoBrief({ posts, now, heldReasons });
  const markdown = posts.length
    ? renderKongVideoBriefMarkdown(brief, { capturedAt })
    : ['# KONG · Brief editorial', '', 'Sin métricas locales vigentes. Se conserva el último informe medido.',
       '', '## Propuesta sin medir', '', 'Mostrar cómo elegir un evento en KONG. Usar material propio o autorizado y verificar fecha y disponibilidad antes de publicar.',
       '', 'Estado de la fuente: ' + brief.heldReasons.join(', '), ''].join('\n');
  // A missing snapshot must never overwrite the last measured report, even in manual runs.
  const file = posts.length ? out : out + '.editorial.md';
  await write(path.resolve(file), markdown, 'utf8');
  return { status: posts.length ? 'measured' : 'no_measured_posts', dryRun, publish: publishDecision(env),
    counts: { rows: rows.length, posts: posts.length, ideas: brief.ideas.length },
    heldReasons: brief.heldReasons, office: 'skipped', out: file };
}

async function main() {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  const file = 'data/kong-video-snapshot.json';
  let snapshot;
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > 1024 * 1024 || (await lstat('data')).isSymbolicLink()) throw Error();
    snapshot = JSON.parse(await readFile(file, 'utf8'));
  } catch (e) { if (e.code !== 'ENOENT') snapshot = {}; }
  const report = await runKongVideoBrief({ dryRun: args.includes('--dry-run'), snapshot,
    out: outIndex >= 0 ? args[outIndex + 1] : undefined });
  console.log(JSON.stringify(report));
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(() => { console.error('KONG_BRIEF_FAILED'); process.exitCode = 1; });
}
