import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { candidatesFromSeed, deliveryFlags, emptyHotState, fetchSources, hotProductsJournalLines, matchSignals, netMargin, parseSource, persistHotDocuments, rankTop, runHotProductsLoop, TOP_N, type HotSource } from "../server/dropshipping-hot-products";
import { resetDropshippingEngineForTests, setDropshippingProductsPathForTests, setDropshippingSuppliersPathForTests, upsertDropshippingHotProductResearch } from "../server/dropshipping-ceo";
import { buildAgentJournal } from "../shared/agent-journal";
import { sourceRowId } from "../server/office-source-documents";

const seed = JSON.parse(fs.readFileSync(new URL("../server/dropshipping-hot-products-seed.json", import.meta.url), "utf8"));
const NOW = Date.parse("2026-11-30T12:00:00Z");
const res = (status: number, body: string) => ({ ok: status >= 200 && status < 300, status, text: async () => body });

test("net margin subtracts 8% platform + 15% affiliate fees and landed cost", () => {
  const m = netMargin({ sellPriceUsd: 100, productCostUsd: 30, shippingCostUsd: 5 });
  assert.deepEqual(m, { landedCostUsd: 35, feesUsd: 23, netProfitUsd: 42, netMarginPct: 42 });
  assert.ok(netMargin({ sellPriceUsd: 10, productCostUsd: 9, shippingCostUsd: 0 }).netProfitUsd < 0);
});

test("delivery flags: US warehouse and holiday arrival", () => {
  assert.deepEqual(deliveryFlags({ shippingDaysMax: 4 }, NOW), { usWarehouse: true, holidayDelivery: true });
  assert.deepEqual(deliveryFlags({ shippingDaysMax: 30 }, NOW), { usWarehouse: false, holidayDelivery: false });
  assert.equal(deliveryFlags({ shippingDaysMax: 30, usWarehouse: true }, NOW).usWarehouse, true);
});

test("seed candidates are always estimates; rolling top-15 with new/rising/falling markers", () => {
  const cands = candidatesFromSeed(seed);
  assert.equal(cands.length, 15);
  assert.ok(cands.every(c => c.estimate && c.evidence.startsWith("[ESTIMADO]")));
  const first = rankTop(cands, [], [], NOW);
  assert.equal(first.top.length, TOP_N);
  assert.ok(first.top.every(e => e.marker === "new"));
  const extra = { ...cands[14], key: "zz-new", productName: "Heated cordless knee massager pro", trendScore: 5, productCostUsd: 1 };
  const second = rankTop([...cands, extra], [], first.top, NOW);
  assert.equal(second.top.length, TOP_N);
  assert.equal(second.top.find(e => e.key === "zz-new")?.marker, "new");
  assert.ok(second.top.some(e => e.marker === "falling"));
  assert.equal(second.dropped.length, 1);
});

test("unreachable sources are recorded as unavailable, never faked", async () => {
  const sources = await fetchSources(async (url) => {
    if (url.includes("trends.google")) return res(200, "<rss><channel><item><title>heated knee massager</title></item></channel></rss>");
    if (url.includes("tiktok")) return res(403, "");
    throw new Error("boom");
  }, NOW);
  assert.deepEqual(sources.map(s => [s.id, s.status, s.reason ?? null]), [["google_trends_rss", "ok", null], ["tiktok_creative_center", "unavailable", "HTTP_403"], ["amazon_movers_shakers", "unavailable", "FETCH_FAILED"]]);
  const none = await fetchSources(undefined, NOW);
  assert.ok(none.every(s => s.status === "unavailable" && s.items.length === 0));
  assert.throws(() => parseSource("amazon_movers_shakers", "<title>Robot Check</title>"), /BOT_CHALLENGE/);
  assert.deepEqual(matchSignals({ productName: "Heated cordless knee massager" }, sources as HotSource[]), ["google_trends_rss"]);
});

test("daily loop: runs once per day, approvals stay false, summary only from ranked list, journal lines", async () => {
  const prompts: string[] = [];
  const r = await runHotProductsLoop({ state: emptyHotState(), seed, now: NOW, summarize: async p => { prompts.push(p); return "resumen"; } });
  assert.equal(r.skipped, false);
  if (r.skipped) return;
  assert.equal(r.run.launchApproved, false);
  assert.equal(r.run.spendApproved, false);
  assert.equal(r.engine.length, 15);
  assert.equal(prompts.length, 1);
  const again = await runHotProductsLoop({ state: r.state, seed, now: NOW + 3600_000 });
  assert.equal(again.skipped, true);
  const lines = hotProductsJournalLines(r.state, "2026-11-30");
  assert.match(lines[0], /Top 15 TikTok Shop: 15 nuevos/);
  assert.ok(lines.some(l => l.startsWith("fuentes no disponibles")));
  const journal = buildAgentJournal({}, NOW, {}, [{ id: "dropshipping", name: "Dropshipping CEO" }], { dropshipping: lines });
  assert.deepEqual(journal.agents.find(a => a.id === "dropshipping")?.didToday.slice(0, lines.length), lines);
});

test("engine upsert + office documents keep other producers' rows and replace the loop's own", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hot-"));
  resetDropshippingEngineForTests();
  setDropshippingProductsPathForTests(path.join(dir, "products.json"));
  setDropshippingSuppliersPathForTests(path.join(dir, "suppliers.json"));
  const prev = process.env.CEO_PAUSED_DOMAINS; process.env.CEO_PAUSED_DOMAINS = "websites";
  try {
    const r = await runHotProductsLoop({ state: emptyHotState(), seed, now: NOW });
    if (r.skipped) throw new Error("unexpected skip");
    const engine = upsertDropshippingHotProductResearch({ items: r.engine, now: new Date(NOW) });
    assert.equal(engine.products.length, 15);
    const again = upsertDropshippingHotProductResearch({ items: r.engine.slice(0, 14), retireIds: [r.engine[14].id], now: new Date(NOW + 1000) });
    assert.equal(again.products.length, 14);
    const owner = "owner-1", other = { id: sourceRowId("product", "web-1"), updatedAt: "2026-11-20T00:00:00.000Z", status: "research" };
    const stored: Record<string, unknown> = { products: [other] };
    const db = { query: async (sql: string, args: unknown[] = []) => {
      if (sql.startsWith("SELECT id FROM users")) return { rows: [{ id: owner }] };
      if (sql.includes("kind<>'clip_report'")) return { rows: Object.entries(stored).map(([kind, document]) => ({ kind, doc_key: "", status: "present", document, oversized: false })) };
      if (sql.includes("kind='clip_report'")) return { rows: [] };
      if (sql.startsWith("INSERT INTO office_source_documents")) { stored[String(args[1])] = JSON.parse(String(args[4])); return { rows: [{ revision: 1 }] }; }
      throw new Error(`unexpected ${sql.slice(0, 40)}`);
    } };
    const out = await persistHotDocuments(db, owner, { products: again.products, suppliers: again.suppliers }, r.engine.map(e => e.id), NOW + 2000);
    assert.deepEqual(out, { products: "written", suppliers: "written" });
    const products = stored.products as Array<{ id: string }>;
    assert.equal(products.length, 15);
    assert.ok(products.some(p => p.id === other.id));
    assert.equal((stored.suppliers as unknown[]).length, 14);
  } finally {
    if (prev === undefined) delete process.env.CEO_PAUSED_DOMAINS; else process.env.CEO_PAUSED_DOMAINS = prev;
    setDropshippingProductsPathForTests(null); setDropshippingSuppliersPathForTests(null); resetDropshippingEngineForTests();
  }
});
