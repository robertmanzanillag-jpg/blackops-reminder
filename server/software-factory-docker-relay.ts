import {createHmac, randomUUID, timingSafeEqual} from 'node:crypto';
import type {Express} from 'express';
import {setTimeout as pause} from 'node:timers/promises';
import {createAsistenteFactoryDockerChecks, FACTORY_ASISTENTE_BROWSER_IMAGE, FACTORY_ASISTENTE_NODE_IMAGE} from './software-factory-asistente-docker';
import {createDockerFactoryRunner} from './software-factory-builder';
import {createFactoryAsistenteGitHubClient} from './software-factory-github-client';
import {createReplitAsistenteGitHubTransport} from './software-factory-github-transport';

type Checks=ReturnType<typeof createAsistenteFactoryDockerChecks>;
const route='/api/internal/factory/docker-v1';
const branch='codex/replit-factory-20261213';
const repo='robertmanzanillag-jpg/blackops-reminder';
const sha=/^[a-f0-9]{40}$/;
const maxAge=30000;
const keyOk=(key:string)=>/^[0-9a-f]{64}$/.test(key);
function mac(key:string,context:string,body:unknown){
 return createHmac('sha256',Buffer.from(key,'hex')).update('factory-v1:'+context+':'+JSON.stringify(body)).digest('hex');
}
function valid(expected:string,actual:unknown){return typeof actual==='string'&&keyOk(actual)&&timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(actual,'hex'));}
function paths(xs:unknown):xs is string[]{return Array.isArray(xs)&&xs.length<=6&&xs.every(s=>typeof s==='string'&&s.length<240&&/^tests\/[a-zA-Z0-9_./-]+\.(?:test|spec)\.[cm]?[jt]sx?$/.test(s)&&!s.includes('..'));}
const checks=()=>createAsistenteFactoryDockerChecks({nodeRunner:createDockerFactoryRunner({image:FACTORY_ASISTENTE_NODE_IMAGE,timeoutMs:300000}),browserRunner:createDockerFactoryRunner({image:FACTORY_ASISTENTE_BROWSER_IMAGE,timeoutMs:300000,shmSize:'256m'})});
type Payload={kind:string;baseSha?:string;testPaths?:string[];candidate?:Parameters<Checks['verifyCandidate']>[0]['candidate'];tests?:Parameters<Checks['simulateCandidate']>[0]['tests'];job?:string};
async function isolated(p:Payload){
 const local=checks();const signal=AbortSignal.timeout(480000);
 if(p.kind==='preflight')return local.preflight(signal);
 const request=await createReplitAsistenteGitHubTransport();
 const client=createFactoryAsistenteGitHubClient({baseBranch:branch,allowDispatch:false,writePaths:[],request:(u,i)=>{if((i.method||'GET')!=='GET')throw Error('READ_ONLY');return request(u,{...i,signal:AbortSignal.any([signal,...(i.signal?[i.signal]:[])])});}});
  // Git objects are immutable. Only use an exact blob requested by the verified tree.
 const {execFile}=await import('node:child_process');const {promisify}=await import('node:util');
 const {createHash}=await import('node:crypto');const readBlob=client.git.getBlob;
 client.git.getBlob=async input=>{
   signal.throwIfAborted();
   if(input.owner!=='robertmanzanillag-jpg'||input.repo!=='blackops-reminder'||!sha.test(input.file_sha))throw Error('INVALID_BLOB');
   try{
    const {stdout:b}=await promisify(execFile)('git',['--no-replace-objects','cat-file','blob',input.file_sha],{encoding:'buffer',signal,maxBuffer:4194304,timeout:3000,env:{PATH:process.env.PATH,GIT_NO_LAZY_FETCH:'1'}});
    const id=createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
    if(id===input.file_sha)return {data:{sha:id,encoding:'base64' as const,size:b.length,content:b.toString('base64')}};
   }catch{signal.throwIfAborted()}
   return readBlob(input);
 };
 const ref=(await client.git.getRef({owner:'robertmanzanillag-jpg',repo:'blackops-reminder',ref:'heads/'+branch})).data;
 const baseSha=ref.object.sha;
 if(!sha.test(baseSha)||ref.ref!=='refs/heads/'+branch)throw Error('INVALID_BASE');
 if(p.kind==='base'&&p.baseSha===baseSha&&paths(p.testPaths))return local.verifyBaseFingerprint({client,baseSha,testPaths:p.testPaths,signal});
 const c=p.candidate;
 if(!c||c.repository!==repo||c.baseSha!==baseSha||!sha.test(c.headSha)||!/^[a-f0-9]{64}$/.test(c.patchSha256)||c.branch!=='factory/'+baseSha+'-'+c.patchSha256)throw Error('INVALID_CANDIDATE');
 const head=(await client.git.getRef({owner:'robertmanzanillag-jpg',repo:'blackops-reminder',ref:'heads/'+c.branch})).data;
 if(head.object.sha!==c.headSha||head.ref!=='refs/heads/'+c.branch)throw Error('STALE_CANDIDATE');
 if(p.kind==='verify'&&paths(p.testPaths)&&p.testPaths.length)return local.verifyCandidate({client,candidate:c,testPaths:p.testPaths,signal});
 if(p.kind==='simulate'&&p.tests)return local.simulateCandidate({client,candidate:c,tests:p.tests,projectId:'asistente',signal,now:()=>new Date()});
 throw Error('INVALID_OPERATION');
}
export function registerDevelopmentDocker(app:Express,key:string){
 if(process.env.NODE_ENV==='production'||process.env.REPLIT_DEPLOYMENT==='1'||!keyOk(key))throw Error('RELAY_DISABLED');
 const seen=new Map<string,number>();const jobs=new Map<string,{expires:number;result:unknown}>();let busy=false;
 app.post(route,(req,res)=>{
  const msg=req.body?.message;const now=Date.now();res.setHeader('Cache-Control','no-store');
  if(!msg||!Number.isSafeInteger(msg.at)||Math.abs(now-msg.at)>maxAge||typeof msg.id!=='string'||!msg.payload||JSON.stringify(msg).length>32768||!valid(mac(key,'request',msg),req.body.signature))return res.sendStatus(403);
  for(const [id,until] of seen)if(until<now)seen.delete(id);
  for(const [id,j] of jobs)if(j.expires<now)jobs.delete(id);
  if(seen.has(msg.id)||seen.size>=1000)return res.sendStatus(409);
  seen.set(msg.id,now+2*maxAge);
  const send=(result:unknown)=>res.json({result,signature:mac(key,'reply:'+msg.id,result)});
  const p:Payload=msg.payload;
  if(p.kind==='poll')return send(jobs.get(p.job||'')?.result??{error:'JOB_EXPIRED'});
  if(busy||jobs.size>=64)return send({error:'BUSY'});
  const id=randomUUID();busy=true;
  const job={expires:now+1200000,result:{job:id} as unknown};jobs.set(id,job);
  void isolated(p).then(data=>{job.result={data};}).catch(e=>{job.result={error:/^(FACTORY_|ISOLATED_)[A-Z_]{1,90}$/.test(e?.message)?e.message:'ISOLATED_CHECK_FAILED'};}).finally(()=>{busy=false;});
  return send(job.result);
 });
}
export function replitDockerRelay(origin:string,key:string):Checks{
 if(!/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.replit\.dev$/.test(origin)||!keyOk(key))throw Error('ISOLATED_RUNNER_UNAVAILABLE');
 async function call<T>(payload:Payload,signal:AbortSignal):Promise<T>{
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(495000)]);
  for(;;){
   const message={id:randomUUID(),at:Date.now(),payload};
   const response=await fetch(origin+route,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({message,signature:mac(key,'request',message)}),signal:AbortSignal.any([deadline,AbortSignal.timeout(12000)])});
   if(!response.ok)throw Error('ISOLATED_RUNNER_UNAVAILABLE');
   const {result,signature}=await response.json();
   if(!valid(mac(key,'reply:'+message.id,result),signature))throw Error('ISOLATED_RUNNER_UNAVAILABLE');
   if(result.error)throw Error(/^(?:FACTORY_|ISOLATED_)[A-Z_]+$/.test(result.error)?result.error:'ISOLATED_RUNNER_UNAVAILABLE');
   if(!result.job){if(!result.data)throw Error('ISOLATED_CHECK_FAILED');return result.data as T;}
   payload={kind:'poll',job:result.job};await pause(1250,undefined,{signal:deadline});
  }
 }
 return {preflight:signal=>call({kind:'preflight'},signal),verifyBaseFingerprint:i=>call({kind:'base',baseSha:i.baseSha,testPaths:[...i.testPaths]},i.signal),verifyCandidate:i=>call({kind:'verify',candidate:i.candidate,testPaths:[...i.testPaths]},i.signal),simulateCandidate:i=>call({kind:'simulate',candidate:i.candidate,tests:i.tests},i.signal)};
}
