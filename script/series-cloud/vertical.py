import os,sys,json,subprocess as sp,hashlib,math,re,datetime,pathlib,shutil
P=pathlib.Path
root=P(__file__).resolve().parent
os.umask(0o077)
def load(p):return json.loads(P(p).read_text())
def save(p,d):
 t=P(str(p)+'.tmp');t.write_text(json.dumps(d,ensure_ascii=False));t.replace(p)
def sha(p):
 with open(p,'rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def call(*args):return sp.check_output(list(map(str,args)),text=True)
def split(src,d,n):
 if n==1:return [0,d]
 log=sp.run(['ffmpeg','-hide_banner','-i',str(src),'-vn','-af','silencedetect=n=-34dB:d=0.16','-f','null','-'],capture_output=True,text=True,check=True).stderr
 pauses=[float(e)-float(l)/2 for e,l in re.findall(r'silence_end: ([\d.]+) \| silence_duration: ([\d.]+)',log)]
 b=[0]
 for i in range(1,n):
  target=d*i/n
  b.append(min([x for x in pauses if abs(x-target)<min(9,(177-d/n)/2)],key=lambda x:abs(x-target),default=target))
 return b+[d]
def render(x,tag):
 src=root/x['file'];k=x['itemId'];a=load(root/'aprobaciones'/f'{k}.json');rights=load(root/'derechos'/f'{k}.json')
 assert a['sha256']==x['sha256']==sha(src)==rights['sha256'] and rights['commercialUseAuthorized'] and a['publishAuthorization']['public'] and a['channelId']==x['channelId']
 assert load(root/'qa'/f'{k}.json')['approved']
 d=x['seconds'];n=math.ceil(d/165);bounds=split(src,d,n)
 label=rights['text'].upper();title=x['title'].split(' | Parte')[0]
 if x['lane']=='enoc':label=title.replace('El libro de ','').replace(' | Capítulo ','  ·  ').upper()
 else:label='APOCALIPSIS  ·  '+str(x['sequence'])
 for i,(start,end) in enumerate(zip(bounds,bounds[1:])):
  num=tag[0]+i;count=tag[1];part=f'Parte {num} de {count}' if count>1 else 'Capítulo completo'
  uid=f'{k}-short-{i+1:02}';out=P('verticales')/(uid+'.mp4');meta=out.with_suffix('.json')
  if meta.exists() and out.exists() and load(meta)['sha256']==sha(out):continue
  if shutil.disk_usage('.').free<2*1024**3:raise RuntimeError('espacio insuficiente')
  font=call('fc-match','-f','%{file}','Liberation Sans:style=Bold').strip()
  bg=out.with_suffix('.png')
  call('convert','-size','720x1280','gradient:#0a192d-#241724','-gravity','North','-font',font,'-fill','#efc882','-pointsize','26','-annotate','+0+111','D E L   E D É N   A   H O Y','-fill','white','-pointsize','46','-annotate','+0+161',label,'-fill','#efc882','-pointsize','26','-annotate','+0+963',part.upper(),'-draw','rectangle 287,242 433,245',bg)
  graph='[0:v]split=2[art][words];[art]crop=452:314:254:60,scale=720:500[main];[words]crop=960:170:0:370,scale=720:128,drawbox=x=0:y=0:w=iw:h=32:color=black@0.50:t=fill[sub];[1:v][main]overlay=0:290:shortest=1[mid];[mid][sub]overlay=0:800:shortest=1,setsar=1,format=yuv420p[v]'
  if x['lane']=='apocalipsis':graph=graph.replace('452:314:254:60','544:378:208:0')
  tmp=out.with_suffix('.tmp.mp4')
  call('ffmpeg','-nostdin','-v','error','-y','-ss',start,'-i',src,'-loop','1','-framerate','12','-i',bg,'-filter_complex',graph,'-map','[v]','-map','0:a:0','-t',end-start,'-c:v','libx264','-threads','4','-preset','veryfast','-crf','19','-c:a','aac','-b:a','128k','-movflags','+faststart',tmp)
  bg.unlink();info=json.loads(call('ffprobe','-v','error','-show_entries','stream=width,height,duration,codec_type','-of','json',tmp))['streams']
  assert len(info)==2 and (info[0]['width'],info[0]['height'])==(720,1280) and info[1]['codec_type']=='audio' and all(abs(float(s['duration'])-(end-start))<0.22 and float(s['duration'])<180 for s in info)
  call('ffmpeg','-nostdin','-xerror','-v','error','-i',tmp,'-f','null','-')
  tmp.replace(out);now=datetime.datetime.now(datetime.timezone.utc).isoformat()
  ref=dict(itemId=uid,file=str(out),sha256=sha(out));short={**x,**ref,'title':title[:70].rstrip()+' | '+part+' #Shorts','part':num,'parts':count,'seconds':end-start,'sourceItem':k,'start':start,'end':end}
  save(out.with_suffix('.rights.json'),{**rights,**ref,'parentHash':x['sha256']})
  save(out.with_suffix('.qa.json'),{**ref,'schemaVersion':1,'assetType':'youtube_video_qa','approved':True,'reviewedBy':'FFmpeg · 720x1280','reviewedAt':now,'checks':dict.fromkeys(['playbackComplete','videoValid','audioValid','formatAccepted'],True)})
  save(meta,short);print(uid,flush=True)
P('verticales').mkdir(exist_ok=True)
items=load(root/'entrada.json')
for key in sys.argv[1:]:
 group=[x for x in items if x['itemId'][:-3]==key];assert group
 num=1;total=sum(math.ceil(x['seconds']/165) for x in group)
 for x in group:
  render(x,(num,total));num+=math.ceil(x['seconds']/165)
