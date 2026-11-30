// Continuous TikTok Shop hot-products loop for the Dropshipping role (cloud office worker, daily).
//
// Deterministic first: public trend signals are fetched with an injected fetch; a source that cannot be
// reached or parsed is recorded as `unavailable` with a reason code, never faked. Candidates (seeded from
// a reviewed research file, marked as estimates) are ranked by trend score, matched public signals, net
// margin after the TikTok Shop platform fee (8%) and affiliate fee (15%), delivery and risk. A rolling
// top-15 keeps new/rising/falling/steady markers against the previous run.
//
// Research only: never buys, lists, publishes, contacts suppliers or spends. launchApproved and
// spendApproved are constant false. The cheap model may only summarize the already-ranked list.

import { createHash } from "node:crypto";
import { parseStoredOfficeSourceDocument, persistOfficeSourceDocument, projectOfficeSourceDocument, readOfficeSourceDocuments, sourceRowId, type SourceQuery } from "./office-source-documents";
import { sourceDigest } from "./office-role-snapshots";

export const PLATFORM_FEE_RATE = 0.08;
export const AFFILIATE_FEE_RATE = 0.15;
export const TOP_N = 15;
export const STATE_RUNS_KEPT = 14;

export type HotSourceId = "google_trends_rss" | "tiktok_creative_center" | "amazon_movers_shakers";
export type HotSource = { id: HotSourceId; status: "ok" | "unavailable"; reason?: string; items: string[]; fetchedAt: string };
export type HotCandidate = {
  key: string; productName: string; productNameEs?: string; niche: string;
  sellPriceUsd: number; productCostUsd: number; shippingCostUsd: number;
  shippingDaysMin: number; shippingDaysMax: number; usWarehouse?: boolean;
  trendScore: number; // 0..5 from research
  estimate: boolean; legalRisk: "low" | "medium" | "high"; qualityRisk: "low" | "medium" | "high"; requiresSample: boolean;
  supplierRating: number; reviewCount: number; estimatedMonthlyDemand: number; competitorPriceUsd: number;
  evidence: string; sourceUrls: string[]; returnPolicy: string;
};
export type Marker = "new" | "rising" | "falling" | "steady";
export type TopEntry = {
  key: string; rank: number; name: string; score: number; marker: Marker; previousRank: number | null;
  sellPriceUsd: number; landedCostUsd: number; feesUsd: number; netProfitUsd: number; netMarginPct: number;
  usWarehouse: boolean; holidayDelivery: boolean; signals: string[]; estimate: boolean;
};
export type HotRun = {
  day: string; at: string; sources: Array<Omit<HotSource, "items"> & { items: number }>; top: TopEntry[];
  dropped: Array<{ key: string; name: string; previousRank: number }>; summary: string | null;
  launchApproved: false; spendApproved: false;
};
export type HotState = { version: 1; lastRunDay: string | null; runs: HotRun[]; writtenKeys: string[] };

const round = (n: number, d = 2) => Number(n.toFixed(d));
export const emptyHotState = (): HotState => ({ version: 1, lastRunDay: null, runs: [], writtenKeys: [] });
export function parseHotState(value: unknown): HotState {
  const v = value as Partial<HotState> | null;
  if (!v || v.version !== 1 || !Array.isArray(v.runs)) return emptyHotState();
  return { version: 1, lastRunDay: typeof v.lastRunDay === "string" ? v.lastRunDay : null, runs: v.runs.slice(0, STATE_RUNS_KEPT), writtenKeys: Array.isArray(v.writtenKeys) ? v.writtenKeys.filter(k => typeof k === "string") : [] };
}

/** Net margin after the platform (8%) and affiliate (15%) fees on the sell price. */
export function netMargin(c: Pick<HotCandidate, "sellPriceUsd" | "productCostUsd" | "shippingCostUsd">) {
  const landedCostUsd = round(c.productCostUsd + c.shippingCostUsd);
  const feesUsd = round(c.sellPriceUsd * (PLATFORM_FEE_RATE + AFFILIATE_FEE_RATE));
  const netProfitUsd = round(c.sellPriceUsd - feesUsd - landedCostUsd);
  const netMarginPct = c.sellPriceUsd > 0 ? round((netProfitUsd / c.sellPriceUsd) * 100, 1) : 0;
  return { landedCostUsd, feesUsd, netProfitUsd, netMarginPct };
}

/** US warehouse: explicit flag or <=5 day max shipping. Holiday: arrives by Dec 24 (US) at max shipping days. */
export function deliveryFlags(c: Pick<HotCandidate, "shippingDaysMax" | "usWarehouse">, now: number) {
  const usWarehouse = c.usWarehouse === true || c.shippingDaysMax <= 5;
  const d = new Date(now), christmasEve = Date.UTC(d.getUTCFullYear(), 11, 24, 23, 59);
  const holidayDelivery = now + c.shippingDaysMax * 86_400_000 <= christmasEve;
  return { usWarehouse, holidayDelivery };
}

const STOP = new Set(["with", "set", "and", "for", "the", "generic", "style", "tone", "kit"]);
export function keywords(name: string): string[] {
  return [...new Set(name.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(w => w.length >= 4 && !STOP.has(w)))];
}
/** Source ids whose item titles mention the candidate (>=2 keywords, or the only keyword). */
export function matchSignals(c: Pick<HotCandidate, "productName">, sources: HotSource[]): string[] {
  const words = keywords(c.productName), need = Math.min(2, words.length);
  if (!need) return [];
  return sources.filter(s => s.status === "ok" && s.items.some(t => { const l = t.toLowerCase(); return words.filter(w => l.includes(w)).length >= need; })).map(s => s.id);
}

const RISK = { low: 0, medium: 6, high: 20 } as const;
export function scoreCandidate(c: HotCandidate, signals: string[], now: number) {
  const m = netMargin(c), f = deliveryFlags(c, now);
  const trend = Math.max(0, Math.min(5, c.trendScore)) * 8; // 0..40
  const margin = Math.max(0, Math.min(60, m.netMarginPct)) * 0.6; // 0..36
  const score = trend + margin + Math.min(2, signals.length) * 6 + (f.usWarehouse ? 6 : 0) + (f.holidayDelivery ? 6 : 0) - RISK[c.legalRisk] - RISK[c.qualityRisk] - (m.netProfitUsd <= 0 ? 50 : 0);
  return { score: round(score, 1), ...m, ...f };
}

export function rankTop(candidates: HotCandidate[], sources: HotSource[], previous: TopEntry[], now: number) {
  const prev = new Map(previous.map(e => [e.key, e]));
  const scored = candidates.map(c => { const signals = matchSignals(c, sources); return { c, signals, s: scoreCandidate(c, signals, now) }; })
    .sort((a, b) => b.s.score - a.s.score || a.c.key.localeCompare(b.c.key));
  const top: TopEntry[] = scored.slice(0, TOP_N).map(({ c, signals, s }, i) => {
    const rank = i + 1, before = prev.get(c.key)?.rank ?? null;
    const marker: Marker = before === null ? "new" : rank < before ? "rising" : rank > before ? "falling" : "steady";
    return { key: c.key, rank, name: c.productName, score: s.score, marker, previousRank: before, sellPriceUsd: c.sellPriceUsd,
      landedCostUsd: s.landedCostUsd, feesUsd: s.feesUsd, netProfitUsd: s.netProfitUsd, netMarginPct: s.netMarginPct,
      usWarehouse: s.usWarehouse, holidayDelivery: s.holidayDelivery, signals, estimate: c.estimate };
  });
  const keep = new Set(top.map(e => e.key));
  const dropped = previous.filter(e => !keep.has(e.key)).map(e => ({ key: e.key, name: e.name, previousRank: e.rank }));
  return { top, dropped };
}

// ---- public signal sources (injected fetch; failures are recorded, never invented) ----
type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
export const SOURCE_URLS: Record<HotSourceId, string> = {
  google_trends_rss: "https://trends.google.com/trending/rss?geo=US",
  tiktok_creative_center: "https://ads.tiktok.com/creative_radar_api/v1/top_product/list?page=1&limit=20&period=7&country_code=US&order_by=post",
  amazon_movers_shakers: "https://www.amazon.com/gp/movers-and-shakers",
};
const decode = (s: string) => s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
export function parseSource(id: HotSourceId, body: string): string[] {
  if (id === "google_trends_rss") return [...body.matchAll(/<item>[\s\S]*?<title>([\s\S]*?)<\/title>/g)].map(m => decode(m[1])).filter(Boolean).slice(0, 50);
  if (id === "tiktok_creative_center") {
    const json = JSON.parse(body) as { code?: number; data?: { list?: Array<{ url_title?: string; first_ecom_category?: { value?: string } }> } };
    if (json.code !== 0 || !Array.isArray(json.data?.list)) throw new Error("NOT_PUBLIC");
    return json.data!.list!.map(x => String(x.url_title || x.first_ecom_category?.value || "")).filter(Boolean).slice(0, 50);
  }
  if (/captcha|robot check/i.test(body)) throw new Error("BOT_CHALLENGE");
  return [...body.matchAll(/class="[^"]*(?:p13n-sc-truncate|_cDEzb_p13n-sc-css-line-clamp)[^"]*"[^>]*>([^<]{4,200})</g)].map(m => decode(m[1])).slice(0, 50);
}
export async function fetchSources(fetchImpl: FetchLike | undefined, now: number, timeoutMs = 10_000): Promise<HotSource[]> {
  const at = new Date(now).toISOString(), out: HotSource[] = [];
  for (const id of Object.keys(SOURCE_URLS) as HotSourceId[]) {
    if (!fetchImpl) { out.push({ id, status: "unavailable", reason: "NO_FETCH", items: [], fetchedAt: at }); continue; }
    try {
      const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), timeoutMs);
      let res; try { res = await fetchImpl(SOURCE_URLS[id], { headers: { "user-agent": "Mozilla/5.0 (research bot)", "accept-language": "en-US" }, signal: ctrl.signal }); } finally { clearTimeout(t); }
      if (!res.ok) { out.push({ id, status: "unavailable", reason: `HTTP_${res.status}`, items: [], fetchedAt: at }); continue; }
      const items = parseSource(id, (await res.text()).slice(0, 2_000_000));
      out.push(items.length ? { id, status: "ok", items, fetchedAt: at } : { id, status: "unavailable", reason: "NO_PARSEABLE_ITEMS", items: [], fetchedAt: at });
    } catch (e) {
      const msg = String((e as Error)?.message || "");
      out.push({ id, status: "unavailable", reason: /^[A-Z_]+$/.test(msg) ? msg : (e as Error)?.name === "AbortError" ? "TIMEOUT" : "FETCH_FAILED", items: [], fetchedAt: at });
    }
  }
  return out;
}

// ---- seed (reviewed research file, always marked as estimates) ----
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
export function candidatesFromSeed(seed: unknown): HotCandidate[] {
  if (!Array.isArray(seed)) return [];
  const risk = (v: unknown) => (v === "low" || v === "medium" || v === "high" ? v : "medium");
  const n = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : d);
  return seed.filter(x => x && typeof x.productName === "string" && n(x.targetSellPriceUsd, 0) > 0).map((x): HotCandidate => ({
    key: slug(x.productName), productName: String(x.productName).slice(0, 160), productNameEs: typeof x.productNameEs === "string" ? x.productNameEs : undefined,
    niche: String(x.niche || "productos virales").slice(0, 120), sellPriceUsd: n(x.targetSellPriceUsd, 0), productCostUsd: n(x.productCostUsd, 0), shippingCostUsd: n(x.shippingCostUsd, 0),
    shippingDaysMin: Math.max(1, Math.round(n(x.shippingDaysMin, 7))), shippingDaysMax: Math.max(1, Math.round(n(x.shippingDaysMax, 21))), usWarehouse: x.usWarehouse === true,
    trendScore: n(x.trendScore, 0), estimate: true, legalRisk: risk(x.legalRisk), qualityRisk: risk(x.qualityRisk), requiresSample: x.requiresSample !== false,
    supplierRating: Math.min(5, n(x.supplierRating, 4)), reviewCount: Math.round(n(x.reviewCount, 0)), estimatedMonthlyDemand: Math.round(n(x.estimatedMonthlyDemand, 100)), competitorPriceUsd: n(x.competitorPriceUsd, 0),
    evidence: `[ESTIMADO] ${String(x.evidence || x.whyTrending || "seed research").slice(0, 1400)}`, sourceUrls: Array.isArray(x.sourceUrls) ? x.sourceUrls.filter((u: unknown) => typeof u === "string").slice(0, 5) : [],
    returnPolicy: String(x.returnPolicy || "").slice(0, 600),
  }));
}

/** Engine inputs (product research + supplier review) for one candidate. */
export function engineInputs(c: HotCandidate, entry: TopEntry) {
  const supplierName = `${c.estimate ? "[estimado] " : ""}proveedor por verificar (${entry.usWarehouse ? "US" : "CN/otro"})`;
  return {
    id: c.key,
    product: { productName: c.productName, niche: c.niche, trendSource: "tiktok" as const, supplierPlatform: "cj_dropshipping" as const, productCostUsd: c.productCostUsd, shippingCostUsd: c.shippingCostUsd,
      targetSellPriceUsd: c.sellPriceUsd, estimatedMonthlyDemand: c.estimatedMonthlyDemand, competitorPriceUsd: c.competitorPriceUsd, supplierRating: c.supplierRating, reviewCount: c.reviewCount,
      shippingDaysMin: Math.min(c.shippingDaysMin, c.shippingDaysMax), shippingDaysMax: c.shippingDaysMax, returnPolicy: c.returnPolicy,
      evidence: `${c.evidence} | net ${entry.netMarginPct}% tras fee 8% + afiliado 15%`.slice(0, 1500), legalRisk: c.legalRisk, qualityRisk: c.qualityRisk, requiresSample: c.requiresSample },
    supplier: { supplierName, platform: "cj_dropshipping" as const, productName: c.productName, rating: c.supplierRating, reviewCount: c.reviewCount, ordersCount: 0,
      shipsFrom: entry.usWarehouse ? "US" : "China", estimatedShippingDays: c.shippingDaysMax, hasTracking: true, hasReturns: false, hasMultipleSuppliers: false,
      notes: "Estimado de investigacion; no contactado. No ordenar ni contactar sin aprobacion." },
  };
}

/** One daily run (pure apart from the injected fetch / summarizer). Returns the next state. */
export async function runHotProductsLoop(options: { state: HotState; seed: unknown; now: number; fetch?: FetchLike; summarize?: (prompt: string) => Promise<string | null>; force?: boolean }) {
  const day = new Date(options.now).toISOString().slice(0, 10);
  if (!options.force && options.state.lastRunDay === day) return { skipped: true as const, state: options.state };
  const candidates = candidatesFromSeed(options.seed);
  const sources = await fetchSources(options.fetch, options.now);
  const previous = options.state.runs[0]?.top ?? [];
  const { top, dropped } = rankTop(candidates, sources, previous, options.now);
  let summary: string | null = null;
  if (options.summarize && top.length) {
    const lines = top.map(e => `${e.rank}. ${e.name} [${e.marker}] net ${e.netMarginPct}%${e.usWarehouse ? " US" : ""}${e.holidayDelivery ? " holiday-ok" : ""}`).join("\n");
    try { const s = await options.summarize(`Resume en 2 frases en español para el dueño (sin inventar datos) esta lista TikTok Shop de hoy:\n${lines}`); summary = s ? s.slice(0, 600) : null; } catch { summary = null; }
  }
  const run: HotRun = { day, at: new Date(options.now).toISOString(), sources: sources.map(({ items, ...s }) => ({ ...s, items: items.length })), top, dropped, summary, launchApproved: false, spendApproved: false };
  const byKey = new Map(candidates.map(c => [c.key, c]));
  const engine = top.map(e => engineInputs(byKey.get(e.key)!, e));
  const retireKeys = options.state.writtenKeys.filter(k => !top.some(e => e.key === k));
  const state: HotState = { version: 1, lastRunDay: day, runs: [run, ...options.state.runs].slice(0, STATE_RUNS_KEPT), writtenKeys: top.map(e => e.key) };
  return { skipped: false as const, state, run, engine, retireKeys };
}

/** Journal (Notas) lines: daily changes in the top list. */
export function hotProductsJournalLines(state: HotState | null, today: string): string[] {
  const run = state?.runs.find(r => r.day === today);
  if (!run) return [];
  const count = (m: Marker) => run.top.filter(e => e.marker === m).length;
  const lines = [`${run.at.slice(11, 16)} UTC · Top ${run.top.length} TikTok Shop: ${count("new")} nuevos, ${count("rising")} suben, ${count("falling")} bajan, ${run.dropped.length} salen`];
  const first = run.top[0];
  if (first) lines.push(`#1 ${first.name} · neto ${first.netMarginPct}% tras fees${first.usWarehouse ? " · bodega US" : ""}${first.holidayDelivery ? " · llega navidad" : ""}${first.estimate ? " · estimado" : ""}`);
  for (const e of run.top.filter(e => e.marker === "new" || e.marker === "rising").slice(0, 3)) lines.push(`${e.marker === "new" ? "nuevo" : "sube"} #${e.rank} ${e.name}`);
  const off = run.sources.filter(s => s.status !== "ok").map(s => `${s.id}:${s.reason}`);
  if (off.length) lines.push(`fuentes no disponibles: ${off.join(", ")}`);
  return lines.slice(0, 6);
}

// ---- persistence (injected db; office_source_documents + agent_council_state) ----

export const hotStateOwnerKey = (owner: string) => createHash("sha256").update(`dropshipping-hot-products:${owner}`).digest("hex");
export async function readHotState(db: SourceQuery, owner: string): Promise<HotState> {
  const r = await db.query("SELECT state FROM agent_council_state WHERE owner_key=$1", [hotStateOwnerKey(owner)]);
  return parseHotState(r.rows[0]?.state ?? null);
}
export async function writeHotState(db: SourceQuery, owner: string, state: HotState) {
  await db.query("INSERT INTO agent_council_state(owner_key,state) VALUES($1,$2::jsonb) ON CONFLICT(owner_key) DO UPDATE SET state=EXCLUDED.state, updated_at=CURRENT_TIMESTAMP", [hotStateOwnerKey(owner), JSON.stringify(state)]);
}

type Kind = "products" | "suppliers";
/** Merge loop rows into the stored document: other producers' rows are kept, the loop's own
 * (current and retired) rows are replaced. Goes through the guarded persistOfficeSourceDocument. */
export async function persistHotDocuments(db: SourceQuery, owner: string, rows: { products: unknown[]; suppliers: unknown[] }, loopKeys: string[], now: number) {
  const existing = await readOfficeSourceDocuments(db, owner);
  const out: Record<Kind, string> = { products: "", suppliers: "" };
  for (const kind of ["products", "suppliers"] as const) {
    const rowKind = kind === "products" ? "product" : "supplier", prefix = kind === "products" ? "hot-product-" : "hot-supplier-";
    const mine = new Set(loopKeys.map(k => sourceRowId(rowKind, `${prefix}${k}`)));
    const fresh = projectOfficeSourceDocument(kind, (rows[kind] as Array<{ id: string }>).filter(r => r.id.startsWith(prefix)), { owner }) as Array<{ id: string }>;
    for (const r of fresh) mine.add(r.id);
    let kept: Array<{ id: string }> = [];
    const item = existing?.singletons[kind];
    if (item?.status === "present" && item.document) { try { kept = (parseStoredOfficeSourceDocument(kind, item.document) as Array<{ id: string }>).filter(r => !mine.has(r.id)); } catch { kept = []; } }
    const document = parseStoredOfficeSourceDocument(kind, [...fresh, ...kept]);
    const r = await persistOfficeSourceDocument(db, owner, { kind, key: "", status: "present", document, digest: sourceDigest(document) }, new Date(now).toISOString(), now);
    out[kind] = r.written ? "written" : "unchanged";
  }
  return out;
}
