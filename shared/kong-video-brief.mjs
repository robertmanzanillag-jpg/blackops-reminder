// KONG video brief: measured KONG posts -> what worked -> what Codex should make next.
//
// Codex (on Robert's machine) is the ONLY KONG video publisher (shared/agent-integrations.ts "kong-videos").
// This module never schedules or posts. It turns provider analytics (script/social-analytics seam) into a
// deterministic daily brief ($0 AI): best posts, hook / length / hour / language patterns and 3-5 next ideas.
// Numbers come only from provider rows; with no measured posts the brief says so instead of inventing.

export const KONG_ANALYTICS_BRANDS = Object.freeze([6475033, 6431692]); // kong.app, KONG (same TikTok @kongnightlife)
export const KONG_TIKTOK_ACCOUNT = 'kongnightlife';
export const BRIEF_WINDOW_DAYS = 14;
export const MIN_GROUP_SAMPLES = 2;
export const MAX_OBSERVED_POSTS = 60;
const TZ = 'America/New_York';

const int = v => (Number.isSafeInteger(v) && v >= 0 ? v : null);
const median = values => {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
const clean = text => String(text ?? '').replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Strip anything that should never reach a public doc: URLs, emails, long digit runs (phones). */
export function safeText(text, max = 120) {
  return clean(text)
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[^\s@]+@[^\s@]+\.[a-z]{2,}/gi, '')
    .replace(/\+?\d[\d\s().-]{7,}\d/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}

/** First line of the caption, up to 8 words, without hashtags or credits. */
export function hookOf(text) {
  const line = clean(String(text ?? '').split(/\r?\n/)[0]).replace(/#[\p{L}\p{N}_]+/gu, '').replace(/\bfootage:.*$/i, '').trim();
  return safeText(line.split(/\s+/).slice(0, 8).join(' '), 80) || null;
}

export function languageOf(text) {
  const t = ` ${clean(text).toLowerCase()} `;
  const es = (t.match(/\b(el|la|los|las|que|de|noche|fiesta|hoy|esta|para|con|mesa)\b|[ñ¿¡áéíóú]/g) ?? []).length;
  const en = (t.match(/\b(the|is|are|tonight|party|we|you|with|for|one|more|open)\b/g) ?? []).length;
  if (es === 0 && en === 0) return 'unknown';
  return es >= en ? 'es' : 'en';
}

export function lengthBucket(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'unknown';
  if (seconds < 15) return '<15s';
  if (seconds < 30) return '15-29s';
  if (seconds < 60) return '30-59s';
  return '60s+';
}

/** Content format from the caption (stock credit, app promo, venue/event, other). */
export function formatOf(text) {
  const t = clean(text).toLowerCase();
  if (/\bfootage:|pexels|pixabay|stock\b/.test(t)) return 'stock_broll';
  if (/\b(app|descarga|download|kong\.app|link in bio|link en bio)\b/.test(t)) return 'app_promo';
  if (/\b(club|venue|dj|lineup|mesa|table|evento|event|fiesta|party)\b/.test(t)) return 'venue_event';
  return 'other';
}

function nyParts(iso) {
  const d = new Date(iso);
  if (!Number.isFinite(+d)) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23', weekday: 'short' })
    .formatToParts(d).map(p => [p.type, p.value]));
  return { hour: Number(parts.hour), weekday: parts.weekday };
}

/** Provider-neutral analytics rows (any brand) -> unique measured KONG posts. Rows without views are dropped. */
export function measuredPosts(rows = [], { now = Date.now(), windowDays = BRIEF_WINDOW_DAYS } = {}) {
  const byId = new Map();
  for (const r of rows) {
    const id = String(r?.videoId || r?.postId || '').trim();
    const views = int(r?.views);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || views === null) continue;
    const published = Date.parse(r?.publishedAt ?? '');
    if (Number.isFinite(published) && (published > now + 3_600_000 || now - published > windowDays * 86_400_000)) continue;
    const post = {
      network: 'tiktok', postId: id, publishedAt: Number.isFinite(published) ? new Date(published).toISOString() : null, views,
      likes: int(r.likes), comments: int(r.comments), shares: int(r.shares),
      completionRate: Number.isFinite(r?.completionRate) ? r.completionRate : null,
      durationSec: Number.isFinite(r?.durationSec) && r.durationSec > 0 ? r.durationSec : null,
      hook: hookOf(r?.text), language: languageOf(r?.text), format: formatOf(r?.text),
    };
    const prev = byId.get(id);
    if (!prev || post.views > prev.views) byId.set(id, post); // same video seen via both brands: keep the freshest count
  }
  return [...byId.values()].sort((a, b) => b.views - a.views).slice(0, MAX_OBSERVED_POSTS);
}

const engagement = p => (p.likes ?? 0) + (p.comments ?? 0) + (p.shares ?? 0);

function groupBy(posts, keyOf) {
  const g = {};
  for (const p of posts) { const k = keyOf(p); if (k === null || k === 'unknown') continue; (g[k] ??= []).push(p); }
  return Object.entries(g).map(([key, list]) => ({ key, posts: list.length, medianViews: median(list.map(p => p.views)) }))
    .sort((a, b) => (b.medianViews ?? 0) - (a.medianViews ?? 0) || b.posts - a.posts);
}
const best = groups => groups.find(g => g.posts >= MIN_GROUP_SAMPLES) ?? null;

export function buildKongVideoBrief({ posts = [], now = Date.now(), windowDays = BRIEF_WINDOW_DAYS, heldReasons = [] } = {}) {
  const held = [...heldReasons];
  if (!posts.length) held.push('NO_MEASURED_POSTS');
  const byHour = groupBy(posts, p => (p.publishedAt ? String(nyParts(p.publishedAt)?.hour ?? 'unknown') : 'unknown'));
  const byLength = groupBy(posts, p => lengthBucket(p.durationSec));
  const byLanguage = groupBy(posts, p => p.language);
  const byFormat = groupBy(posts, p => p.format);
  const top = posts.slice(0, 5).map(p => ({ postId: p.postId, publishedAt: p.publishedAt, views: p.views, engagement: engagement(p), hook: p.hook, format: p.format, language: p.language, length: lengthBucket(p.durationSec) }));
  const rec = {
    hour: best(byHour)?.key ?? null, length: best(byLength)?.key ?? null,
    language: best(byLanguage)?.key ?? null, format: best(byFormat)?.key ?? null,
    hooks: top.map(t => t.hook).filter(Boolean).slice(0, 3),
  };
  if (posts.length && posts.length < 5) held.push('SMALL_SAMPLE');
  return {
    version: 1, generatedAt: new Date(now).toISOString(), windowDays, account: `tiktok:@${KONG_TIKTOK_ACCOUNT}`,
    publisher: 'externo:codex', totals: { posts: posts.length, views: posts.reduce((s, p) => s + p.views, 0), medianViews: median(posts.map(p => p.views)) },
    top, byHour, byLength, byLanguage, byFormat, recommendations: rec, ideas: nextIdeas(rec, posts), heldReasons: [...new Set(held)],
  };
}

const FORMAT_LABEL = { app_promo: 'promo de la app KONG', venue_event: 'noche/venue con derechos', stock_broll: 'b-roll de stock con licencia', other: 'formato libre' };

/** 3-5 deterministic ideas built only from what was measured (no AI, no invented numbers). */
export function nextIdeas(rec, posts) {
  if (!posts.length) return [];
  const when = rec.hour !== null ? ` a las ${String(rec.hour).padStart(2, '0')}:00 ET` : '';
  const len = rec.length ? ` (${rec.length})` : '';
  const lang = rec.language && rec.language !== 'unknown' ? (rec.language === 'es' ? ' en español' : ' en inglés') : '';
  const fmt = FORMAT_LABEL[rec.format] ?? 'el formato con mejor mediana';
  const ideas = [];
  if (rec.hooks[0]) ideas.push(`Variante del hook ganador "${rec.hooks[0]}"${lang}${len}, publicar${when}.`);
  ideas.push(`Otro ${fmt}${len}${lang}: mismo arranque fuerte en el primer segundo, CTA a KONG al final.`);
  if (rec.format !== 'app_promo') ideas.push(`Prueba A/B: un promo de la app KONG${len} contra el formato ganador, misma hora${when}.`);
  if (rec.hooks[1]) ideas.push(`Segunda parte de "${rec.hooks[1]}" para quien ya lo vio (serie de 2).`);
  ideas.push(`Version${lang === ' en español' ? ' en inglés' : ' en español'} del mejor video para medir el idioma con datos propios.`);
  return ideas.slice(0, 5);
}

/** Compact projection stored in the KONG operations state (Videos KONG + Metricas KONG desks). */
export function briefSummary(brief) {
  return { generatedAt: brief.generatedAt, totals: brief.totals, recommendations: brief.recommendations, ideas: brief.ideas, heldReasons: brief.heldReasons };
}

const row = cells => `| ${cells.join(' | ')} |`;
function table(groups, label) {
  if (!groups.length) return `_Sin datos de ${label}._\n`;
  return [row([label, 'posts', 'mediana vistas']), row(['---', '---:', '---:']), ...groups.slice(0, 6).map(g => row([g.key, g.posts, g.medianViews ?? '-']))].join('\n') + '\n';
}

export function renderKongVideoBriefMarkdown(brief, { capturedAt } = {}) {
  const r = brief.recommendations;
  const lines = [
    '# KONG video brief', '',
    `Generado: ${brief.generatedAt} · ventana ${brief.windowDays} dias · cuenta ${brief.account} · ${capturedAt ? "Observaciones locales del " + capturedAt : "Datos proporcionados"}.`, '',
    '> Codex es el unico publicador de videos KONG. Este brief solo informa: no programa ni publica nada.', '',
    `**Medido:** ${brief.totals.posts} publicaciones · ${brief.totals.views} vistas · mediana ${brief.totals.medianViews ?? '-'}.`,
  ];
  if (brief.heldReasons.length) lines.push('', `**Avisos:** ${brief.heldReasons.join(', ')}`);
  lines.push('', '## Lo que mejor funciono', '');
  if (!brief.top.length) lines.push('_Sin publicaciones medidas en la ventana._');
  else {
    lines.push(row(['#', 'vistas', 'interacciones', 'hook', 'formato', 'idioma', 'duracion']), row(['---:', '---:', '---:', '---', '---', '---', '---']));
    brief.top.forEach((t, i) => lines.push(row([i + 1, t.views, t.engagement, (t.hook ?? '-').replace(/\|/g, '/'), t.format, t.language, t.length])));
  }
  lines.push('', '## Usar en los proximos videos', '',
    `- Hora (ET): ${r.hour ?? 'sin evidencia suficiente'}`,
    `- Duracion: ${r.length ?? 'sin evidencia suficiente'}`,
    `- Idioma: ${r.language ?? 'sin evidencia suficiente'}`,
    `- Formato: ${r.format ?? 'sin evidencia suficiente'}`,
    `- Hooks que funcionaron: ${r.hooks.length ? r.hooks.map(h => `"${h}"`).join(' · ') : 'sin datos'}`,
    '', '## Proximas ideas', '');
  if (!brief.ideas.length) lines.push('_Sin ideas: no hay datos medidos todavia._');
  else brief.ideas.forEach((idea, i) => lines.push(`${i + 1}. ${idea}`));
  lines.push('', '## Detalle', '', '### Por hora (ET)', '', table(brief.byHour, 'hora'), '### Por duracion', '', table(brief.byLength, 'duracion'),
    '### Por idioma', '', table(brief.byLanguage, 'idioma'), '### Por formato', '', table(brief.byFormat, 'formato'));
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}
