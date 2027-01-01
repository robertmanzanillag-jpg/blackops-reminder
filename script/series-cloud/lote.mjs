import {readFileSync,existsSync,writeFileSync,renameSync,mkdirSync} from 'node:fs'
import {homedir} from 'node:os'
import {resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {unlinkSync} from 'node:fs'
import {prepareMedia,checkpoint,finish} from './enlace.mjs'
import {runYouTubeUpload} from './publicador.mjs'
const root=dirname(fileURLToPath(import.meta.url)), config=root+'/config/'
const load=p=>JSON.parse(readFileSync(p,'utf8'))
const items=load(root+'/entrada.json'),events=load(root+'/recibos.json')
const save=(name,data)=>{const p=root+'/'+name;writeFileSync(p+'.'+process.pid,JSON.stringify(data,null,2),{mode:0o600});renameSync(p+'.'+process.pid,p)}
const policy=load(config+'clippers-youtube-upload-packager.json').authorization
const projectNumber=load('series.json').project
function manifestFor(item){
 const id=item.itemId
 const auth=load(root+'/aprobaciones/'+id+'.json')
 if(auth.channelId!==item.channelId||auth.sha256!==item.sha256||auth.madeForKids!==false||auth.publishAuthorization?.public!==true)throw Error('approval')
 const evidence=folder=>{const file=folder+'/'+id+'.json';return {file,sha256:createHash('sha256').update(readFileSync(root+'/'+file)).digest('hex')}}
 return {...item,...auth,schemaVersion:1,privacyStatus:'public',rightsEvidence:evidence('derechos'),qaEvidence:evidence('qa'),quotaPolicy:"youtube-default-2026-11-02",privacyPolicyAcceptance:{accepted:policy.privacyPolicyAccepted,version:policy.privacyPolicyVersion,acceptedBy:policy.privacyPolicyAcceptedBy,acceptedAt:policy.privacyPolicyAcceptedAt}}
}
const shorts=existsSync(root+'/recibos-shorts.json')?load(root+'/recibos-shorts.json'):[]
const dry=!process.argv.includes('--publicar')
const completed=x=>events.some(e=>e.status==='published'&&e.itemId===x.itemId&&e.channelId===x.channelId)
const sent=id=>shorts.some(e=>e.status==='published'&&e.itemId===id)
const plan=x=>Array.from({length:Math.ceil(x.seconds/165)},(_,i)=>x.itemId+'-short-'+String(i+1).padStart(2,'0'))
function vertical(x,id){
 const base='verticales/'+id
 const clip=load(root+'/'+base+'.json'),parent=manifestFor(x)
 if(clip.sourceItem!==x.itemId||clip.channelId!==x.channelId||clip.lane!==x.lane||clip.itemId!==id||clip.file!==base+'.mp4'||!(clip.seconds>0&&clip.seconds<180)||!clip.title.endsWith('#Shorts'))throw Error('short_metadata')
 const evidence=type=>{const file=base+'.'+type+'.json';return {file,sha256:createHash('sha256').update(readFileSync(root+'/'+file)).digest('hex')}}
 if(load(root+'/'+base+'.rights.json').parentHash!==x.sha256)throw Error('parent_hash')
 const ref=book[x.itemId]?.videoId
 return {...parent,...clip,description:parent.description+'\n\n'+(ref?'Capítulo en formato horizontal: https://youtu.be/'+ref+'\n':'')+'#Shorts',publishAuthorization:{...parent.publishAuthorization,scope:'Capítulo normal y todas sus partes verticales, incluidos los tres capítulos anteriores.'},rightsEvidence:evidence('rights'),qaEvidence:evidence('qa')}
}

import {local,plus,at,chapters,decide,summary} from './calendario.mjs'

const lanes=['enoc','apocalipsis'],groups=Object.fromEntries(lanes.map(l=>[l,chapters(items,l)]))
const book={}
for(const e of [...events,...shorts])if(e.status==='published')book[e.itemId]={...e,date:local(events.find(v=>v.itemId===e.itemId.replace(/-short-..$/,""))?.at||e.at)}
const known=new Map(lanes.flatMap(l=>groups[l].flat().map(j=>[j.id,j.x.channelId])))
const ledger=load(root+'/reports/youtube-upload-ledger.json')
if(ledger.schemaVersion!==1||!ledger.items.length)throw Error('ledger')
for(const row of ledger.items)if(row.status==='scheduled'){
 if(!row.publishAt||!row.youtubeVideoId||known.get(row.itemId)!==row.expectedChannelId)throw Error('invalid ledger')
 book[row.itemId]={lane:row.lane,date:local(row.publishAt),videoId:row.youtubeVideoId,publishAt:row.publishAt}
}
const statePath=root+'/reports/ventana.json'
const state=existsSync(statePath)?load(statePath):{enoc:{},apocalipsis:{}}
const persist=async()=>{if(!dry){save('reports/ventana.json',state);await checkpoint(state)}}
const auth=process.env
const env={CLIPPERS_YOUTUBE_QUOTA_MODE:'default',CLIPPERS_YOUTUBE_PUBLISH_AUTHORIZED:'true'}
for(const [k,v] of Object.entries(auth))if(/^CLIPPERS_YOUTUBE_(ENOC|APOCALIPSIS)_(CLIENT_ID|CLIENT_SECRET|REFRESH_TOKEN|CHANNEL_ID)$/.test(k))env[k]=v
async function step(lane){
 const o=state[lane],g=groups[lane],now=Date.now()
 if(!dry&&((o.until>now&&o.stage!=='scheduled')||o.stop))return false
 if(!env['CLIPPERS_YOUTUBE_'+lane.toUpperCase()+'_CLIENT_ID']?.startsWith(projectNumber+'-'))throw Error('project')
 const info=summary(g,book,now)
 Object.assign(o,info,{updated:new Date().toISOString()})
 if(o.full&&info.days>3){o.until=at(info.renew,360);return false}
 o.full=false
 const job=decide(g,book,now)
 if(job.finished||job.full){
  o.full=true;o.stage=job.finished?'catálogo programado':'15 días completos'
  o.until=job.finished?null:at(info.renew,360);o.stop=!!job.finished;await persist();return false
 }
 const {x,id,short,publishAt}=job
 o.item=id;o.stage='preparación';await persist()
 await prepareMedia(x,items,short)
 if(short&&!existsSync(root+'/verticales/'+id+'.mp4'))execFileSync('python3',[root+'/vertical.py',x.itemId.slice(0,-3)],{cwd:root,env:{PATH:process.env.PATH,HOME:process.env.HOME},stdio:'ignore',timeout:900000})
 const base=short?vertical(x,id):manifestFor(x)
 const item={...base,privacyStatus:'private',publishAt,publishAuthorization:{...base.publishAuthorization,scope:'15 días en YouTube, renovación al quedar 3, capítulo y Shorts por canal'}}
 const manifest=root+'/revisados/'+id+'.json'
 save('revisados/'+id+'.json',item)
 o.stage='comprobando entrega';await persist()
 if(!dry)await checkpoint(state,id)
 try{
 const r=await runYouTubeUpload({workspaceRoot:root,itemFile:manifest,env,dryRun:dry})
 if(dry){if(r.status!=='preflight'||r.blockers.length)process.exitCode=1;return false}
 if(r.status==='quota'){o.until=Date.now()+86401000;o.stage='límite de YouTube';await persist();return false}
 if(!['scheduled','blocked','duplicate'].includes(r.status))throw Error('reconcile')
 if(!r.scheduled||!r.youtubeVideoId||r.responsePrivacyStatus!=='private'||Date.parse(r.publishAt)!==Date.parse(publishAt)){
  o.stage=[r.status,...(r.blockers||[])].join(' ');o.stop=['duplicate','uncertain_outcome'].includes(r.status)||o.stage.includes('existing_title');o.until=o.stop?null:Date.now()+3600000;await persist();return false
 }
 book[id]={videoId:r.youtubeVideoId,lane,date:job.date,publishAt}
 o.stage='programado';o.last=id;o.until=0
 Object.assign(o,summary(g,book,Date.now()));await persist()
 if(short&&item.file==='verticales/'+id+'.mp4')unlinkSync(root+'/'+item.file)
 return true
 }catch{throw Object.assign(Error('reconcile'),{fatal:true})}
}
for(let n=0;n<4;n++){
 let more=false
 for(const lane of lanes)try{if(await step(lane))more=true}catch(e){
  if(dry||e.fatal)throw e
  Object.assign(state[lane],{stage:'error '+(e.code||e.name),until:Date.now()+1800000});await persist()
 }
 if(!more)break
}
await persist()

await finish()
