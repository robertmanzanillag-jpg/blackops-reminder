import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {runCloudPublisher} from '../script/clippers-streamer-cloud-worker.mjs';
import {renderReceipts, renderFingerprint} from '../script/clippers-render-receipts.mjs';
import {fixtureGrants} from './helpers/clippers-source-authorization-fixture.mjs';
import {buildCreditCaption} from '../shared/clippers-streamer-policy.mjs';
import {STREAMER_STATE_NAMESPACE} from '../script/clippers-streamer-discovery.mjs';

const NOW = Date.parse('2026-11-19T14:00:00Z');
function clip(id,score) {
  const base={platform:'twitch',handle:'thegrefg',sourceUrl:'https://clips.twitch.tv/'+id,title:'Locura de '+id};
  return {...base,id:'twitch-clip:'+id,kind:'clip',creatorKey:'twitch:100',durationSec:30,language:'es',score,
    publishedAt:new Date(NOW-7200000).toISOString(),clipPolicy:{status:'allowed_unless_prohibited'},
    download:{mode:'needs_local_download'},approval:{status:'approved',pendingActionId:'pa-'+id},caption:buildCreditCaption(base)};
}
function simulation(t,candidates,ephemeral=false) {
  const deny=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected side effect');});
  const copy=t.mock.method(fs,'copyFile',async()=>{});
  t.mock.method(fs,'mkdir',async()=>{});
  t.mock.method(fs,'rename',async()=>{});
  t.mock.method(fs,'rm',deny);
  syncBuiltinESMExports();
  t.after(()=>{const calls=deny.mock.callCount(); t.mock.restoreAll();syncBuiltinESMExports();assert.equal(calls,0);});
  const owner='fixture';
  const state={version:1,candidates,takedowns:[],signals:[],sourceAuthorizations:fixtureGrants(candidates,NOW),
    creators:{'twitch:100':{key:'twitch:100',handle:'thegrefg',platform:'twitch',policy:{status:'allowed_unless_prohibited',source:'channel_description_checked'}}}};
  const values=new Map(), statuses=new Map(candidates.map(c=>[c.approval.pendingActionId,'approved']));
  let tail=Promise.resolve();
  const store={
    read:async key=>key===STREAMER_STATE_NAMESPACE(owner)?JSON.stringify(state):values.get(key)??null,
    transact(key,change){
      assert.equal(key,(ephemeral?'clippers-render-previews:v1:':'clippers-render-receipts:v1:')+owner);
      const next=tail.then(async()=>{const data=await change(values.get(key)??null);values.set(key,data);return data;});
      tail=next.catch(()=>{});return next;
    }
  };
  const downloads=[];
  const args={env:{CLIPPERS_STREAMER_CLOUD_RENDER_ENABLED:'true',CLIPPERS_STREAMER_LANES_ENABLED:'false',CLIPPERS_STREAMER_CLOUD_CLIPS_PER_RUN:'1'},
    owner,store,now:NOW,clock:()=>NOW,makeDir:async()=>null,outputDir:'/virtual',fetch:deny,
    approvals:{statuses:async()=>new Map(statuses),markExecuted:deny,autoApprove:deny,insertAutoApproved:deny},
    download:async({candidate})=>{downloads.push(candidate.id);return {file:'mock',cut:{duration:30}};},
    render:async()=>({file:'mock',sha256:'b'.repeat(64),durationSec:30})};
  const history=attempt=>renderReceipts({store,owner,attempt,ephemeral,clock:()=>NOW});
  async function run(attempt,opts={},success=true){
    const receipts=history(attempt);
    const {report}=await runCloudPublisher({...args,...opts,receipts});
    await receipts.finish(success);
    assert.equal(report.counts.scheduled,0);
    return report;
  }
  return {run,downloads,copy,state,statuses,values,history,args};
}

test('new cycles skip completed work before quota, leaving pending approvals and publication history untouched',async t=>{
  const sim=simulation(t,[clip('pending',30),clip('first',20),clip('second',10)]);
  const before=structuredClone(sim.state);
  sim.statuses.set('pa-pending','pending');
  assert.equal((await sim.run('1')).counts.rendered,1);
  assert.equal((await sim.run('2')).counts.renderDuplicates,1);
  assert.equal((await sim.run('3')).counts.rendered,0);
  assert.deepEqual(sim.downloads,['twitch-clip:first','twitch-clip:second']);
  assert.deepEqual(sim.state,before);
  sim.statuses.set('pa-pending','approved');
  assert.equal((await sim.run('4')).counts.rendered,1);
  assert.equal(sim.downloads.at(-1),'twitch-clip:pending');
  assert.equal((await sim.run('5')).counts.rendered,0);
  assert.deepEqual(sim.state,before);
  assert.doesNotMatch([...sim.values.values()].join(''),/twitch|pending|pa-|https|thegrefg/);
});

test('failed render, copy or artifact upload does not prevent retry',async t=>{
  const sim=simulation(t,[clip('retry',1)]);
  const fail=async()=>{throw Error('simulated_failure');};
  assert.equal((await sim.run('1',{render:fail})).counts.failed,1);
  sim.copy.mock.mockImplementationOnce(fail);
  assert.equal((await sim.run('2')).counts.failed,1);
  assert.equal((await sim.run('3',{},false)).counts.rendered,1);
  assert.equal((await sim.run('4')).counts.rendered,1);
  assert.equal((await sim.run('5')).counts.rendered,0);
  assert.equal(sim.downloads.length,4);
});

test('concurrent attempts cannot render the same clip or release another reservation',async t=>{
  const sim=simulation(t,[clip('parallel',1)]);
  const runs=await Promise.all([sim.run('first'),sim.run('second')]);
  assert.equal(runs.reduce((n,r)=>n+r.counts.rendered,0),1);
  assert.equal(sim.downloads.length,1);
  assert.equal((await sim.run('third')).counts.rendered,0);
});

test('score and views do not invalidate the result, but an edit or new approval does', async t=>{
  const a=clip('revision',1), sim=simulation(t,[a]);
  await sim.run('initial');
  a.views=1234;a.score=9;
  assert.equal((await sim.run('rank')).counts.rendered,0);
  a.title='Nuevo título';
  assert.equal((await sim.run('edit')).counts.rendered,1);
  a.approval.pendingActionId='pa-new';
  sim.statuses.set('pa-new','pending');
  assert.equal((await sim.run('wait')).counts.rendered,0);
  sim.statuses.set('pa-new','approved');
  assert.equal((await sim.run('approved')).counts.rendered,1);
});

test('abandoned reservations expire, stale completion cannot replace the next run',async t=>{
  const a=clip('lease',1),sim=simulation(t,[a]);
  const id=renderFingerprint(a,{clipSeconds:45,lanesEnabled:false},false);
  let now=NOW;
  const history=attempt=>renderReceipts({store:sim.args.store,owner:sim.args.owner,attempt,clock:()=>now});
  const first=history('A'),second=history('B');
  assert.equal(await first.claim(id),true);
  assert.equal(await second.claim(id),false);
  now+=41*60000;
  assert.equal(await second.claim(id),true);
  await assert.rejects(first.ready(id),/LEASE_LOST/);
  await first.finish(false);
  await second.ready(id);
  assert.equal(await second.finish(true),1);
  assert.equal(await second.finish(true),0);
  now+=7*86400000;
  assert.equal(await first.claim(id),false);
  now+=2*86400000;
  assert.equal(await first.claim(id),true);
});

test('read-only preview and malformed history cannot create receipts',async t=>{
  const sim=simulation(t,[clip('preview',1)]);
  await runCloudPublisher(sim.args);
  assert.equal(sim.values.size,0);
  const broken='{"version":2,"entries":{}}';
  sim.values.set('clippers-render-receipts:v1:fixture',broken);
  await assert.rejects(sim.run('invalid'),/RENDER_HISTORY_INVALID/);
  assert.equal(sim.downloads.length,1);
  assert.equal([...sim.values.values()][0],broken);
});

test('workflow confirms only after successful rendering and private artifact retention',async()=>{
  const y=await fs.readFile(new URL('../.github/workflows/clippers-streamers-publish.yml',import.meta.url),'utf8');
  assert.equal(y.match(/--track-renders/g)?.length,2);
  assert.ok(y.indexOf('id: review_media')<y.indexOf('--finish-renders'));
  assert.match(y,/steps.render_clips.outcome == 'success' && .*steps.review_media.outcome == 'success' && steps.review_media.outputs.artifact-id != ''/);
});

test('withdrawal during render discards output without delaying another eligible clip', async t=>{
  const sim=simulation(t,[clip('withdraw',20),clip('next',10)]);
  const report=await sim.run('first',{render:async()=>{
    sim.statuses.set('pa-withdraw','rejected');
    return sim.args.render();
  }});
  assert.ok(report.heldReasons.includes('render_approval_or_source_changed'));
  assert.equal(report.counts.rendered,1);
  assert.equal(sim.copy.mock.callCount(),1);
  assert.deepEqual(sim.downloads,['twitch-clip:withdraw','twitch-clip:next']);
  sim.statuses.set('pa-withdraw','approved');
  assert.equal((await sim.run('retry')).counts.rendered,1);
  assert.equal(sim.downloads.at(-1),'twitch-clip:withdraw');
});

test('renaming failure leaves no final receipt and does not take the next clip’s slot',async t=>{
  const sim=simulation(t,[clip('rename',20),clip('next',10)]);
  fs.rename.mock.mockImplementationOnce(async()=>{throw Error('rename_failed');});
  const result=await sim.run('first');
  assert.equal(result.counts.failed,1);
  assert.equal(result.counts.rendered,1);
  for(const call of sim.copy.mock.calls) assert.match(call.arguments[1],/\.mp4\.part$/);
  assert.equal((await sim.run('retry')).counts.rendered,1);
  assert.deepEqual(sim.downloads,['twitch-clip:rename','twitch-clip:next','twitch-clip:rename']);
});

test('private receipt confirmation has no public fallback and the step uses the same run attempt',async()=>{
  const y=await fs.readFile(new URL('../.github/workflows/clippers-streamers-publish.yml',import.meta.url),'utf8');
  assert.doesNotMatch(y,/RENDER_CONFIRMED:.*private == false/);
  assert.match(y,/RENDER_SCOPE: .*github.event.repository.private == true && 'private' \|\| 'preview'/);
  assert.match(y,/PREVIEW_COMPLETED: .*private == false && steps.render_clips.outcome == 'success'/);
  const invocations=y.split('\n').filter(line=>line.includes('--dry-run-output'));
  assert.equal(invocations.length,2);
  assert.ok(invocations.every(line=>line.includes('--track-renders')));
  assert.equal(invocations.filter(line=>line.includes('--respect-interval')).length,1);
});

test('automatic preview deduplication cannot suppress a private render for the same owner and approval',async()=>{
  const values=new Map();
  const store={read:async k=>values.get(k)??null,transact:async(k,f)=>values.set(k,await f(values.get(k)??null))};
  const id=renderFingerprint(clip('scope',1),{clipSeconds:45,lanesEnabled:false},false);
  const receipt=(attempt,ephemeral,owner='fixture')=>renderReceipts({owner,store,attempt,ephemeral,clock:()=>NOW});
  const preview=receipt('first',true);
  assert.ok(await preview.claim(id));
  await preview.ready(id);
  await preview.finish(true);
  assert.equal(await receipt('next',true).claim(id),false);
  assert.equal(await receipt('next',true,'another-owner').claim(id),true);
  assert.equal(await receipt('next',false).claim(id),true);
});

// These are the original approvalRow, postItem and markExecuted shapes. The
// query boundary is in memory and the previous approver is never invoked.
import {cloudPublishConfig,createApprovalLedger,postItem} from '../script/clippers-streamer-cloud-worker.mjs';
import {STREAMER_APPROVAL_ACTION} from '../script/clippers-streamer-discovery.mjs';
import {laneCaption,sourceSegment,streamKeyOf} from '../shared/clippers-account-lanes.mjs';

function historical(sim, candidate, lanes=false) {
  const env={...sim.args.env,CLIPPERS_STREAMER_LANES_ENABLED:String(lanes)};
  const destination=cloudPublishConfig(env).destinations[lanes?2:0];
  const at=new Date(NOW-3600000).toISOString();
  candidate.approval.requestedAt=new Date(NOW-6000000).toISOString();
  const caption=lanes?laneCaption({...candidate,name:candidate.handle,lane:'miami'}):candidate.caption;
  const post=postItem({candidate,destination,caption,scheduledAt:at,hookVariant:'title',
    mediaSha256:'a'.repeat(64),mediaUrl:'https://example.invalid/stc-'+ 'a'.repeat(24)+'.mp4',
    lane:lanes?{lane:'miami',language:'es',draft:true}:null});
  Object.assign(post,{segment:sourceSegment(candidate),streamKey:streamKeyOf(candidate),status:'scheduled',attemptedAt:at,metricoolId:'fixture-only',byteLength:2000});
  const action={id:candidate.approval.pendingActionId,resource_type:'clippers_streamer_candidate',resource_id:candidate.id,
    input:{candidateId:candidate.id,sourceUrl:candidate.sourceUrl,handle:candidate.handle,platform:candidate.platform,
      durationSec:candidate.durationSec,caption:candidate.caption},
    execution_result:{handoff:'clippers_streamer_cloud',posts:[{status:'scheduled',destination:post.destinationKey,
      scheduledAt:at,metricoolId:post.metricoolId}]}};
  sim.statuses.set(action.id,'executed');
  sim.state.cloudPublish={version:1,clips:{},posts:[post],mediaLedger:[]};
  const reads=[];
  const approvals=createApprovalLedger(async(sql,[owner,type,ids])=>{
    assert.match(sql,/^SELECT id, status/);
    assert.match(sql,/WHERE user_id=\$1 AND action_type=\$2 AND id = ANY/);
    assert.doesNotMatch(sql,/\b(UPDATE|DELETE|INSERT)\b/i);
    assert.equal(owner,'fixture'); assert.equal(type,STREAMER_APPROVAL_ACTION);
    reads.push(ids);
    return {rows:ids.map(id=>({...(id===action.id?action:{}),id,status:sim.statuses.get(id)}))};
  });
  return {action,post,reads,options:{env,approvals}};
}

test('verified historical handoff frees the only slot and leaves pending clips and approvals intact',async t=>{
  const old=clip('old',100),sim=simulation(t,[old,clip('waiting',90),clip('next',50)]);
  const {options,reads}=historical(sim,old);
  sim.statuses.set('pa-waiting','pending');
  const before=structuredClone(sim.state);
  const report=await sim.run('first',options);
  assert.equal(report.counts.legacyRenderDuplicates,1);
  assert.equal(report.counts.rendered,1);
  assert.deepEqual(sim.downloads,['twitch-clip:next']);
  assert.equal(reads.length,3); // initial batch, post-download, post-render
  assert.deepEqual(reads.slice(1), [['pa-next'], ['pa-next']]);
  assert.equal(sim.statuses.get('pa-waiting'),'pending');
  sim.statuses.set('pa-waiting','approved');
  await sim.run('second',options);
  assert.deepEqual(sim.downloads,['twitch-clip:next','twitch-clip:waiting']);
  assert.deepEqual(sim.state,before);
  assert.equal(sim.statuses.get('pa-old'),'executed');
  assert.equal((await sim.history('inspect').known()).size,2); // no synthetic backfill
});

test('legacy account lane requires matching creator, language and delivery evidence',async t=>{
  const old=clip('miami',1),sim=simulation(t,[old]);
  const {options,post}=historical(sim,old,true);
  assert.equal((await sim.run('one',options)).counts.legacyRenderDuplicates,1);
  post.language='en';
  assert.equal((await sim.run('two',options)).counts.legacyRenderDuplicates,0);
});

test('unproven, unrelated and ambiguous histories cannot suppress the next eligible render',async t=>{
  for(const edit of [
    ({post})=>{post.streamKey='different';},
    ({post})=>{delete post.segment;},
    ({post})=>{post.segment.key='unrelated';},
    ({post})=>{post.segment.start++;},
    ({post})=>{post.segment.end=0;},
    ({action})=>action.execution_result.posts.push({destination:'other'}),
    ({sim,action})=>sim.statuses.set(action.id,'approved'),
    ({action})=>{action.execution_result=null;},
    ({action})=>{action.execution_result.posts[0].metricoolId='unrelated';},
    ({action})=>{action.input.sourceUrl='https://example.invalid/other';},
    ({action})=>{action.resource_id='another';},
    ({post})=>{post.caption='different';},
    ({post})=>{post.status='verification_pending';},
    ({post})=>{post.mediaSha256='b'.repeat(64);},
    ({post})=>{post.attemptedAt=new Date(NOW+1).toISOString();},
    ({post,sim})=>sim.state.cloudPublish.posts.push({...post}),
    ({old})=>{old.approval.requestedAt=new Date(NOW-100).toISOString();},
    ({old,sim})=>{old.approval.pendingActionId='replacement';sim.statuses.set('replacement','approved');},
    ({old,sim})=>{sim.state.cloudPublish.clips[old.id]={status:'failed',renderSha256:'a'.repeat(64)};},
    ({old,sim})=>{sim.state.cloudPublish.clips[old.id]={status:'deferred',attempts:1};}
  ]) await t.test(String(edit).slice(0,85),async inner=>{
    const old=clip('reconsider',10),sim=simulation(inner,[old]);
    const h=historical(sim,old);
    edit({...h,old,sim});
    const result=await sim.run('run',h.options);
    assert.equal(result.counts.legacyRenderDuplicates,0);
    assert.equal(result.counts.rendered,1);
  });
});

test('historical VOD requires the same stream and exact offset',async t=>{
  const old={...clip('vod',10),vodId:'123',vodOffset:100},sim=simulation(t,[old]);
  const {options}=historical(sim,old);
  assert.equal((await sim.run('initial',options)).counts.legacyRenderDuplicates,1);
  old.vodOffset=101;
  assert.equal((await sim.run('new-cut',options)).counts.rendered,1);
  old.vodId='456';old.vodOffset=100;
  assert.equal((await sim.run('new-stream',options)).counts.rendered,1);
});

function standingGrant(sim, candidate) {
  const grant = sim.state.sourceAuthorizations[candidate.id];
  grant.basis = 'owner_default_policy';
  grant.policy = {version:1};
  grant.review.method = 'standing_policy';
  sim.state.creators[candidate.creatorKey].creatorGroupId = 'fixture-group';
}

test('a standing-policy block does not suppress the next explicitly authorized clip', async t => {
  for (const source of ['environment','state']) for (const key of ['twitch:100','fixture-group']) {
    await t.test(source+' '+key, async t => {
      const blocked = clip('restricted',90), allowed = clip('explicit',10);
      const sim=simulation(t,[blocked,allowed]);
      standingGrant(sim,blocked);
      const env={...sim.args.env};
      if(source==='environment')env.CLIPPERS_AUTO_APPROVE_BLOCKLIST=key;
      else sim.state.cloudPublish={version:1,clips:{},posts:[],autoApproveBlocklist:[{key}]};
      const before=structuredClone(sim.state);
      const result=await sim.run('blocked-default',{env});
      assert.deepEqual(sim.downloads,[allowed.id]);
      assert.equal(result.counts.rendered,1);
      assert.equal(sim.statuses.get('pa-restricted'),'approved');
      assert.deepEqual(sim.state,before);
    });
  }
});
test('changing the blocklist after download or rendering prevents release without consuming approval',async t=>{
  for(const phase of ['download','render'])await t.test(phase,async t=>{
    const candidate=clip('pending-edit',80),sim=simulation(t,[candidate]);
    standingGrant(sim,candidate);
    let renderCalls=0;
    function block(){sim.state.cloudPublish={version:1,clips:{},posts:[],autoApproveBlocklist:[{key:'fixture-group'}]};}
    await sim.run('block-during-'+phase,{
      download:async args=>{if(phase==='download')block();return sim.args.download(args);},
      render:async args=>{renderCalls++;if(phase==='render')block();return sim.args.render(args);},
    });
    assert.equal(renderCalls,phase==='render'?1:0);
    assert.equal(sim.copy.mock.callCount(),0);
    assert.equal(sim.statuses.get('pa-pending-edit'),'approved');
    assert.equal((await sim.history('next').known()).size,0);
  });
});

test('manual and scheduled previews share history but never consume a pending approval',async t=>{
  const sim=simulation(t,[clip('pending',30),clip('finished',20),clip('new',10)],true);
  const before=structuredClone(sim.state);
  sim.statuses.set('pa-pending','pending');
  assert.equal((await sim.run('scheduled',{minIntervalMs:180*60_000})).counts.rendered,1);
  assert.equal((await sim.run('manual')).counts.rendered,1);
  assert.equal((await sim.run('repeat-manual')).counts.rendered,0);
  assert.equal((await sim.run('next-schedule',{minIntervalMs:180*60_000})).counts.rendered,0);
  assert.equal(sim.statuses.get('pa-pending'),'pending');
  sim.statuses.set('pa-pending','approved');
  assert.equal((await sim.run('after-owner-approval')).counts.rendered,1);
  assert.deepEqual(sim.downloads,['twitch-clip:finished','twitch-clip:new','twitch-clip:pending']);
  assert.deepEqual(sim.state,before);
  assert.deepEqual([...sim.values.keys()],['clippers-render-previews:v1:fixture']);
});
