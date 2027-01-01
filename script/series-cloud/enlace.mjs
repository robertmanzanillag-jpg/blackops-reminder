import {createDriveClient,driveCredentials} from '../clippers-drive-workspace.mjs'
import {createPgCouncilStore} from '../clippers-mac-ledger-guard.mjs'
import {createHash,randomUUID} from 'node:crypto'
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs'
import {dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
const root=dirname(fileURLToPath(import.meta.url))
process.chdir(root);process.umask(0o077)
const env=process.env
const secret=k=>{if(!env[k])throw Error('unconfigured '+k);return env[k]}
const key='clippers-bible-v1:'+secret('OFFICE_OWNER_ID')
const db=createPgCouncilStore(secret('OFFICE_DATABASE_URL'))
const drive=createDriveClient(driveCredentials(env)),folder=secret('CLIPPERS_SERIES_FOLDER_ID')
const lock=randomUUID(),live=process.argv.includes('--publicar')
let index
function need(ok){if(!ok)throw Object.assign(Error('safety_gate'),{fatal:true})}
const sha=b=>createHash('sha256').update(b).digest('hex')
const read=path=>JSON.parse(readFileSync(path,'utf8'))
async function checkout(name,dest,digest){
 if(!index)index=(await drive.walk(folder)).files
 const found=index.filter(f=>f.rel===name)
 need(found.length===1)
 await drive.download(found[0].id,dest)
 need(sha(readFileSync(dest))===digest)
}
export async function prepareMedia(x,items,vertical){
 for(const z of items.filter(t=>vertical?t.lane===x.lane&&t.sequence===x.sequence:t===x)){
  need(/^media\/(enoc|apocalipsis)-\d{3}-\d{2}\.mp4$/.test(z.file))
  if(!existsSync(z.file))await checkout(z.file,z.file,z.sha256)
  need(sha(readFileSync(z.file))===z.sha256)
 }
}
async function change(fn){
 try{await db.transact(key,async raw=>{const s=JSON.parse(raw||'{}');fn(s);return JSON.stringify(s)})}
 catch{throw Object.assign(Error('checkpoint_failed'),{fatal:true})}
}
export async function checkpoint(state,pending=null){
 const ledger=read('reports/youtube-upload-ledger.json')
 await change(s=>{need(s.lease===lock&&s.expires>Date.now()&&s.active===true);s.state=state;s.pending=pending;s.ledger=ledger;s.expires=Date.now()+3600000})
}
export async function finish(){
 if(live)await change(s=>{need(s.lease===lock&&!s.pending);delete s.lease;s.expires=0})
 if(!live&&!process.exitCode&&env.CLIPPERS_SERIES_MAC_RETIRED==='true'){
  await change(s=>{need(!s.active&&!s.pending&&!s.lease);s.qa=secret('CLIPPERS_SERIES_SEED_SHA256')})
 }
 await db.close?.()
}
export async function init(){
 const pinned=secret('CLIPPERS_SERIES_SEED_SHA256')
 need(/^[a-f0-9]{64}$/.test(pinned))
 for(const d of ['reports','revisados','media','aprobaciones','derechos','qa','config','verticales'])mkdirSync(d,{recursive:true})
 let saved=JSON.parse(await db.read(key)||'{}')
 if(live){
  need(env.CLIPPERS_SERIES_MAC_RETIRED==='true'&&env.CLIPPERS_SERIES_ENABLED==='true'&&saved.qa===pinned&&!saved.pending)
  if(saved.active&&saved.seed===pinned&&['enoc','apocalipsis'].every(k=>saved.state?.[k]?.stop||saved.state?.[k]?.until>Date.now())){await db.close();process.exit(0)}
 }
 await checkout('series.json','series.json',pinned)
 const seed=read('series.json')
 for(const [file,data] of Object.entries(seed.files)){
  need(/^(entrada|recibos|recibos-shorts|config\/clippers-youtube-upload-packager|(aprobaciones|derechos|qa)\/(enoc|apocalipsis)-\d{3}-\d{2})\.json$/.test(file))
  writeFileSync(file,JSON.stringify(data))
 }
 if(!live){
  const {channelConfigFromEnv,oauthAccessToken,verifyChannel}=await import('./publicador.mjs')
  const items=seed.files['entrada.json']
  for(const lane of ['enoc','apocalipsis']){
   const c=channelConfigFromEnv(env,lane)
   const subset=items.filter(x=>x.lane===lane)
   need(subset.length&&subset.every(x=>x.channelId===c.expectedChannelId)&&c.clientId.startsWith(seed.project+'-'))
   for(const x of subset)need(index.filter(f=>f.rel===x.file).length===1)
   await prepareMedia(subset[0],items,false)
   await verifyChannel(await oauthAccessToken(c,fetch),c.expectedChannelId,fetch,{title:randomUUID()})
  }
 }
 if(live){
  need(env.CLIPPERS_SERIES_ENABLED==='true')
  await change(s=>{
   need(s.qa===pinned&&env.CLIPPERS_SERIES_MAC_RETIRED==='true')
   if(!s.active){need(!s.seed&&!s.ledger&&!s.pending);s.seed=pinned;s.active=true}
   need(s.active===true&&s.seed===pinned&&!s.pending&&!(s.expires>Date.now()))
   s.lease=lock;s.expires=Date.now()+3600000;saved=s
  })
 }
 writeFileSync('reports/youtube-upload-ledger.json',JSON.stringify(saved.ledger||seed.ledger))
 writeFileSync('reports/ventana.json',JSON.stringify(saved.state||seed.state))
}
