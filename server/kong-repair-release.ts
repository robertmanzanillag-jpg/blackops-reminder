import { createHash, randomUUID } from "node:crypto";
import type { RepairEntry, RepairProof, RepairStore } from "./kong-repair-bridge";
import { kongRepairBranch } from "./kong-release-lane";
import { standingReviews } from "./kong-repair-reviews";

const repo = "robertmanzanillag-jpg/kong-nightlife";
const sha = /^[0-9a-f]{40}$/;
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
type Change = { filename: string; status: string; additions: number; deletions: number; patch?: string };
type Evidence = {
  key: string; prNumber: number; approvedBase: string; liveBase: string; parent: string;
  head: string; draft: boolean; linked: boolean; changedFiles: number; files: Change[];
  checks: Array<{ name: string; head_sha: string; status: string; conclusion: string | null; app?: {slug?: string} | null }>;
  qaReviewer: string | null; proof: RepairProof; now: number;
};
type Notice = "disabled" | "sending" | "sent" | "unavailable" | "unknown";
export type ReleaseDecision = {
  classification: "simple" | "major";
  state: "hold" | "needs_approval";
  reason: string; reviewed: boolean; headSha: string; baseSha: string; prNumber: number;
  automaticApproval: boolean; deployment: "unavailable"; notification: Notice;
  observedAt: number; autoReviewed?: boolean;
};

// Cloud maker produces one replacement and one new test. Default to manual
// review for logic, sensitive surfaces, missing patches, renames or extra files.
export function classifyKongChange(key: string, files: Change[]): ReleaseDecision["classification"] {
  if (!/^kong-repair:[a-f0-9]{64}$/.test(key) || files.length !== 2) return "major";
  const test = files.find(f => f.filename === "tests/kong-cloud-" + key.slice(12) + ".test.ts");
  const source = files.find(f => f !== test);
  if (!test || !source || test.status !== "added" || test.deletions !== 0 || test.additions > 100 ||
      source.status !== "modified" || source.additions !== source.deletions || source.additions > 8 ||
      !/^client\/(components|screens)\/[A-Za-z0-9_/-]+\.tsx$/.test(source.filename) ||
      /admin|auth|account|consent|privacy|payment|checkout|ticket|guestlist|book|money|payout|refund|wallet|security|permission|login|signup|password|terms|billing|stripe|delete|transfer|price|order/i.test(source.filename)) return "major";
  for (const f of files) {
    if (!f.patch || !Number.isSafeInteger(f.additions) || f.additions < 1 ||
        f.patch.split("\n").filter(l=>l.startsWith("+")).length !== f.additions ||
        f.patch.split("\n").filter(l=>l.startsWith("-")).length !== f.deletions) return "major";
  }
  const added = test.patch!.split("\n").filter(l=>l.startsWith("+")).join("\n");
  if (!added.includes("node:test") || !added.includes("node:assert/strict") || !/\bassert\./.test(added) ||
      !added.includes("../"+source.filename.slice(0,-4)) ||
      /\b(?:process|eval|Function|globalThis|fetch|require|WebSocket|import\s*\()|node:(?!test|assert)/.test(added)) return "major";
  const lines = source.patch!.split("\n").filter(l=>/^[+-]/.test(l));
  for (const line of lines) {
    const text = line.slice(1).trim();
    if (!/^<Text>[\p{L} ,.¡!¿?…'’–-]{1,110}<\/Text>$/u.test(text) ||
        /price|free|paid|refund|pago|gratis|delete|agree|consent|terms|allow|password|sign in|confirm|approved|verified|guarantee/i.test(text)) return "major";
  }
  return "simple";
}

export function evaluateKongRelease(input: Evidence): ReleaseDecision {
  const p = input.proof;
  const decision: ReleaseDecision = {
    classification: classifyKongChange(input.key,input.files), state:"hold", reason:"source_mismatch",
    reviewed:false, headSha:input.head, baseSha:input.approvedBase, prNumber:input.prNumber,
    automaticApproval:false, deployment:"unavailable", notification:"disabled", observedAt:input.now,
  };
  if (!input.linked || !sha.test(input.head) || !sha.test(input.approvedBase) || !input.files.length ||
      input.files.length !== input.changedFiles || p.repository !== repo || p.headSha !== input.head || p.merged ||
      !Number.isSafeInteger(input.prNumber) || input.prNumber <= 0 || !Number.isSafeInteger(input.now) ||
      !Number.isSafeInteger(p.observedAt) || input.now-p.observedAt < 0 || input.now-p.observedAt > 120000) return decision;
  if (!p.deploymentReady || p.deployedSha !== input.approvedBase || input.liveBase !== input.approvedBase ||
      input.parent !== input.approvedBase) return {...decision,reason:"production_base_changed"};
  if (!p.maker || !p.checker || p.checker.toLowerCase()===p.maker.toLowerCase() || p.checkerHeadSha !== input.head)
    return {...decision,reason:"independent_review_required"};
  if (!p.checksPassed || (!p.cloudChecked && (!input.checks.every(c=>c.head_sha===input.head && c.status==="completed" && c.conclusion==="success") ||
      !input.checks.some(c=>c.app?.slug==="github-actions" && c.name==="Production build"))))
    return {...decision,reason:"tested_build_required"};
  const personQa=!!input.qaReviewer && input.qaReviewer.toLowerCase()!==p.maker.toLowerCase();
  // Another AI may take the person's place. Its receipt is signed for this exact head; it
  // never gives a standing approval: the owner always decides, whatever the size of the change.
  if (!personQa && p.autoReviewed!==true) return {...decision,reason:"independent_app_qa_required"};
  decision.reviewed=true;
  if (!personQa) return {...decision,autoReviewed:true,state:"needs_approval",reason:"robert_approval_required"};
  if (decision.classification === "major") return {...decision,state:"needs_approval",reason:"robert_approval_required"};
  if (input.draft) return {...decision,reason:"draft_pr"};
  // Standing permission covers only verified simple fixes. There's no reviewed
  // publisher capable of deploying an exact SHA. Never merge as a substitute.
  return {...decision,automaticApproval:true,reason:"exact_revision_deployment_unavailable"};
}

type Delivery = (message:string,tag:string)=>Promise<boolean>;
type Hold = (prNumber:number,since:number)=>boolean;
/** `reviewedAt`: when this exact version was first seen as reviewed. */
type Saved = ReleaseDecision & {claim?:string; lastAttempt?:number; reviewedAt?:number};
const namespace = (owner:string,key:string) => JSON.stringify(["kong-release-review-v1",owner,key]);

export async function recordKongRelease(store: Pick<RepairStore,"transact">, owner:string, key:string,
  decision:ReleaseDecision, files:Change[], deliver?:Delivery, hold?:Hold):Promise<ReleaseDecision> {
  const id=namespace(owner,key), claim=randomUUID();
  const recorded:Saved = JSON.parse(await store.transact(id,async raw=>{
    const previous:Saved | null = raw ? JSON.parse(raw) : null;
    if (previous && previous.observedAt>decision.observedAt) return raw!;
    const same = previous && previous.headSha===decision.headSha && previous.prNumber===decision.prNumber &&
      previous.baseSha===decision.baseSha;
    const next:Saved={...decision};
    if (same && previous) {
      next.notification=previous.notification;
      next.lastAttempt=previous.lastAttempt;
      next.claim=previous.claim;
    }
    if (decision.reviewed) next.reviewedAt=(same && previous?.reviewed && previous.reviewedAt) || decision.observedAt;
    if (deliver && decision.reviewed && !hold?.(decision.prNumber,next.reviewedAt!) && (decision.state==="needs_approval" || decision.automaticApproval) &&
        (next.notification==="disabled" || (next.notification==="unavailable" && decision.observedAt-(next.lastAttempt||0)>=3600000))) {
      next.notification="sending"; next.claim=claim; next.lastAttempt=decision.observedAt;
    }
    return JSON.stringify(next);
  }));
  if (recorded.claim!==claim) return recorded;
  const names=files.map(f=>f.filename).filter(name=>/^(client|server|shared|tests)\/[\w./-]{1,110}$/.test(name) &&
    !/secret|credential|token|password|\.env/i.test(name)).slice(0,5);
  const message=[
    recorded.automaticApproval ? "KONG · Cambio sencillo verificado. Falta conectar la publicación de la versión exacta." :
      "KONG · Robert, se necesita tu aprobación por el alcance del cambio.",
    "https://github.com/"+repo+"/pull/"+recorded.prNumber,
    "Versión revisada "+recorded.headSha+" · base "+recorded.baseSha,
    files.length+" archivos modificados. "+names.join(", "),
    recorded.autoReviewed ? "Compilación y pruebas aprobadas. La revisó otra IA (Claude), no una persona, y nadie la probó a mano." :
      "Compilación y pruebas de producción, revisión independiente y App QA aprobadas para esta versión.",
    "Riesgo: "+(recorded.automaticApproval?"cambio visual limitado.":"requiere revisar el alcance en la solicitud."),
    "No se ha publicado. Para descartarlo, cierra la solicitud sin combinarla.",
  ].join("\n");
  let notification:Notice="unknown";
  try {notification=await deliver!(message,digest(key+recorded.headSha))?"sent":"unavailable";} catch { /* Unknown delivery is never automatically replayed. */ }
  return JSON.parse(await store.transact(id,async raw=>{
    const saved:Saved=JSON.parse(raw!);
    return saved.claim===claim ? JSON.stringify({...saved,notification}) : raw!;
  }));
}

/** A push payload over about 4 KB is rejected whole: cut by bytes and say so. */
export function pushText(message:string,maxBytes=1800) {
  if (Buffer.byteLength(message)<=maxBytes) return message;
  const tail="\n… Sigue en la oficina.";
  let text="",used=Buffer.byteLength(tail);
  for (const char of message) { used+=Buffer.byteLength(char); if (used>maxBytes) break; text+=char; }
  return text+tail;
}
/** The owner channel already configured for KONG: Telegram, else push. */
export async function ownerDelivery(owner:string,message:string,tag:string,title="KONG · Revisión de cambios") {
  const {storage}=await import("./storage");
  const config=await storage.getTelegramConfig(owner);
  const token=process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (config?.enabled && config.chatId && token) {
    const {escapeTelegramHtml,sendTelegramMessageOutcome}=await import("./telegram");
    const outcome=await sendTelegramMessageOutcome(token,config.chatId,escapeTelegramHtml(message));
    if (outcome==="sent") return true;
    // Without a clear answer it might have arrived, so it is never repeated. Refused by Telegram = it certainly did not: the
    // phone notification is tried, and whoever asked may try again later.
    if (outcome==="unknown") throw Error("OWNER_DELIVERY_UNKNOWN");
  }
  const {sendPushNotification}=await import("./push-notifications");
  const push=await sendPushNotification(owner,{title,body:pushText(message),url:"/office",tag});
  if (push.success===0 && push.failed>0) throw Error("OWNER_DELIVERY_UNKNOWN");
  return push.success>0;
}

export async function readKongReleaseDecision(key:string):Promise<ReleaseDecision|null> {
  if (!/^kong-repair:[a-f0-9]{64}$/.test(key)) return null;
  const [{getSystemUserId},{getCouncilStore}]=await Promise.all([import("./user-context"),import("./agent-council-store")]);
  const raw=await (await getCouncilStore()).read(namespace(getSystemUserId(),key));
  if (!raw) return null;
  const {claim,lastAttempt,reviewedAt,...decision}=JSON.parse(raw) as Saved;
  return decision;
}

async function review(entry:RepairEntry,ownerId:string,store:RepairStore,deliver?:Delivery,hold?:Hold) {
  const [{getGitHubClient},{readProof}]=await Promise.all([import("./github-client"),import("./kong-repair-runtime")]);
  const github=await getGitHubClient(), [owner,name]=repo.split("/"), branch=kongRepairBranch();
  const prNumber=entry.prNumber!, scope={owner,repo:name}, pull={...scope,pull_number:prNumber};
  const before=(await github.pulls.get(pull)).data;
  const head=before.head.sha, base=entry.approvedBaseSha!;
  const [proof,files,checks,reviews,commit]=await Promise.all([
    readProof(entry,prNumber),
    github.paginate(github.pulls.listFiles,{...pull,per_page:100}),
    github.paginate(github.checks.listForRef,{...scope,ref:head,filter:"latest",per_page:100}),
    github.paginate(github.pulls.listReviews,{...pull,per_page:100}),
    github.git.getCommit({...scope,commit_sha:head}),
  ]);
  const [latest,ref]=await Promise.all([github.pulls.get(pull),github.git.getRef({...scope,ref:"heads/"+branch})]);
  const pr=latest.data;
  const authorized=new Set((process.env.KONG_REPAIR_REVIEW_ACTORS||"").split(",").map(s=>s.trim().toLowerCase()).filter(Boolean));
  const byActor=new Map<string,typeof reviews[number]>();
  for (const item of standingReviews(reviews)) byActor.set(item.user?.login?.toLowerCase()||"",item);
  // A GitHub review, not an issue comment or a substring like "not passed".
  // The signer attests to the new regression and all five required QA scouts.
  const qaReviewer=[...byActor.entries()].find(([login,item])=>authorized.has(login) &&
    ["OWNER","MEMBER","COLLABORATOR"].includes(item.author_association||"") &&
    item.state==="APPROVED" && item.commit_id===head &&
    item.body?.trim()==="KONG APP QA PASS "+head+" "+base+" regression routes links api errors improvements")?.[0] || null;
  const linked=pr.state==="open" && !pr.merged && pr.head.sha===head && before.base.sha===base && pr.base.sha===base &&
    pr.base.ref===branch && pr.base.repo.full_name===repo && pr.head.repo?.full_name===repo && pr.base.repo.private &&
    pr.head.ref==="codex/kong-cloud-"+entry.key.slice(12) && commit.data.sha===head &&
    !!entry.sourceDigest && !!pr.body?.includes("KONG repair source digest: "+entry.sourceDigest) &&
    !!pr.body?.includes("KONG repair key: "+entry.key) && (!entry.maker?.headSha || entry.maker.headSha===head);
  const decision=evaluateKongRelease({key:entry.key,prNumber,head,approvedBase:base,linked,liveBase:ref.data.object.sha,
    parent:commit.data.parents.length===1?commit.data.parents[0].sha:"",draft:pr.draft!==false,changedFiles:pr.changed_files,
    files,checks,qaReviewer,proof,now:Date.now()});
  return recordKongRelease(store,ownerId,entry.key,decision,files,deliver,hold);
}

/** One summary a night: a reviewed repair waits for the report that names it. Unreadable = it is told on its own. */
export async function readNightlyHold(store:Pick<RepairStore,"read">,owner:string,now:number):Promise<(prNumber:number,since:number)=>boolean> {
  try {
    const [{kongTechNamespace},{parseKongTechState,kongNightlyHolds}]=await Promise.all([import("./kong-tech-team"),import("@shared/kong-tech-team")]);
    const state=parseKongTechState(await store.read(kongTechNamespace(owner)));
    return (prNumber,since)=>kongNightlyHolds(state,prNumber,since,now);
  } catch {return ()=>false;}
}

// Invoked only by the explicit cloud job. GET/status/verification code paths
// never enqueue alerts or alter a PR, a repository, or a deployment.
export async function runKongReleaseWorker() {
  if (process.env.KONG_CLOUD_WORKER_ENABLED!=="true" || process.env.KONG_CLOUD_RELEASE_REVIEW_ENABLED!=="true")
    return {enabled:false,decisions:[]};
  const [{getSystemUserId},{getCouncilStore},{getKongRepairBridge}]=await Promise.all([
    import("./user-context"),import("./agent-council-store"),import("./kong-repair-runtime")]);
  kongRepairBranch();
  const owner=getSystemUserId();
  await (await import("./kong-release-owner")).checkKongReleaseOwner(owner);
  const bridge=await getKongRepairBridge();
  if (!bridge) throw Error("KONG_RELEASE_BRIDGE_REQUIRED");
  const store=await getCouncilStore();
  const deliver:Delivery|undefined=process.env.KONG_CLOUD_OWNER_NOTIFICATIONS_ENABLED==="true"
    ? (message,tag)=>ownerDelivery(owner,message,tag):undefined;
  const hold=await readNightlyHold(store,owner,Date.now());
  const candidates=(await bridge.view()).entries.filter(entry=>entry.prNumber && entry.issueUrl && entry.approvedBaseSha &&
    /^kong-repair:[a-f0-9]{64}$/.test(entry.key) && entry.status.startsWith("awaiting_"));
  const decisions=[];
  // Rotate eligible work so an old held PR cannot starve later reviews.
  const start=(Math.floor(Date.now()/1800000)*5)%Math.max(1,candidates.length);
  for (const entry of [...candidates.slice(start),...candidates.slice(0,start)].slice(0,5)) {
    try {
      const {prNumber,state,reason,classification,notification}=await review(entry,owner,store,deliver,hold);
      decisions.push({prNumber,state,reason,classification,notification});
    } catch {decisions.push({prNumber:entry.prNumber,state:"hold",reason:"release_evidence_unavailable"});}
  }
  return {enabled:true,decisions};
}
