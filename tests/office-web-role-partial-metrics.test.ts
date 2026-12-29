import test from "node:test";
import assert from "node:assert/strict";
import {prepareOfficeSourceDocument,type OfficeSourceDocumentSet,type StoredOfficeSourceEntry} from "../server/office-source-documents";
import {readWebRoleSources,validateWebRoleSource} from "../server/office-web-role-sources";
import {sourceDigest} from "../server/office-role-snapshots";

const now=Date.parse("2026-11-12T12:00:00Z"),at=new Date(now-3600000).toISOString();
const pool={query:async(sql:string,args?:unknown[])=>({rows:sql.includes("FROM users")?[{id:args![0]}]:[]})};
function entry(kind:StoredOfficeSourceEntry["kind"],raw:unknown,key=""):StoredOfficeSourceEntry{const p=prepareOfficeSourceDocument(kind,raw,{owner:"owner",key});return {kind,key,status:p.status,document:p.document,oversized:false};}

test("engagement a platform does not report stays absent and never blocks the export of every role",async()=>{
 // Cloud Clippers stores unreported engagement as absent (never 0). One such record used to make the
 // whole web source read throw SOURCE_ROW_INVALID, which stopped the export for all seven roles.
 const stored=entry("clip_metrics",{generatedAt:at,records:[{id:"r1",accountId:"a1",clipId:"c1",publishedAt:at,views:11,likes:2},{id:"r2",accountId:"a1",clipId:"c2",publishedAt:at,views:9,likes:1,comments:0,shares:0,saves:0}]});
 assert.equal(stored.status,"present");
 const set:OfficeSourceDocumentSet={singletons:{clip_metrics:stored},reports:[],reportTotal:0};
 const sources=await readWebRoleSources({pool,owner:"owner",configuredOwner:"owner",root:"/nonexistent-office-root",files:false,now,sourceDocuments:async()=>set});
 assert.equal(sources.length,7);
 const clippers=sources.find(s=>s.role==="clippers")!;
 assert.deepEqual(clippers.rows.filter(r=>r.kind==="clip_metric").map(r=>r.metrics),[{views:11,likes:2},{views:9,likes:1,comments:0,shares:0,saves:0}]);
 assert.equal(validateWebRoleSource(clippers,"owner").role,"clippers");
 // Still strict: a metric that does not belong to a clip metric row is refused, and so is a row with none.
 const resign=(rows:typeof clippers.rows)=>{const {sourceDigest:_ignored,...body}={...clippers,rows};return {...body,sourceDigest:sourceDigest(body)};};
 const metricRow=clippers.rows.find(r=>r.kind==="clip_metric")!,others=clippers.rows.filter(r=>r!==metricRow);
 assert.throws(()=>validateWebRoleSource(resign([...others,{...metricRow,metrics:{views:11,orders:3}}]),"owner"),/capability mismatch/);
 assert.throws(()=>validateWebRoleSource(resign([...others,{...metricRow,metrics:{}}]),"owner"),/capability mismatch/);
});
