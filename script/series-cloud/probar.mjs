import {chapters,at,decide,summary,local} from './calendario.mjs'
import assert from 'node:assert/strict'
for(const [lane,n] of [['enoc',176],['apocalipsis',22]]){
 const items=[]
 for(let i=1;i<=n;i++)for(let k=1;k<=(i===89?2:1);k++)items.push({sequence:i,lane,part:k,parts:i===89?2:1,seconds:i%2?255:80,itemId:lane+'-'+i+'-'+k})
 const g=chapters(items,lane),expected=g.flat().length
 let book={},now=at('2027-01-01',380),t=0
 for(let i=0;i<expected*3;i++){
  const j=decide(g,book,now)
  if(j.finished)break
  if(j.full){
   const s=summary(g,book,now)
   assert.equal(s.days,15)
   now=at(s.renew,360);assert.equal(summary(g,book,now).days,3);continue
  }
  assert(!book[j.id]);assert(Date.parse(j.publishAt)>t);t=Date.parse(j.publishAt)
  if(!j.short)assert.equal(t,at(j.date,j.min))
  book=JSON.parse(JSON.stringify({...book,[j.id]:j}))
 }
 assert.equal(Object.keys(book).length,expected)
 const retry=decide(g,{[g[0][0].id]:{date:'2027-01-01',publishAt:'2027-01-01T13:00Z'}},at('2027-01-02',385))
 assert(retry.short&&retry.date==='2027-01-02')
 console.log(lane,'OK',expected)
}
