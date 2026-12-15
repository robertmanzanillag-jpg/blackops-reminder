import { createHash,randomUUID } from "node:crypto";
import { canonicalRepairJson, kongRepairPayloadSchema, repairKey, KONG_REPAIR_REPOSITORY, type createKongRepairBridge } from "./kong-repair-bridge";
import type { CreditReservation } from "./shared-openai-credit-ledger";

type Env=Record<string,string|undefined>;
const reject = ():never=>{throw Error("KONG_DIRECT_GATE_CLOSED")};
const sha=/^[0-9a-f]{40}$/;
export function directInputs(env:Env) {
  const key=env.KONG_CLOUD_REPAIR_KEY, source=env.KONG_DIRECT_SOURCE_SHA, digest=env.KONG_DIRECT_DIGEST;
  if (!key || !/^kong-repair:[a-f0-9]{64}$/.test(key) || !source || !sha.test(source) ||
      source!==env.KONG_DIRECT_APPROVED_SHA || !digest || !/^[0-9a-f]{64}$/.test(digest) ||
      env.KONG_DIRECT_MODE!=="true" || env.KONG_CLOUD_WORKER_ENABLED!=="true" ||
      env.GITHUB_EVENT_NAME!=="workflow_dispatch" || env.GITHUB_REF!=="refs/heads/main") return reject();
  return {key,source,digest};
}

// Count EVERY reservation on the shared ledger. The signed-off external amount
// includes other providers, sandbox and any spend outside this ledger. Claude
// remains disabled here. Never initialize, extend or replenish a grant.
export function directAllowance(env: Env, at:string, rows:Pick<CreditReservation,"createdAt"|"reservedMicroUsd"|"actualMicroUsd"|"status">[], maximum:number, model:string, grantId:string) {
  const a=JSON.parse(env.KONG_DIRECT_FUNDS_JSON || "null");
  const day=at.slice(0,10), month=day.slice(0,7);
  if (!a || a.month!==month || a.model!==model || a.grantId!==grantId || !model || !grantId ||
    a.autoRecharge!==false || a.openaiPrepaid!==true || a.sandboxIncluded!==true ||
    a.externalSpendFenced!==true || !/^[a-f0-9]{64}$/.test(a.evidenceSha256||"") ||
    !Number.isFinite(Date.parse(a.validUntil)) || Date.parse(a.validUntil)<=Date.parse(at)+120000 ||
    !Number.isSafeInteger(a.externalMonthMax) || a.externalMonthMax<0 ||
    !Number.isSafeInteger(a.externalDayMax) || a.externalDayMax<0 || a.externalDayMax>a.externalMonthMax ||
    !Number.isSafeInteger(maximum) || maximum<1 || maximum>250000) return reject();
  const d=new Date(at);
  const days=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
  if (new Date(+d+120000).toISOString().slice(0,10)!==day) return reject();
  let today=maximum+a.externalDayMax, total=maximum+a.externalMonthMax;
  for(const row of rows) {
    const cost=row.actualMicroUsd??row.reservedMicroUsd;
    if(row.status==="unknown" || cost>row.reservedMicroUsd || (row.status==="settled" && row.actualMicroUsd===undefined)) return reject();
    const date = new Date(row.createdAt).toISOString();
    if(date.startsWith(month)) total+=cost;
    if(date.startsWith(day)) today+=cost;
  }
  if(today>Math.floor(300000000/days) || total>300000000) return reject();
}

async function readJson(url:string, transport:typeof fetch, headers:Record<string,string>={}) {
  const response=await transport(url,{headers:{"Cache-Control":"no-cache",...headers},signal:AbortSignal.timeout(12000),redirect:"error"});
  if(!response.ok || !response.body) return reject();
  const reader=response.body.getReader(), parts:Uint8Array[]=[];
  let size=0;
  for(;;) {
    const chunk=await reader.read();
    if(chunk.done) break;
    if((size+=chunk.value.byteLength)>65536) {await reader.cancel();return reject()}
    parts.push(chunk.value);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

export async function directSource(env:Env, transport:typeof fetch=fetch, now=Date.now) {
  const {key,digest,source}=directInputs(env), token=env.KONG_OFFICE_READ_TOKEN;
  if (!token || token.length<32 || /[\x00-\x20\x7f]/.test(token)) return reject();
  const view=await readJson("https://kongnightlife.com/api/admin/ceo/operations",transport,{
    Authorization:"Bearer "+token,"X-Kong-Factory-Key":key});
  const s=view.softwareRepairs, age=now()-Date.parse(s?.observedAt);
  if(s?.company!=="kong" || s.repository!==KONG_REPAIR_REPOSITORY || s.version!==1 ||
    !Number.isFinite(age) || age< -30000 || age>120000 || s.total!==1 || s.requests?.length!==1) return reject();
  const request=s.requests[0], p=kongRepairPayloadSchema.parse(request.payload);
  if(request.key!==key || repairKey(p)!==key || request.sourceSha!==source || request.attempt!==digest ||
    request.payloadSha256!==digest || createHash("sha256").update(canonicalRepairJson(p)).digest("hex")!==digest) return reject();
  const e=p.evidence;
  if(!e?.locations.length || !e.message.trim() || e.httpMethod!=="GET" || !e.route || !e.httpStatus || e.httpStatus<500 ||
    !["TypeError","ReferenceError","RangeError","SyntaxError"].includes(e.errorClass) ||
    /ticket|booking|reserv|payment|stripe|checkout|auth|admin|secret|session|webhook|kong-ceo/i.test([e.route,...e.locations.map(l=>l.filePath)].join(" "))) return reject();
  const live=await readJson("https://kongnightlife.com/api/ready",transport);
  if(live.status!=="ready" || live.sourceSha!==source || live.checks?.database?.status!=="ok") return reject();
  return p;
}

export async function admitDirect(env:Env, bridge:ReturnType<typeof createKongRepairBridge>, transport:typeof fetch=fetch) {
  const {key,source,digest}=directInputs(env), payload=await directSource(env,transport);
  // Reconcile bounded older work on a real wake only. Never admit a
  // different job, refresh an old source, notify an owner or spend on it.
  const prior=(await bridge.view()).entries.filter(e=>e.key!==key && e.issueUrl && e.status!=="superseded_unclaimed");
  for (const e of prior.filter(e=>e.status!=="verified").slice(0,3)) await bridge.sync(e.key,false);
  for (const e of prior.filter(e=>e.status==="verified" && e.githubClosure?.state!=="closed").slice(0,3))
    await bridge.reconcileClosure(e.key);
  const at=Date.now();
  await bridge.receive({schemaVersion:"1",eventType:"software_repair_request",eventId:randomUUID(),nonce:randomUUID(),
    taskId:payload.sourceTaskId,correlationId:payload.sourceTaskId,issuedAt:new Date(at).toISOString(),
    expiresAt:new Date(at+300000).toISOString(),idempotencyKey:key,payload});
  const entry=await bridge.dispatch(key);
  if(entry.status!=="handoff_created" || entry.payloadHash!==digest || entry.approvedBaseSha!==source ||
     !entry.issueUrl || !entry.sourceDigest || entry.engineSourceCommit!==env.KONG_REPAIR_CHECKER_ENGINE_COMMIT) return reject();
  return {issueUrl:entry.issueUrl,sourceDigest:entry.sourceDigest};
}
