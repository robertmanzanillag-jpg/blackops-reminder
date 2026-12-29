// Install once from the KONG sender account. Only this handler owns retry triggers.
function kongDjActivationInstall() {
  djcIdentity_();
  return djcWithLock_(function () {
    var props = PropertiesService.getScriptProperties();
    if (props.getProperty('DJA_DONE')) return {complete:true};
    var clocks = djaClocks_();
    if (!clocks.length) ScriptApp.newTrigger('kongDjActivationRetry').timeBased().everyMinutes(10).create();
    console.log('KONG activation retry scheduled every 10 minutes');
    return {scheduled:true};
  });
}

function djaClocks_() {
  return ScriptApp.getProjectTriggers().filter(function(t){return t.getHandlerFunction() === 'kongDjActivationRetry';});
}

function djaProveApple_() {
  var path = '/i/dj/' + Utilities.getUuid() + '/app';
  var url = 'https://kongnightlife.com' + path;
  var options = {followRedirects:false, muteHttpExceptions:true};
  var page = UrlFetchApp.fetch(url, options);
  var form = '<form method="post" action="' + path + '"><button name="action" value="continue">';
  if (page.getResponseCode() !== 200 || page.getContentText().indexOf(form) < 0) throw Error('APPLE_FORM_UNAVAILABLE');
  var redirect = UrlFetchApp.fetch(url, {method:'post', contentType:'application/x-www-form-urlencoded',
    payload:'action=continue', followRedirects:false, muteHttpExceptions:true});
  var headers = redirect.getHeaders();
  var expected = 'https://apps.apple.com/app/apple-store/id6758533221?pt=128330475&ct=KONG-DJ-Outreach&mt=8';
  if (redirect.getResponseCode() !== 303 || (headers.Location || headers.location) !== expected) throw Error('APPLE_CAMPAIGN_REDIRECT_PENDING');
}

function djaHistory_(props) {
  return djcWithLock_(function () {
    var ids = DJA_HISTORY_IDS;
    var cursor = Number(props.getProperty('DJA_HISTORY_COUNT') || 0);
    if (!Number.isInteger(cursor) || cursor < 0 || cursor > ids.length) throw Error('ACTIVATION_CURSOR_INVALID');
    var table = djcQueue_();
    for (var stop=Math.min(cursor+10,ids.length); cursor<stop; cursor++) {
      var matches=[];
      table.rows.forEach(function(r,i){
        var row=djcRecord_(table,r);
        if (String(row.gmailMessageId)===ids[cursor]) matches.push({n:i+2,q:row});
      });
      if (matches.length!==1) throw Error('HISTORICAL_RECEIPT_ROW_MISMATCH');
      djcSync_(table,matches[0].n,matches[0].q,true);
      props.setProperty('DJA_HISTORY_COUNT',String(cursor+1));
    }
    return {synced:cursor,total:ids.length};
  });
}

function kongDjActivationRetry() {
  var lock=LockService.getUserLock();
  if (!lock.tryLock(500)) return {busy:true};
  var props=PropertiesService.getScriptProperties();
  try {
    if (!props.getProperty('DJA_DONE')) {
      djcIdentity_();
      if(props.getProperty('DJC_PAUSED_ERROR')) throw Error('CAMPAIGN_REVIEW_REQUIRED');
      djaProveApple_();
      if (!props.getProperty('DJA_ENABLE_STARTED')) {
        var dry=kongDjCampaignDryRun();
        if(dry.busy) return dry;
        if(!(dry.eligibleBeforeGmail>0) || dry.hourly!==50 || dry.daily!==400) throw Error('DRY_RUN_NOT_READY');
        var history=djaHistory_(props);
        console.log(JSON.stringify(history));
        if(history.busy || history.synced<history.total) return history;
        props.setProperty('DJA_ENABLE_STARTED','true');
      }
      if (props.getProperty('DJC_ENABLED')!=='true') {
        if (props.getProperty('DJA_ENABLED')) throw Error('CAMPAIGN_PAUSED');
        var enabled=kongDjCampaignEnable();
        if (!enabled.enabled) return enabled;
      }
      props.setProperty('DJA_ENABLED','true');
      // Persist handoff before first tick. The normal ten-minute worker handles interrupted ticks.
      props.setProperty('DJA_DONE',new Date().toISOString());
      var first=kongDjCampaignTick();
      console.log(JSON.stringify({activation:'enabled',firstTick:first}));
    }
    djaClocks_().forEach(function(t){ScriptApp.deleteTrigger(t);});
    return {enabled:props.getProperty('DJC_ENABLED')==='true',history:Number(props.getProperty('DJA_HISTORY_COUNT'))};
  } catch(e) {
    console.log(JSON.stringify({activation:'retry',reason:djcError_(e)}));
    throw e;
  } finally {lock.releaseLock();}
}

var DJA_HISTORY_IDS = ["1a0f99c5cbafd319", "1a0f9f7f21152109", "1a0f9f7faa61917c", "1a0f9f8079d66845", "1a0fa0128f3801f3", "1a0fa01327d354ab", "1a0fa013a3786727", "1a0fa01410e2bc67", "1a0fa0149554a3dc", "1a0f9735958303e0", "1a0f97754fce0789", "1a122341c0891331", "1a12274d3f2f5578", "1a122759cbdb7b3b", "1a122947716f1705", "1a1229581fbe0dc2", "1a217f83d32f6d8b", "1a22fdbcb7451df5", "1a22fdeb22220805", "1a22fded413f87ed", "1a22fdeeb5265280", "1a22fdf00a63ad0f", "1a22fdf270b192df", "1a22fdf49e1629a5", "1a22fdf62641ef7c"];
