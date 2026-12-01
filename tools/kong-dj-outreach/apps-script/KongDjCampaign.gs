// KONG DJ Outreach project only. Uses the existing project lock and private Queue.
// Install as an additional script file. The clock is disabled until explicitly activated.
var DJC = {
  sender: 'kongnightlifeapp@gmail.com',
  master: '1yGmvgyvPSRXqw4a6M8NabzKjCU0FvuDkwr9NEPwYpGo',
  queue: '1eWnf3nw7ZEV4Ax52KzL8hV0DzywPya7EQ1W6laSN_y0',
  endpoint: 'https://kongnightlife.com/api/integrations/dj-invitations/receipts',
  maxHour: 50, maxDay: 400, maxRun: 10,
  sourceTab: 'KONG DJ outreach — campaña completa', proofTab: 'KONG verified DJ evidence',
  clock: 'kongDjCampaignTick',
  queueHeaders: ['recipient','artist','country','language','evidenceUrl','verified','approved','type','status','subject','body','attemptId','attemptAt','sentAt','error','emailContactedAt','emailRepliedAt','emailReplyCheckedAt','trackingToken','gmailMessageId','emailHumanRepliedAt','emailAutoRepliedAt','emailUnsubscribedAt','deliveryFailureObservedAt','identityDirectVerified','mailboxClass','eligibilityStatus','eligibilityEvidenceId','suppressionReason','profileClickedAt','appClickedAt']
};
function djcHash_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,String(s),Utilities.Charset.UTF_8)
    .map(function(b){return ('0'+((b+256)%256).toString(16)).slice(-2);}).join('');
}
function djcNorm_(s){ return String(s || '').trim().toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/\s+/g,' '); }
function djcEmail_(s){
  var v=String(s || '').trim().toLowerCase();
  return v.length<=254 && /^[a-z0-9][a-z0-9._%+\-]*@[a-z0-9.-]+\.[a-z]{2,}$/.test(v) && v.indexOf('..')<0 ? v : '';
}
function djcAlias_(addr){var e=djcEmail_(addr);return /@(gmail|googlemail)\.com$/.test(e)?e.split('@')[0].split('+')[0].replace(/\./g,'')+'@gmail.com':e;}
function djcTime_(v){var n=new Date(v).getTime();return v!==null && v!=='' && Number.isFinite(n)?n:0;}
function djcIso_(n){return new Date(n).toISOString();}
function djcHeaders_(r){var h={};(r.payload && r.payload.headers || []).forEach(function(x){h[String(x.name).toLowerCase()]=x.value;});return h;}
function djcMailbox_(s){var t=String(s||'').trim(), a=t.match(/^(?:[^<>,]*|"[^"]*")\s*<([^<>,]+)>$/);return djcEmail_(a?a[1]:t);}
function djcBody_(part){
  if(!part) return '';
  if(part.mimeType!=='text/plain' || !part.body || part.body.data==null)
    return (part.parts||[]).map(djcBody_).filter(Boolean).join('\n');
  var data=part.body.data, bytes;
  if(Array.isArray(data) || (typeof ArrayBuffer!=='undefined' && ArrayBuffer.isView(data))){
    bytes=Array.from(data,function(b){
      if(!Number.isInteger(b) || b < -128 || b > 255) throw Error('INVALID_GMAIL_BODY_BYTES');
      return b>127 ? b-256 : b;
    });
  }else{
    if(typeof data!=='string') throw Error('INVALID_GMAIL_BODY_TYPE');
    var encoded=data.replace(/[ \t\r\n]/g,'');
    if(!encoded) return '';
    if(!/^[A-Za-z0-9+/_-]+={0,2}$/.test(encoded) || (/[+/]/.test(encoded) && /[-_]/.test(encoded)))
      throw Error('INVALID_GMAIL_BODY_ENCODING');
    var bare=encoded.replace(/=+$/,'').replace(/\+/g,'-').replace(/\//g,'_');
    var pad=(4-bare.length%4)%4;
    if(pad===3 || (encoded.includes('=') && encoded.length!==bare.length+pad))
      throw Error('INVALID_GMAIL_BODY_ENCODING');
    try {bytes=Utilities.base64DecodeWebSafe(bare+'='.repeat(pad));}
    catch(e){throw Error('INVALID_GMAIL_BODY_ENCODING');}
    if(Utilities.base64EncodeWebSafe(bytes).replace(/=+$/,'')!==bare) throw Error('INVALID_GMAIL_BODY_ENCODING');
  }
  return Utilities.newBlob(bytes).getDataAsString('UTF-8');
}
function djcTokenHash_(token,body){
  var t=String(token||'').toLowerCase();
  if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(t)) return null;
  var lines=String(body||'').split(/\r?\n/).map(function(v){return v.trim();});
  return ['profile','app'].some(function(k){return lines.indexOf('https://kongnightlife.com/i/dj/'+t+'/'+k)>=0;})?djcHash_(t):null;
}
function djcTable_(book,name,required){
  var s=book.getSheetByName(name);if(!s) throw Error('MISSING_TABLE: '+name);
  var values=s.getDataRange().getValues(),headers=values.shift()||[], cols=Object.create(null);
  headers.forEach(function(k,i){if(k){if(k in cols)throw Error('DUPLICATE_COLUMN');cols[k]=i;}});
  required.forEach(function(k){if(!(k in cols))throw Error('MISSING_COLUMN: '+k);});
  return {s:s,cols:cols,width:headers.length,rows:values};
}
function djcRecord_(t,row){var o={};Object.keys(t.cols).forEach(function(k){o[k]=row[t.cols[k]];});return o;}
function djcSafe_(v){return typeof v==='string' && /^[=+@-]/.test(v)?"'"+v:v;}
function djcAdd_(t,obj){
  var row=Array(t.width).fill('');Object.keys(obj).forEach(function(k){if(k in t.cols)row[t.cols[k]]=djcSafe_(obj[k]);});
  t.s.appendRow(row);SpreadsheetApp.flush();
  // Locate by immutable attempt ID; a manual sort or insertion must never redirect an update.
  var matches=t.s.getRange(2,t.cols.attemptId+1,t.s.getLastRow()-1,1).createTextFinder(obj.attemptId).matchEntireCell(true).findAll();
  if(matches.length!==1)throw Error('AMBIGUOUS_QUEUE_CLAIM');
  return matches[0].getRow();
}
function djcSet_(t,row,obj,expectedKey,expected){
  if(String(t.s.getRange(row,t.cols[expectedKey]+1).getValue())!==String(expected)) throw Error('QUEUE_MOVED_RECHECK');
  Object.keys(obj).forEach(function(k){if(!(k in t.cols))return;t.s.getRange(row,t.cols[k]+1).setValue(djcSafe_(obj[k]));});
  SpreadsheetApp.flush();
}
function djcIdentity_(){
  if(String(Session.getEffectiveUser().getEmail()).toLowerCase()!==DJC.sender ||
     String(Gmail.Users.getProfile('me').emailAddress).toLowerCase()!==DJC.sender) throw Error('SENDER_MISMATCH');
}
function djcRequest_(method,payload) {
  var key=PropertiesService.getScriptProperties().getProperty('DJ_RECEIPT_INGEST_KEY');
  if(!/^[a-f0-9]{64}$/.test(key||''))throw Error('RECEIPT_KEY_MISSING');
  var opt={method:method,headers:{Authorization:'Bearer '+key},muteHttpExceptions:true,followRedirects:false};
  if(payload){opt.contentType='application/json';opt.payload=JSON.stringify(payload);}
  var res=UrlFetchApp.fetch(DJC.endpoint+(method==='get'?'/status':''),opt), status=res.getResponseCode();
  if(method==='get' ? status!==200 : status!==200 && status!==201)throw Error('RECEIPT_HTTP_'+status);
  var ack=JSON.parse(res.getContentText());
  if(method==='get'?!ack||ack.ready!==true:!ack||ack.accepted!==true||ack.messageId!==payload.messageId)throw Error('INVALID_RECEIPT_ACK');
  return ack;
}
function djcLinksReady_(){
  var token=Utilities.getUuid();
  ['profile','app'].forEach(function(target){
    var path='/i/dj/'+token+'/'+target, resp=UrlFetchApp.fetch('https://kongnightlife.com'+path,{muteHttpExceptions:true,followRedirects:false});
    if(resp.getResponseCode()!==200 || resp.getContentText().indexOf('action="'+path+'"')<0)throw Error('KONG_LANDING_UNAVAILABLE');
  });
}
function djcQueue_(){return djcTable_(SpreadsheetApp.openById(DJC.queue),'Queue',DJC.queueHeaders);}
function djcSource_(queue){
  var master=SpreadsheetApp.openById(DJC.master),sheet=djcTable_(master,DJC.sourceTab,['email','artist','country','contact type','source','status']);
  var proof=djcTable_(master,DJC.proofTab,['row_sha256','country_iso','confirmed_workbook_row']), verified=Object.create(null);
  proof.rows.forEach(function(line){
    var r=djcRecord_(proof,line), h=String(r.row_sha256);
    if(!h)return;
    if(verified[h] || !/^[a-f0-9]{64}$/.test(h) || !/^[A-Z]{2}$/.test(r.country_iso) || r.country_iso==='CN' || !Number.isSafeInteger(Number(r.confirmed_workbook_row)) || Number(r.confirmed_workbook_row)<10)throw Error('INVALID_REVIEW_INDEX');
    verified[h]=r;
  });
  if(!Object.keys(verified).length)throw Error('EMPTY_REVIEW_INDEX');
  var used=Object.create(null),names=Object.create(null),sourceNames=Object.create(null),sourceEmails=Object.create(null);
  queue.rows.forEach(function(line){var q=djcRecord_(queue,line);used[djcAlias_(q.recipient)]=true;names[djcNorm_(q.artist)]=true;});
  sheet.rows.forEach(function(line){var q=djcRecord_(sheet,line),a=djcAlias_(q.email),n=djcNorm_(q.artist);
    (sourceNames[n] || (sourceNames[n]=new Set())).add(a);(sourceEmails[a] || (sourceEmails[a]=new Set())).add(n);});
  var candidates=[],review=0,seen=0;
  sheet.rows.forEach(function(line,index){
    var r=djcRecord_(sheet,line),email=djcEmail_(r.email),canonical=djcAlias_(email),name=djcNorm_(r.artist);
    if(r.status!=='CHECK_HISTORY'||!email||used[canonical]||names[name]){seen++;return;}
    var digest=djcHash_(JSON.stringify([email,r.artist,r.country,r['contact type'],r.source].map(String)));
    var p=verified[digest];
    if(!p || (p.country_iso==='GD' && /granada/i.test(String(r.country))) ||
       /(?:^|[._+-])(?:agency|mgmt|management|noreply|no-reply|privacy)(?:@|[._+-])/.test(email) || !r.artist || /[\r\n\x00-\x1f]/.test(r.artist) || r.artist.length>150 || !/^https:\/\/[^\s]+$/.test(r.source) || sourceNames[name].size!==1 || sourceEmails[canonical].size!==1 ||
       ['info@tmwrk.net','megan@allisrhythm.com','management@tatana.ch'].indexOf(email)>=0){review++;return;}
    candidates.push({email:email,name:String(r.artist),country:p.country_iso,evidence:r.source,proof:'Kong_DJs_global.xlsx:DJs confirmados!'+p.confirmed_workbook_row,hash:digest,sourceRow:index+2}); names[name]=true;used[canonical]=true;
  });
  return {table:sheet,candidates:candidates,heldForReview:review,alreadyProcessedOrQueued:seen};
}
function djcList_(q,cap){
  var ids=new Set(),page, next;
  do {
    page=Gmail.Users.Messages.list('me',{q:q,maxResults:Math.min(500,cap-ids.size),includeSpamTrash:true,pageToken:next});
    (page.messages||[]).forEach(function(m){ids.add(m.id);});next=page.nextPageToken;
  }while(next && ids.size<cap);
  return ids;
}
function djcBudget_(rows,now){
  var entries=rows.filter(function(r){return r.attemptId || r.sentAt || r.gmailMessageId;});
  function count(ms,cap){
    var from=now-ms, gmail=djcList_('in:sent after:'+Math.floor(from/1000),cap);
    if(gmail.size>=cap)return cap;
    var accounted=new Set(gmail), unknown=0;
    entries.forEach(function(r){
      var at=djcTime_(r.attemptAt)||djcTime_(r.sentAt);
      // An old uncertain claim without a timestamp stays suppressed. Reserve one slot conservatively.
      if(at && at<from)return;
      var id=String(r.gmailMessageId||'');
      if(id)accounted.add(id);else if(r.attemptId)accounted.add('claim:'+String(r.attemptId));else unknown++;
    });
    return accounted.size+unknown;
  }
  var hour=count(3600000,DJC.maxHour),day=count(86400000,DJC.maxDay);
  return {hour:hour,day:day,remaining:Math.max(0,Math.min(DJC.maxHour-hour,DJC.maxDay-day))};
}
function djcHistoryBlock_(email){
  if(typeof kongMailBlock==='function' && kongMailBlock(email))return true;
  var aliases=Array.from(new Set([email,djcAlias_(email)]));
  return aliases.some(function(addr){
    return djcList_('in:anywhere {to:'+addr+' from:'+addr+'}',1).size>0 ||
      djcList_('in:anywhere {from:mailer-daemon from:postmaster} "'+addr+'"',1).size>0;
  });

}
function djcMessage_(c,token){
  var spanish=' AR BO CL CO CR CU DO EC SV GT HN MX NI PA PY PE PR UY VE ES '.indexOf(' '+c.country+' ')>=0;
  var prefix='https://kongnightlife.com/i/dj/'+token+'/';
  return {language:spanish?'es':'en',subject:spanish?'Tu perfil de artista en KONG':'Your artist profile on KONG',
    body:spanish?'Hola '+c.name+',\n\nSoy Robert de KONG en Miami Beach. Te invito a crear un perfil de artista gratuito. Puedes compartir un set, añadir videos en vivo, organizar fotos de prensa, enlazar tus redes y destacar tus próximas fechas. Cuando un promotor te pida música o fotos para un flyer, puedes compartir todo en un enlace.\n\nMira el perfil de DomnRob:\n'+prefix+'profile\n\nDescarga KONG para iPhone y crea tu perfil:\n'+prefix+'app\n\nSi necesitas ayuda, responde aquí.\n\nRobert\nKONG Entertainment\n2700 Collins Ave, Miami Beach, FL 33140, USA\nInvitación promocional. Para darte de baja, responde con la palabra unsubscribe.'
    :'Hi '+c.name+',\n\nI’m Robert from KONG in Miami Beach. I’d like to invite you to create a free artist profile. Share a set, add live videos, organize your press shots, link your socials, and feature upcoming shows. When a promoter asks for a mix or a flyer photo, you can send them one link.\n\nSee DomnRob’s artist profile:\n'+prefix+'profile\n\nGet KONG for iPhone and start your profile:\n'+prefix+'app\n\nIf you’d like a hand, reply here.\n\nRobert\nKONG Entertainment\n2700 Collins Ave, Miami Beach, FL 33140, USA\nPromotional invitation. To opt out of future invitations, reply “unsubscribe”.'};
}
function djcMime_(email,m){
  var b64=function(s){return Utilities.base64Encode(s,Utilities.Charset.UTF_8);};
  if(!djcEmail_(email)||/[\r\n]/.test(m.subject))throw Error('INVALID_ENVELOPE');
  var raw=['From: Robert | KONG Entertainment <'+DJC.sender+'>','To: '+email,'Reply-To: '+DJC.sender,'Subject: =?UTF-8?B?'+b64(m.subject)+'?=','MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',b64(m.body.replace(/\r?\n/g,'\r\n')).match(/.{1,76}/g).join('\r\n')].join('\r\n');
  return Utilities.base64EncodeWebSafe(raw,Utilities.Charset.UTF_8).replace(/=+$/,'');
}
function djcVerifiedReceipt_(q){
  var id=String(q.gmailMessageId||'');
  if(!/^[0-9a-f]{8,40}$/i.test(id))throw Error('INVALID_GMAIL_ID');
  var m=Gmail.Users.Messages.get('me',id,{format:'full'}),h=djcHeaders_(m),from=djcMailbox_(h.from),email=djcEmail_(q.recipient);
  if(m.id!==id||!(m.labelIds||[]).includes('SENT')||!email||djcMailbox_(h.to)!==email||h.cc||h.bcc)throw Error('UNVERIFIED_GMAIL_ENVELOPE');
  if(from!==DJC.sender){
    var aliases=Gmail.Users.Settings.SendAs.list('me').sendAs||[];
    if(!aliases.some(function(a){return a.verificationStatus==='accepted' && djcEmail_(a.sendAsEmail)===from;}))throw Error('UNVERIFIED_GMAIL_ALIAS');
  }
  var at=Number(m.internalDate);
  if(!Number.isSafeInteger(at)||at<=0||at>Date.now()+1000)throw Error('INVALID_GMAIL_DATE');
  var body=djcBody_(m.payload);
  if(!body||!String(q.artist||'').trim())throw Error('INCOMPLETE_SENT_EVIDENCE');
  var tracking=djcTokenHash_(q.trackingToken,body);
  if(/^DJC_/.test(String(q.attemptId)) && !tracking)throw Error('SENT_TRACKING_MISMATCH');
  return {msg:m,email:email,at:at,payload:{sender:DJC.sender,messageId:id,sentAt:djcIso_(at),emailHash:djcHash_(email),artist:String(q.artist).trim(),trackingTokenHash:tracking}};
}
function djcReplyFields_(ms,email,after,prior){
  var updates={};
  (ms||[]).slice().sort(function(a,b){return Number(a.internalDate)-Number(b.internalDate);}).forEach(function(m){
    var h=djcHeaders_(m),at=Number(m.internalDate);
    if(!Number.isSafeInteger(at)||at<=after||at>Date.now()||djcAlias_(djcMailbox_(h.from))!==djcAlias_(email)||(m.labelIds||[]).includes('SENT'))return;
    var stamp=djcIso_(at), subject=String(h.subject||''), text=djcBody_(m.payload).split(/(?:\n>|\nOn [^\n]+wrote:|\nEl [^\n]+escribió:|\n-{2,}\s*Original Message|\nFrom:\s)/i)[0].trim().slice(0,2000);
    var auto=(h['auto-submitted'] && !/^no$/i.test(String(h['auto-submitted']).trim())) || h['x-autoreply'] || h['x-autorespond'] || /^(?:bulk|list|junk|auto_reply)$/i.test(h.precedence||'') || /auto(?:matic|m[aá]tic[ao])?\s*[- ]?(?:reply|repl[iy]es|response|respuesta)|out of (?:the )?office|respuesta autom[aá]tica/i.test(subject) || /^(?:abbiamo ricevuto la tua mail|this is an automated (?:reply|response))/i.test(text);
    if(!prior.emailRepliedAt && !updates.emailRepliedAt)updates.emailRepliedAt=stamp;
    var field=auto?'emailAutoRepliedAt':'emailHumanRepliedAt';
    if(!auto && !text)return;
    if(!prior[field]&&!updates[field] && !(field==='emailHumanRepliedAt' && djcTime_(prior.emailAutoRepliedAt)===at))updates[field]=stamp;
    var request=String(text.split(/\r?\n/).slice(0,3).join(' ')).trim();
    if(!auto && !prior.emailUnsubscribedAt && !updates.emailUnsubscribedAt &&
       (/^(?:re:\s*)?(?:unsubscribe|remove me|baja|darme de baja)[.!\s]*$/i.test(subject) ||
        /^(?:(?:please|por favor)[,\s]+)?(?:unsubscribe(?: me)?|remove me(?: from (?:your|the) (?:mailing )?list)?|do not (?:email|contact) me|stop (?:emailing|contacting) me|darme de baja|dame de baja|no me (?:escriban|contacten))(?:\b|[.!])/i.test(request))) {
      updates.emailUnsubscribedAt=stamp;updates.suppressionReason='RECIPIENT_OPT_OUT';
    }
  });
  return updates;
}
function djcSync_(table,rowNum,q,withReply){
  var rec=djcVerifiedReceipt_(q),ack=djcRequest_('post',rec.payload),up={};
  if(q.status==='SENDING' && q.gmailMessageId){up.status='SENT';up.sentAt=rec.payload.sentAt;up.emailContactedAt=rec.payload.sentAt;}
  ['profileClickedAt','appClickedAt'].forEach(function(k){
    var n=djcTime_(ack[k]);if(rec.payload.trackingTokenHash && n>=rec.at && n<=Date.now()+60000 && !q[k])up[k]=djcIso_(n);
  });
  if(withReply){
    var thread=Gmail.Users.Threads.get('me',rec.msg.threadId,{format:'full'});
    Object.assign(up,djcReplyFields_(thread.messages,rec.email,rec.at,q));
    up.emailReplyCheckedAt=djcIso_(Date.now());
  }
  if(Object.keys(up).length)djcSet_(table,rowNum,up,'gmailMessageId',q.gmailMessageId);
  return ack;
}
function djcSweep_(table,max){
  var props=PropertiesService.getScriptProperties(), rows=table.rows, n=rows.length, processed=0, failed=0,lastError='',scanned=0;
  if(!n)return {processed:0,failed:0};
  var cursor=Number(props.getProperty('DJC_SYNC_CURSOR')||0);if(!Number.isSafeInteger(cursor)||cursor<0)cursor=0;
  while(scanned<n && processed+failed<max){
    var index=cursor%n,q=djcRecord_(table,rows[index]);cursor=(index+1)%n;scanned++;
    if(q.gmailMessageId && ['SENT','SENDING','DELIVERY_FAILURE_OBSERVED','NEEDS_REVIEW'].includes(String(q.status))){
      try {djcSync_(table,index+2,q,true);processed++;}
      catch(e){ failed++;lastError=djcError_(e);if(/^RECEIPT_HTTP_(429|5\d\d|401|403)/.test(lastError))break; }
    }
  }
  props.setProperty('DJC_SYNC_CURSOR',String(cursor));
  return {processed:processed,failed:failed,lastError:lastError};
}
function djcError_(e){
  var txt=String(e && e.message||e||'');
  return /^[A-Z][A-Z_0-9]{1,80}$/.test(txt)?txt:'EXTERNAL_SERVICE_UNAVAILABLE';
}
function djcClaimed_(email,props){
  return Array.from(new Set([email,djcAlias_(email)])).some(function(addr){
    return !!props.getProperty('KONG_CLAIM_'+djcHash_(addr)) ||
      (typeof kongClaimKey==='function' && !!props.getProperty(kongClaimKey(addr)));
  });
}
function djcSend_(table,c){
  var props=PropertiesService.getScriptProperties(), key='KONG_CLAIM_'+djcHash_(c.email);
  if(djcClaimed_(c.email,props))return {skipped:true};
  var token=Utilities.getUuid(), id='DJC_'+Utilities.getUuid(), msg=djcMessage_(c,token);
  var stamp=djcIso_(Date.now()),q={recipient:c.email,artist:c.name,country:c.country,language:msg.language,evidenceUrl:c.evidence,
    verified:true,approved:true,type:'DJ',status:'SENDING',subject:msg.subject,body:msg.body,attemptId:id,attemptAt:stamp,trackingToken:token,
    identityDirectVerified:true,mailboxClass:'DIRECT_ARTIST',eligibilityStatus:'CONFIRMED_DIRECT',eligibilityEvidenceId:c.proof};
  var raw=djcMime_(c.email,msg);
  // Persistent claim and Queue BEFORE delivery. Never hand READY to a second clock.
  var row=djcAdd_(table,q);
  props.setProperty(key,id);
  if(typeof kongClaimKey==='function' && kongClaimKey(c.email)!==key)props.setProperty(kongClaimKey(c.email),id);
  if(typeof kongRecordAttempt==='function')kongRecordAttempt(Date.now());
  var sent;
  try {
    sent=Gmail.Users.Messages.send({raw:raw},'me');
    if(!sent || !/^[0-9a-f]{8,40}$/i.test(String(sent.id||'')))throw Error('GMAIL_ACK_UNCERTAIN');
  } catch(e){
    props.setProperty('DJC_PAUSED_ERROR','GMAIL_SEND_REQUIRES_REVIEW');
    // Never put an uncertain attempt back in the send pool.
    djcSet_(table,row,{status:'NEEDS_REVIEW',error:'GMAIL_SEND_REQUIRES_REVIEW'},'attemptId',id);
    throw Error('GMAIL_SEND_REQUIRES_REVIEW');
  }
  q.gmailMessageId=String(sent.id);
  // If any subsequent write fails this ID permits receipt reconciliation only.
  props.setProperty('DJC_LAST_ACK',JSON.stringify({attemptId:id,messageId:q.gmailMessageId}));
  djcSet_(table,row,{gmailMessageId:q.gmailMessageId},'attemptId',id);
  var when=sent.internalDate?Number(sent.internalDate):Date.now();
  q.status='SENT';q.sentAt=djcIso_(when);q.emailContactedAt=q.sentAt;
  djcSet_(table,row,{sentAt:q.sentAt,emailContactedAt:q.sentAt,status:'SENT'},'attemptId',id);
  props.deleteProperty('DJC_LAST_ACK');
  var sync=true;
  try{djcSync_(table,row,q,false);}catch(e){sync=false;props.setProperty('DJC_SYNC_ERROR',djcError_(e));}
  return {sent:true,synced:sync,record:q};
}
function djcRecover_(table){
  var props=PropertiesService.getScriptProperties(), raw=props.getProperty('DJC_LAST_ACK');
  if(raw){
    var a=JSON.parse(raw),matches=[];
    table.rows.forEach(function(line,i){if(line[table.cols.attemptId]===a.attemptId)matches.push(i);});
    if(matches.length!==1||!/^[0-9a-f]{8,40}$/i.test(a.messageId))throw Error('AMBIGUOUS_LOCAL_ACK');
    var pos=matches[0],q=djcRecord_(table,table.rows[pos]);if(q.gmailMessageId&&q.gmailMessageId!==a.messageId)throw Error('LOCAL_ACK_CONFLICT');
    q.gmailMessageId=a.messageId;var ev=djcVerifiedReceipt_(q);
    djcSet_(table,pos+2,{gmailMessageId:a.messageId,sentAt:ev.payload.sentAt,emailContactedAt:ev.payload.sentAt,status:'SENT'},'attemptId',q.attemptId);
    table.rows[pos][table.cols.gmailMessageId]=a.messageId;table.rows[pos][table.cols.status]='SENT';table.rows[pos][table.cols.sentAt]=ev.payload.sentAt;
    props.deleteProperty('DJC_LAST_ACK');
  }
  // A crash after the durable claim but before the Gmail ID is unknown, even if no message was submitted.
  table.rows.forEach(function(line,i){
    var q=djcRecord_(table,line);
    if(/^DJC_/.test(q.attemptId)&&q.status==='SENDING'&&!q.gmailMessageId){
      props.setProperty('DJC_PAUSED_ERROR','GMAIL_SEND_REQUIRES_REVIEW');
      djcSet_(table,i+2,{status:'NEEDS_REVIEW',error:'INTERRUPTED_NO_GMAIL_ID'},'attemptId',q.attemptId);
    }
  });
}
function djcWithLock_(fn){
  var lock=LockService.getScriptLock();if(!lock.tryLock(3000))return {busy:true};
  try {return fn();} finally {lock.releaseLock();}
}
function djcLiveReady_(){djcIdentity_();djcRequest_('get');djcLinksReady_();}
function kongDjCampaignDryRun(){
  return djcWithLock_(function(){
    djcLiveReady_();var q=djcQueue_(),src=djcSource_(q),rows=q.rows.map(function(r){return djcRecord_(q,r);});
    var result={eligibleBeforeGmail:src.candidates.length,review:src.heldForReview,alreadyQueued:src.alreadyProcessedOrQueued,budget:djcBudget_(rows,Date.now()),hourly:DJC.maxHour,daily:DJC.maxDay};
    console.log(JSON.stringify(result));return result;
  });
}
function kongDjCampaignEnable(){
  return djcWithLock_(function(){
    djcLiveReady_();var q=djcQueue_(),src=djcSource_(q);
    if(!src.candidates.length)throw Error('NO_REVIEWED_CANDIDATES');
    djcRecover_(q);
    var p=PropertiesService.getScriptProperties();
    if(p.getProperty('DJC_PAUSED_ERROR'))throw Error('CAMPAIGN_REVIEW_REQUIRED');
    var clocks=ScriptApp.getProjectTriggers().filter(function(t){return t.getHandlerFunction()===DJC.clock;});
    if(clocks.length>1)throw Error('DUPLICATE_CAMPAIGN_CLOCKS');
    if(!clocks.length)ScriptApp.newTrigger(DJC.clock).timeBased().everyMinutes(10).create();
    p.deleteProperty('DJC_SEND_COMPLETE'); p.setProperty('DJC_ENABLED','true'); console.log('KONG DJ campaign clock enabled; 10/run, 50/rolling hour, 400/rolling 24 hours.');
    return {enabled:true};
  });
}
function kongDjCampaignPause(){
  return djcWithLock_(function(){
    var p=PropertiesService.getScriptProperties();p.setProperty('DJC_ENABLED','false');
    ScriptApp.getProjectTriggers().filter(function(t){return t.getHandlerFunction()===DJC.clock;}).forEach(function(t){ScriptApp.deleteTrigger(t);});
    return {enabled:false};
  });
}
function kongDjCampaignSyncTen(){
  return djcWithLock_(function(){djcIdentity_();djcRequest_('get');var q=djcQueue_();djcRecover_(q);var res=djcSweep_(q,10);console.log(JSON.stringify(res));return res;});
}
function kongDjCampaignTick(){
  return djcWithLock_(function(){
    var props=PropertiesService.getScriptProperties();if(props.getProperty('DJC_ENABLED')!=='true')return {enabled:false};
    var start=Date.now();djcIdentity_();djcRequest_('get');var queue=djcQueue_();djcRecover_(queue);
    var sync=djcSweep_(queue,3),summary={sent:0,held:0,synced:0,reconciled:sync,finished:false};
    if(sync.failed || props.getProperty('DJC_PAUSED_ERROR')){console.log(JSON.stringify(summary));return summary;}
    if(props.getProperty('DJC_SEND_COMPLETE')==='true'){summary.finished=true;return summary;}
    var rows=queue.rows.map(function(x){return djcRecord_(queue,x);});
    // Legacy READY rows remain exclusively owned by the original sender and its grant/interlock.
    if(rows.some(function(r){return r.status==='READY' && !r.attemptId;})){summary.legacyQueueActive=true;return summary;}
    if(!djcBudget_(rows,Date.now()).remaining){summary.rateLimited=true;return summary;}
    djcLinksReady_();
    var src=djcSource_(queue);
    for(var i=0;i<src.candidates.length && summary.sent<DJC.maxRun && Date.now()-start<220000;i++){
      var room=djcBudget_(rows,Date.now());if(!room.remaining)break;
      var c=src.candidates[i];
      if(djcClaimed_(c.email,props)||djcHistoryBlock_(c.email)){
        djcSet_(src.table,c.sourceRow,{status:'HISTORY_OR_SUPPRESSION'},'email',c.email);summary.held++;continue;
      }
      var result=djcSend_(queue,c);
      if(result.sent){
        summary.sent++;rows.push(result.record);
        djcSet_(src.table,c.sourceRow,{status:'SENT'},'email',c.email);
        if(result.synced)summary.synced++;else break;
      }
    }
    if(!src.candidates.length){summary.finished=true;props.setProperty('DJC_SEND_COMPLETE','true');}
    props.setProperty('DJC_LAST_RESULT',JSON.stringify({at:djcIso_(Date.now()),result:summary}));
    console.log(JSON.stringify(summary));return summary;
  });
}
