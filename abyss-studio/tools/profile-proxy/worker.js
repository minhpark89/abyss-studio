importScripts('config.js');
let active;
async function synchronize(canRestore=true){
  const token=await (await fetch(chrome.runtime.getURL('pairing.json'))).json();
  const headers={Authorization:'Bearer '+token};
  for(const origin of origins){
    const url=origin+'/api/studio/profile-proxy/sync?profile='+encodeURIComponent(profileKey);
    let data;
    try{
      const response=await fetch(url,{headers,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(4000)});
      if(!response.ok)continue;
      data=await response.json();
      if(typeof data.revision!=='string' || !('value' in data))continue;
    }catch{continue;}
    let ok=false;
    try{
      const settings=chrome.proxy.settings;
      const current=await settings.get({incognito:false});
      if(!data.value){
        if(current.levelOfControl==='controlled_by_this_extension')await settings.clear({scope:'regular'});
        ok=(await settings.get({incognito:false})).levelOfControl!=='controlled_by_this_extension';
      }else if(['controllable_by_this_extension','controlled_by_this_extension'].includes(current.levelOfControl)){
        const sameProxy=value=>value?.mode==='fixed_servers' &&
          ['scheme','host','port'].every(k=>value.rules?.singleProxy?.[k]===data.value.rules.singleProxy[k]) &&
          JSON.stringify(value.rules?.bypassList)===JSON.stringify(data.value.rules.bypassList);
        if(current.levelOfControl!=='controlled_by_this_extension' || !sameProxy(current.value))
          await settings.set({value:data.value,scope:'regular'});
        const applied=await settings.get({incognito:false});
        ok=applied.levelOfControl==='controlled_by_this_extension' && sameProxy(applied.value);
      }
    }finally{
      await fetch(url,{method:'POST',headers:{...headers,'Content-Type':'application/json'},
        body:JSON.stringify({revision:data.revision,ok}),redirect:'error',signal:AbortSignal.timeout(4000)});
    }
    return;
  }
  if(canRestore && typeof recoveryHost==='string'){
    const reply=await chrome.runtime.sendNativeMessage(recoveryHost,{action:'restore'});
    if(reply?.ready)await synchronize(false);
  }
}
function sync(){
  if(!active)active=synchronize().catch(()=>{}).finally(()=>{active=null;});
  return active;
}
async function start(){
  if(!await chrome.alarms.get('sync'))await chrome.alarms.create('sync',{periodInMinutes:0.5});
  return sync();
}
chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name==='sync')return sync();});
start();
