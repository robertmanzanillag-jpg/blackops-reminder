import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { getCouncilStore } from "./agent-council-store";
import { sharedCreditConfigSchema } from "./shared-openai-credit-runtime";
import { createSharedOpenAiCreditLedger } from "./shared-openai-credit-ledger";
import { createSharedCreditRead, createSharedCreditTransaction } from "./shared-openai-credit-store";
import { executeWithinSharedCredits } from "./shared-openai-credit-execution";
import { apiEvidenceHash, defaultFactoryApiInvocation, FactoryApiBudgetError } from "./factory-api-invocation";
import { guardFactoryOpenAiFetch, selectFactoryApiTextPrice } from "./factory-api-sdk";
import { factoryTextActualMicroUsd, factoryTextMaximumMicroUsd } from "./factory-api-token-cost";
import { FACTORY_OPENAI_REQUEST_REJECTED_PATTERN, readOpenAiCacheUsage } from "./factory-api-cache-usage";

const limit = 250_000; // microUSD per repair
const endpoint = "https://api.openai.com/v1/responses";
async function runtime() {
  const env = process.env, token = env.OPENAI_API_KEY;
  if (env.KONG_CLOUD_WORKER_ENABLED !== "true" || !token || !/^sk-[A-Za-z0-9_-]{20,300}$/.test(token))
    throw Error("KONG_CLOUD_DISABLED");
  const path = env.OPENAI_SHARED_CREDIT_CONFIG;
  const raw = env.OPENAI_SHARED_CREDIT_CONFIG_JSON || (path && isAbsolute(path) ? await readFile(path, "utf8") : "");
  if (!raw || Buffer.byteLength(raw) > 16384) throw Error("KONG_CREDIT_CONFIG_REQUIRED");
  const { grant, pricing } = sharedCreditConfigSchema.parse(JSON.parse(raw));
  const price = selectFactoryApiTextPrice("openai", pricing.model, env, { ...pricing, evidenceSha256: apiEvidenceHash(pricing) });
  const expires = Math.min(Date.parse(price.validUntil), Date.parse(pricing.validUntil), Date.parse(grant.expiresAt));
  if (expires <= Date.now()) throw Error("KONG_CREDIT_EXPIRED");
  const store = await getCouncilStore();
  const transact = createSharedCreditTransaction(store, grant.accountScope);
  const direct = env.KONG_DIRECT_MODE === "true";
  const {directAllowance} = await import("./kong-direct");
  const ledger = createSharedOpenAiCreditLedger({ grant, now: () => new Date(), maximumGrantObservationAgeMs: 60000,
    read: createSharedCreditRead(store, grant.accountScope), transact: mutate => transact(state => {
      const count=state.reservations.length;
      const result=mutate(state);
      if(direct && state.reservations.length>count) {
        const added=state.reservations[count];
        directAllowance(env,added.createdAt,state.reservations.slice(0,count),added.reservedMicroUsd,price.model,grant.id);
      }
      return result;
    }) });
  // Read-only readiness must never initialize or refresh a grant.
  const view = await ledger.paceSnapshot();
  if (direct) directAllowance(env,new Date().toISOString(),view.rows,limit,price.model,grant.id);
  let remaining = BigInt(view.grantMicroUsd);
  for (const row of view.rows) {
    if (row.status === "unknown" || (row.actualMicroUsd ?? 0) > row.reservedMicroUsd) throw Error("KONG_CREDIT_REVIEW_REQUIRED");
    remaining -= BigInt(row.actualMicroUsd ?? row.reservedMicroUsd);
  }
  if (remaining <= 0n) throw Error("KONG_CREDIT_EXHAUSTED");
  const invoke = await defaultFactoryApiInvocation();
  await invoke.preflight();
  return { price, ledger, invoke, expires, token, remaining: Number(remaining) };
}

export async function kongCloudBudgetReady(): Promise<boolean> {
  try {
    const {price, remaining} = await runtime();
    return factoryTextMaximumMicroUsd(price, 1024, 8192, true) <= Math.min(remaining, limit);
  } catch { return false; }
}

type Input = { key: string; prompt: string; signal: AbortSignal };
export async function generateKongPatch(input: Input): Promise<string> {
  input.signal.throwIfAborted();
  if (!input.key.trim() || input.key.length > 512 || !input.prompt.trim() || Buffer.byteLength(input.prompt) > 240000)
    throw Error("KONG_CLOUD_INPUT_INVALID");
  const {price, ledger, invoke, expires, token} = await runtime().catch(() => { throw Error("KONG_CLOUD_BUDGET_UNAVAILABLE"); });
  const key = "kong:" + apiEvidenceHash(input.key);
  const body = JSON.stringify({model: price.model, input: input.prompt, store: false, stream: false, tools: [],
    max_output_tokens: 8192, service_tier: "default"});
  const maximumMicroUsd = factoryTextMaximumMicroUsd(price, Buffer.byteLength(body) + 1024, 8192, true);
  if (maximumMicroUsd > limit) throw Error("KONG_CLOUD_COST_LIMIT");
  let dispatched = false;
  const guarded = guardFactoryOpenAiFetch(async (url, init) => {
    if (url !== endpoint) throw Error("KONG_CLOUD_ENDPOINT_INVALID");
    init?.signal?.throwIfAborted();
    dispatched = true;
    return fetch(url, {...init, redirect:"error", headers: {Authorization:"Bearer " + token, "Content-Type":"application/json"}});
  }, {price, invoke, consumer:"other", executionId:key});
  const result = await executeWithinSharedCredits<string | null>(ledger, {
    key, consumer:"factory", requestSha256:apiEvidenceHash([body,price]), maximumMicroUsd
  }, async () => {
    const ms = Math.min(await ledger.executionWindow(key, 120000), expires - Date.now());
    if (ms < 1) throw Error("KONG_CREDIT_EXPIRED");
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(Math.floor(ms))]);
    signal.throwIfAborted();
    let response: Response;
    try { response = await guarded(endpoint, {method:"POST", body, signal}); }
    catch (error) {
      if (error instanceof FactoryApiBudgetError && FACTORY_OPENAI_REQUEST_REJECTED_PATTERN.test(error.message))
        return {value:null, actualMicroUsd:0, evidenceId:"rejected:" + apiEvidenceHash([key,error.message])};
      throw error;
    }
    const data = await response.json();
    const usage = data.usage, cache = readOpenAiCacheUsage(usage.input_tokens_details);
    const actualMicroUsd = factoryTextActualMicroUsd(price, {inputTokens:usage.input_tokens,
      outputTokens:usage.output_tokens, cachedTokens:cache.cachedInputTokens, ...cache}, true);
    const messages = Array.isArray(data.output) ? data.output.filter((item:any) => item?.type === "message") : [];
    const content = messages.length === 1 ? messages[0].content : null;
    const value = data.status === "completed" && Array.isArray(content) && content.length === 1 &&
      content[0]?.type === "output_text" && typeof content[0].text === "string" ? content[0].text : null;
    return {value, actualMicroUsd, evidenceId:"response:" + apiEvidenceHash(data.id)};
  }, () => dispatched);
  if (!result) throw Error("KONG_CLOUD_NO_PATCH");
  return result;
}
