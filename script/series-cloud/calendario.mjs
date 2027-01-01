const day=86400000
export const local=t=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t))
export const plus=(d,n)=>new Date(Date.parse(d+'T12:00Z')+n*day).toISOString().slice(0,10)
export function at(d,min){
 const utc=Date.parse(d+'T12:00Z')
 const h=Number(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric',hourCycle:'h23'}).format(utc))
 return utc+(min-h*60)*60000
}
export function chapters(items,lane){
 const groups=[]
 for(const x of items.filter(x=>x.lane===lane)){
  const k=x.sequence-1
  if(!groups[k])groups[k]=[]
  groups[k].push(x)
 }
 if(groups.length!==(lane==='enoc'?176:22))throw Error('catalog')
 return Array.from(groups,g=>{
  if(!g||g.some((x,i)=>x.part!==i+1||x.parts!==g.length))throw Error('parts')
  let shorts=g.flatMap(x=>Array.from({length:Math.ceil(x.seconds/165)},(_,i)=>({x,id:x.itemId+'-short-'+String(i+1).padStart(2,'0'),short:true})))
  return [...g.map((x,i)=>({x,id:x.itemId,min:480+i*60})),...shorts.map((x,i)=>({...x,min:720+Math.floor(i*540/shorts.length)}))]
 })
}
export function decide(groups,book,now){
 const today=local(now),cut=now+30*60000
 let future=0,last=null
 for(const g of groups){
  const pending=g.filter(j=>!book[j.id])
  const dates=g.map(j=>book[j.id]?.date).filter(Boolean).sort()
  if(!pending.length){
   last=dates.at(-1)
   if(last>=today)future++
   continue
  }
  if(!dates.length&&future>=15)return {wait:true,full:true}
  const j=pending[0]
  let d=dates.at(-1)||(!last||last<today?today:plus(last,1))
  if(d<today)d=today
  let t=at(d,j.min)
  if(t<cut){
   const minute=Math.ceil((cut-at(d,480))/900000)*15+480
   t=at(d,minute)
   if(minute>1260||(!dates.length&&minute>1080))t=at(plus(d,1),j.min)
  }
  let prev=Math.max(0,...g.map(z=>Date.parse(book[z.id]?.publishAt)||0))
  t=Math.max(t,prev+30*60000)
  return {...j,publishAt:new Date(t).toISOString(),date:local(t)}
 }
 return {finished:true}
}
export function summary(groups,book,now){
 const dates=groups.filter(g=>g.every(j=>book[j.id])).map(g=>book[g.at(-1).id].date).filter(d=>d>=local(now)).sort()
 return {days:new Set(dates).size,through:dates.at(-1),renew:dates.length?plus(dates.at(-1),-2):local(now)}
}
