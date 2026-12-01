function prepareKongDjCampaignConnection() {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var props = PropertiesService.getScriptProperties();
    var key = props.getProperty('DJ_RECEIPT_INGEST_KEY');
    if (!key) {
      key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
      props.setProperty('DJ_RECEIPT_INGEST_KEY', key);
    }
    var hash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, key, Utilities.Charset.UTF_8);
    console.log('KONG verified sender digest ' + hash.map(function(b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join(''));
  } finally {
    lock.releaseLock();
  }
}
