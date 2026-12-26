import test from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {createPortfolioMetricool,DESTINATIONS,destinationKey,confirmedNonPublishingDraft} from '../script/clippers-portfolio-metricool.mjs';
import {matchDerivativeBaseline} from '../shared/clippers-derivative-baseline.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
function offline() {
  let calls = 0;
  const deny = () => { calls++; throw Error('unexpected transport'); };
  assert.throws(() => createPortfolioMetricool({
    token:'fixture-token',userId:'1',env:{CLIPPERS_RUNTIME:'cloud'},fetcher:deny,
  }), /^Error: METRICOOL_DISABLED$/);
  assert.equal(calls,0);
}
const rows = DESTINATIONS.map((d,i)=>({
  id:String(i+1), uuid:'uuid-'+i, destinationKey:destinationKey(d),
  scheduledAt:'2026-11-23T16:00:00.000Z', mediaUrl:'https://fixture.invalid/'+i, caption:'Caption '+i,
}));
const baseline = {rows:rows.map(({caption,...r})=>({...r, captionSha256:sha(caption),sourceId:r.uuid,
  mediaSha256:sha(r.mediaUrl), segment:{key:r.uuid,start:0}}))};

test('revoked or stale sources cannot acquire a provider client or issue even an identity request',()=>{
  offline();
  for (const change of [{caption:'edited'}, {scheduledAt:'2026-11-23T17:00:00.000Z'}, {mediaUrl:'other'}]) {
    assert.throws(()=>matchDerivativeBaseline(baseline,[{...rows[0],...change}, ...rows.slice(1)]), /unmapped_or_changed/);
  }
});
test('incomplete, duplicate and unknown calendar mappings cannot release existing reservations',()=>{
  offline();
  assert.throws(()=>matchDerivativeBaseline(baseline,rows.slice(1)),/missing_receipt/);
  assert.throws(()=>matchDerivativeBaseline(baseline,[...rows,rows[0]]),/unmapped_or_changed/);
  assert.throws(()=>matchDerivativeBaseline(baseline,[...rows,{...rows[0],destinationKey:'unknown'}]),/unmapped_or_changed/);
  assert.throws(()=>matchDerivativeBaseline(baseline,{rows,next:'more'}),/unverified/);
});
test('without a create request, mapped TikTok and Facebook reservations remain independent',()=>{
  offline();
  const entries=matchDerivativeBaseline(baseline,rows);
  assert.equal(entries.length,5);
  assert.ok(entries.some(r=>r.destinationKey==='6591612:tiktok:news305miami'));
  assert.ok(entries.some(r=>r.destinationKey==='6591612:facebook:1193011863901514'));
});
test('commercial flags cannot turn a paid scheduled post into a safe local draft',()=>{
  offline();
  for(const flag of [undefined,false,true]){
    const row={draft:false,autoPublish:true,providers:[{network:'tiktok',status:'scheduled'}],tiktokData:{commercialContentThirdParty:flag}};
    assert.equal(confirmedNonPublishingDraft(row,'tiktok'),false);
    assert.equal(confirmedNonPublishingDraft({...row,draft:true,autoPublish:false},'tiktok'),true);
    assert.equal(confirmedNonPublishingDraft({...row,draft:true,autoPublish:false,publicUrl:'https://fixture.invalid'},'tiktok'),false);
  }
});
test('review proof requires exact UUID, destination and media identity without a reconciliation call',()=>{
  offline();
  assert.throws(()=>matchDerivativeBaseline(baseline,[{...rows[0],uuid:'wrong'},...rows.slice(1)]),/unmapped_or_changed/);
  const entries=matchDerivativeBaseline(baseline,rows);
  for(const [i,entry] of entries.entries()){
    assert.equal(entry.metricoolUuid,rows[i].uuid);
    assert.equal(entry.destinationKey,rows[i].destinationKey);
    assert.equal(entry.mediaSha256,baseline.rows[i].mediaSha256);
  }
});
