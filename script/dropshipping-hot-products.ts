// Daily TikTok Shop hot-products loop, run by the cloud office worker job (office-worker-cloud.yml).
// Writes through the engine's server-side research/supplier logic (no web endpoint), then the guarded
// office_source_documents upsert. Never buys, lists, publishes or spends. Logs counts and codes only.
import { readFileSync } from "node:fs";
import pg from "pg";
import { resolveDatabaseConnectionString } from "../server/database-url";
import { persistHotDocuments, readHotState, runHotProductsLoop, writeHotState } from "../server/dropshipping-hot-products";
import { upsertDropshippingHotProductResearch } from "../server/dropshipping-ceo";
import { resolveAiModel } from "../shared/ai-model-policy";

const owner = process.env.DEFAULT_USER_ID?.trim();
if (!owner || !resolveDatabaseConnectionString()) { console.log(JSON.stringify({ hotProducts: "skipped", reason: "NOT_CONFIGURED" })); process.exit(0); }
const pool = new pg.Pool({ connectionString: resolveDatabaseConnectionString(), max: 1, connectionTimeoutMillis: 20000, statement_timeout: 20000, application_name: "blackops-dropshipping-hot-products" });
const db = { query: (sql: string, args?: unknown[]) => pool.query(sql, args as any[]) };
const key = process.env.OPENAI_API_KEY?.trim();
const summarize = key && process.env.DROPSHIPPING_HOT_SUMMARY_ENABLED !== "false" ? async (prompt: string) => {
  const model = resolveAiModel({ provider: "openai", task: "learning", agentId: "dropshipping", env: process.env }).model;
  // Governed client: held on the monthly API authority (OpenAI ceiling) before dispatch. Any refusal
  // (no budget, unpriced model, unknown hold) skips the optional summary.
  try {
    const { guardFactoryOpenAiClient } = await import("../server/factory-api-sdk");
    const { policyOpenAiPrice } = await import("../server/ai-model-pricing");
    const { default: OpenAI } = await import("openai");
    const price = policyOpenAiPrice(model, process.env);
    if (!price) return null;
    const client = guardFactoryOpenAiClient(new OpenAI({ apiKey: key, maxRetries: 0, timeout: 30000 }), { provider: "openai", consumer: "other", price: () => price });
    const j = await client.chat.completions.create({ model, max_completion_tokens: 200, messages: [{ role: "user", content: prompt }] });
    return j.choices?.[0]?.message?.content?.trim() || null;
  } catch { return null; }
} : undefined;
try {
  const now = Date.now();
  const seed = JSON.parse(readFileSync(new URL("../server/dropshipping-hot-products-seed.json", import.meta.url), "utf8"));
  const result = await runHotProductsLoop({ state: await readHotState(db, owner), seed, now, fetch: (u, i) => fetch(u, i as RequestInit), summarize, force: process.argv.includes("--force") });
  if (result.skipped) { console.log(JSON.stringify({ hotProducts: "skipped", reason: "ALREADY_RAN_TODAY" })); }
  else {
    const engine = upsertDropshippingHotProductResearch({ items: result.engine, retireIds: result.retireKeys, now: new Date(now) });
    const docs = await persistHotDocuments(db, owner, { products: engine.products, suppliers: engine.suppliers }, [...result.state.writtenKeys, ...result.retireKeys], now);
    await writeHotState(db, owner, result.state);
    const r = result.run;
    console.log(JSON.stringify({ hotProducts: "ran", top: r.top.length, markers: Object.fromEntries(["new", "rising", "falling", "steady"].map(m => [m, r.top.filter(e => e.marker === m).length])), dropped: r.dropped.length,
      sources: r.sources.map(s => `${s.id}:${s.status}${s.reason ? `:${s.reason}` : ""}`), summary: r.summary ? "yes" : "no", docs, launchApproved: false, spendApproved: false }));
  }
} catch (e) {
  const c = (e as { code?: unknown })?.code;
  console.log(`::warning::dropshipping hot products failed: ${typeof c === "string" ? c : (e as Error)?.name === "CeoDomainPausedError" ? "CEO_DOMAIN_PAUSED" : "UNEXPECTED"}`);
} finally { await pool.end(); }
