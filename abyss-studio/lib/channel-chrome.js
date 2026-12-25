import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {availableProfiles,chromeExecutable} from './native-profiles.js';
import {monitorIdentities} from './channel-monitor.js';
import {parseProxy,proxySecret,startChromeProxy} from './chrome-proxy.js';
import {checkProxiesBatch,checkProxy} from './proxy-checker.js';
import {
  RESERVED_DEDICATED_DIRS,
  channelChromeRoot,
  closeDedicatedChrome,
  getChromeProcessSnapshot,
  invalidateChromeProcessCache,
  isPersonalChromeDir,
  isValidDedicatedDir,
  normalizeDirPath,
  personalChromeLocalAppData,
} from './chrome-process.js';
import {extensionDir,prepareProfileExtension,profileConnection,profileNetwork,releaseProfileRelay} from './profile-proxy.js';
import {youtubeAction} from './youtube-dashboard.js';

const opening=new Set(),bridges=new Map();
const colors=new Set(['teal','blue','violet','amber','rose']);
const CODEX_MODES=new Set(['off','draft_only']);

function stopBridge(bridgeKey,bridge){
  if(!bridge)return Promise.resolve();
  if(bridge._watchTimer){clearInterval(bridge._watchTimer);bridge._watchTimer=null;}
  if(bridges.get(bridgeKey)===bridge)bridges.delete(bridgeKey);
  return bridge.close().catch(()=>{});
}

function attachBridgeLifecycle(bridgeKey,owned,folder){
  const prev=bridges.get(bridgeKey);
  if(prev && prev!==owned)stopBridge(bridgeKey,prev);
  owned._openedAt=Date.now();
  owned._absentStreak=0;
  owned._folder=folder?normalizeDirPath(folder):(owned._folder || '');
  bridges.set(bridgeKey,owned);
  if(owned._watchTimer)return;
  // Windows Chrome launched from an elevated shell immediately exits its launcher PID
  // while spawning a non-elevated browser (--do-not-de-elevate). Never close the local
  // auth-proxy bridge on launcher exit; only reap it after a 60s grace window AND
  // 3 consecutive 20s polls confirming 0 live processes remain for this user-data-dir.
  owned._watchTimer=setInterval(async()=>{
    if(bridges.get(bridgeKey)!==owned){
      if(owned._watchTimer){clearInterval(owned._watchTimer);owned._watchTimer=null;}
      return;
    }
    if(Date.now()-(owned._openedAt || 0)<60_000)return;
    if(!owned._folder)return;
    try{
      const snap=await getChromeProcessSnapshot({fresh:true});
      if(snap.dedicatedByDir.has(owned._folder)){
        owned._absentStreak=0;
        return;
      }
      owned._absentStreak=(owned._absentStreak || 0)+1;
      if(owned._absentStreak>=3){
        await stopBridge(bridgeKey,owned);
      }
    }catch{}
  },20_000);
  owned._watchTimer.unref?.();
}

export const RESERVED_DIRS=RESERVED_DEDICATED_DIRS;

const conflict=()=>Object.assign(Error('Cấu hình Chrome hoặc proxy vừa thay đổi. Tải lại để xem bản mới.'),{status:409});
const personalCloseRefusal=()=>Object.assign(
  Error('Không thể tự đóng hồ sơ Chrome cá nhân của PC vì mọi hồ sơ cá nhân dùng chung một tiến trình Google\\Chrome\\User Data — đóng tự động sẽ tắt toàn bộ tab cá nhân đang mở của bạn. Hãy tự đóng cửa sổ đó trực tiếp trên Chrome.'),
  {status:403},
);
const personalDeleteRefusal=()=>Object.assign(
  Error('Không được xóa hồ sơ Chrome cá nhân của PC từ Abyss Studio.'),
  {status:403},
);

function chromeBase(){
  return channelChromeRoot({localAppData:process.env.LOCALAPPDATA});
}

function settingsFile(id,group='settings'){
  if(!/^[\w-]+$/.test(id))throw Error('Mã kênh hoặc hồ sơ không hợp lệ.');
  return path.join(chromeBase(),group,id+'.json');
}

function isValidNewDedicatedId(id){
  return typeof id==='string' &&
    /^[a-z0-9][a-z0-9_-]{1,47}$/.test(id) &&
    !id.startsWith('pc-chrome-') &&
    !RESERVED_DEDICATED_DIRS.has(id);
}

function isSafeDedicatedSegment(id){
  return typeof id==='string' &&
    /^[\w-]+$/.test(id) &&
    !id.toLowerCase().startsWith('pc-chrome-') &&
    !RESERVED_DEDICATED_DIRS.has(id.toLowerCase());
}

function slugifyProfileId(name,existingIds){
  let base=String(name || '')
    .replace(/đ/g,'d').replace(/Đ/g,'d')
    .normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g,'-')
    .replace(/-+/g,'-')
    .replace(/^[-_]+|[-_]+$/g,'')
    .slice(0,40);
  if(base.length<2 || !/^[a-z0-9]/.test(base) || base.startsWith('pc-chrome-') || RESERVED_DEDICATED_DIRS.has(base)){
    base='profile-'+(base || randomUUID().slice(0,6));
  }
  base=base.slice(0,42);
  let candidate=base;
  let n=2;
  while(existingIds.has(candidate) || !isValidNewDedicatedId(candidate)){
    candidate=`${base.slice(0,42)}-${n++}`;
  }
  return candidate;
}

function readJsonSafe(file,fallback=null){
  try{return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}
  catch(e){if(e.code==='ENOENT')return fallback;throw e;}
}

function writeJsonAtomic(file,data){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const tmp=file+'.'+randomUUID()+'.tmp';
  try{
    fs.writeFileSync(tmp,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
    fs.renameSync(tmp,file);
  }finally{fs.rmSync(tmp,{force:true});}
}

function normalizeTags(input){
  if(input===undefined || input===null)return [];
  const rawList=Array.isArray(input)?input:String(input).split(',');
  const out=[];
  const seen=new Set();
  for(const item of rawList){
    const tag=String(item ?? '').trim().replace(/\s+/g,' ');
    if(!tag)continue;
    if(tag.length>32)throw Error('Mỗi nhãn (tag) tối đa 32 ký tự.');
    const key=tag.toLowerCase();
    if(seen.has(key))continue;
    seen.add(key);
    out.push(tag);
    if(out.length>=12)break;
  }
  return out;
}

function normalizeNote(input){
  if(input===undefined || input===null)return '';
  const text=String(input).trim();
  if(text.length>400)throw Error('Ghi chú tối đa 400 ký tự.');
  return text;
}

function normalizeName(input){
  const text=String(input ?? '').trim();
  if(text.length<1 || text.length>80)throw Error('Tên hồ sơ cần từ 1 đến 80 ký tự.');
  return text;
}

function sanitizeLastProxyCheck(raw){
  if(!raw || typeof raw!=='object')return null;
  return {
    ok:Boolean(raw.ok),
    ip:typeof raw.ip==='string'?raw.ip:null,
    country:typeof raw.country==='string'?raw.country:null,
    countryCode:typeof raw.countryCode==='string'?raw.countryCode:null,
    city:typeof raw.city==='string'?raw.city:null,
    isp:typeof raw.isp==='string'?raw.isp:null,
    protocol:typeof raw.protocol==='string'?raw.protocol:'direct',
    latencyMs:Number.isFinite(Number(raw.latencyMs))?Number(raw.latencyMs):0,
    checkedAt:typeof raw.checkedAt==='string'?raw.checkedAt:null,
    error:typeof raw.error==='string'?raw.error:null,
  };
}

function saved(channel){
  try{return JSON.parse(fs.readFileSync(settingsFile(channel.id),'utf8'));}
  catch(e){if(e.code!=='ENOENT')throw e;}
  const weather=channel.id==='weather-casebook' && channel.yt==='UCrTkobPvAIWmyQMqqojUOnA';
  return {mode:'existing',profile:weather?'pc-chrome-profile-33':'',proxy:'',revision:''};
}

function dedicatedRecord(id){
  if(!isSafeDedicatedSegment(id))return null;
  return readJsonSafe(settingsFile(id,'dedicated'),null);
}

function listDedicatedRecords(){
  const dir=path.join(chromeBase(),'dedicated');
  if(!fs.existsSync(dir))return [];
  const rows=[];
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
    if(!entry.isFile() || !entry.name.endsWith('.json'))continue;
    const id=entry.name.slice(0,-5);
    if(!isSafeDedicatedSegment(id))continue;
    try{
      const rec=readJsonSafe(path.join(dir,entry.name),null);
      if(rec && typeof rec==='object')rows.push({id,record:rec});
    }catch{}
  }
  return rows;
}

function secretDirName(owner){
  if(owner.kind==='dedicated' || owner.isDedicated)return 'dedicated-credentials';
  if(owner.isProfile || owner.kind==='existing')return 'profile-credentials';
  return 'credentials';
}

function secretFile(owner,key){
  if(!/^[0-9a-f-]{36}$/.test(key))throw Error('Thông tin xác thực proxy đã lưu không hợp lệ.');
  return path.join(chromeBase(),secretDirName(owner),owner.id,key+'.bin');
}

function profileRecord(key){
  const file=settingsFile(key,'profiles');
  try{return JSON.parse(fs.readFileSync(file,'utf8'));}
  catch(e){if(e.code!=='ENOENT')throw e;return {proxy:'',revision:''};}
}

function publicSettings(record){
  if(record.mode==='dedicated' && record.dedicatedId){
    const ded=dedicatedRecord(record.dedicatedId);
    if(ded){
      return {
        mode:'dedicated',
        profile:'',
        dedicatedId:record.dedicatedId,
        proxy:ded.proxy || '',
        revision:record.revision || '',
        hasProxyAuth:Boolean(ded.proxyKey),
        proxyColor:colors.has(ded.proxyColor)?ded.proxyColor:'teal',
      };
    }
  }
  return {
    mode:record.mode,
    profile:record.profile || '',
    proxy:record.proxy || '',
    revision:record.revision || '',
    hasProxyAuth:Boolean(record.proxyKey),
    proxyColor:colors.has(record.proxyColor)?record.proxyColor:'teal',
  };
}

function networkSummary(record){
  const {proxy,hasProxyAuth,proxyColor,revision}=publicSettings(record);
  return {proxy,hasProxyAuth,proxyColor,revision};
}

function findProfile(key){
  const profile=availableProfiles().find(p=>p.key===key);
  if(!profile)throw Error('Chọn một hồ sơ Chrome có trên PC.');
  return profile;
}

function defaultRunning(kind){
  return {
    open:false,
    pid:null,
    ramMB:0,
    processCount:0,
    sharedProcess:kind==='existing',
    proxyArg:null,
    proxyDrift:false,
    canClose:kind==='dedicated',
  };
}

function buildInventorySync(channels,pcProfiles){
  const savedByChannel=new Map(channels.map(c=>[c.id,saved(c)]));
  const dedicatedEntries=new Map();

  for(const {id,record} of listDedicatedRecords()){
    dedicatedEntries.set(id,{source:'dedicated',id,record});
  }

  // Auto-discover legacy channel dedicated settings ONLY when the channel is actively set to mode==='dedicated'.
  // Never surface unused/empty placeholder folders under ChannelChrome/<slug> above real PC Chrome profiles!
  for(const c of channels){
    if(dedicatedEntries.has(c.id))continue;
    if(!isSafeDedicatedSegment(c.id))continue;
    const rec=savedByChannel.get(c.id);
    if(rec.mode==='dedicated' && !rec.dedicatedId && !rec.deletedDedicated){
      dedicatedEntries.set(c.id,{source:'legacy-channel',id:c.id,channel:c,record:rec});
    }
  }

  // Map profileId -> bound channels
  const boundByProfile=new Map();
  const bind=(profileId,ch)=>{
    if(!profileId)return;
    let list=boundByProfile.get(profileId);
    if(!list){list=[];boundByProfile.set(profileId,list);}
    list.push(ch);
  };
  for(const c of channels){
    const rec=savedByChannel.get(c.id);
    if(rec.mode==='existing' && rec.profile){
      bind(rec.profile,c);
    }else if(rec.mode==='dedicated'){
      const targetId=(rec.dedicatedId && dedicatedEntries.has(rec.dedicatedId))?rec.dedicatedId:c.id;
      bind(targetId,c);
    }
  }

  const inventory=[];
  for(const entry of dedicatedEntries.values()){
    const rec=entry.record || {};
    const bound=boundByProfile.get(entry.id) || [];
    const primary=bound[0] || null;
    const isDefaultChannelDir=channels.some(c=>c.id===entry.id);
    inventory.push({
      id:entry.id,
      name:rec.name || (entry.channel?`${entry.channel.title} (Chrome riêng)`:entry.id),
      kind:'dedicated',
      directory:null,
      dataDir:path.join(chromeBase(),entry.id),
      channelId:primary?.id || null,
      channelIds:bound.map(c=>c.id),
      channelTitle:primary?.title || null,
      channelYt:primary?.yt || null,
      proxy:rec.proxy || '',
      hasProxyAuth:Boolean(rec.proxyKey),
      proxyColor:colors.has(rec.proxyColor)?rec.proxyColor:'teal',
      connection:'dedicated',
      tags:normalizeTags(rec.tags),
      note:typeof rec.note==='string'?rec.note:'',
      codexAutomation:rec.codexAutomation==='draft_only'?'draft_only':'off',
      lastProxyCheck:sanitizeLastProxyCheck(rec.lastProxyCheck),
      running:defaultRunning('dedicated'),
      revision:rec.revision || '',
      createdAt:rec.createdAt || null,
      updatedAt:rec.updatedAt || null,
      canClose:true,
      canDelete:true,
      isDefaultChannelDir,
      sharedProxyCount:0,
      sharedWithProfiles:[],
      sharedWithChannels:[],
    });
  }

  for(const p of pcProfiles){
    const rec=profileRecord(p.key);
    const bound=boundByProfile.get(p.key) || [];
    const primary=bound[0] || null;
    inventory.push({
      id:p.key,
      name:rec.name || p.name || p.directory,
      email:p.email || '',
      kind:'existing',
      directory:p.directory,
      dataDir:null,
      channelId:primary?.id || null,
      channelIds:bound.map(c=>c.id),
      channelTitle:primary?.title || null,
      channelYt:primary?.yt || null,
      proxy:rec.proxy || '',
      hasProxyAuth:Boolean(rec.proxyKey),
      proxyColor:colors.has(rec.proxyColor)?rec.proxyColor:'teal',
      connection:p.connection || profileConnection(p.key,rec.revision || ''),
      tags:normalizeTags(rec.tags),
      note:typeof rec.note==='string'?rec.note:'',
      codexAutomation:'off',
      lastProxyCheck:sanitizeLastProxyCheck(rec.lastProxyCheck),
      running:defaultRunning('existing'),
      revision:rec.revision || '',
      createdAt:null,
      updatedAt:rec.updatedAt || null,
      canClose:false,
      canDelete:false,
      isDefaultChannelDir:false,
      sharedProxyCount:0,
      sharedWithProfiles:[],
      sharedWithChannels:[],
    });
  }

  // Shared-proxy warning detection (same non-empty proxy used by 2+ profiles or 2+ channels).
  const byProxy=new Map();
  for(const item of inventory){
    if(!item.proxy)continue;
    const key=item.proxy.toLowerCase();
    let bucket=byProxy.get(key);
    if(!bucket){bucket={proxy:item.proxy,items:[]};byProxy.set(key,bucket);}
    bucket.items.push(item);
  }
  const sharedProxyWarnings=[];
  for(const bucket of byProxy.values()){
    const profileIds=bucket.items.map(i=>i.id);
    const channelIds=[...new Set(bucket.items.flatMap(i=>i.channelIds))];
    const isShared=profileIds.length>=2 || channelIds.length>=2;
    for(const item of bucket.items){
      item.sharedProxyCount=profileIds.length;
      if(isShared){
        item.sharedWithProfiles=profileIds.filter(pid=>pid!==item.id);
        item.sharedWithChannels=channelIds.filter(cid=>!item.channelIds.includes(cid) || item.channelIds.length>=2);
      }
    }
    if(isShared){
      sharedProxyWarnings.push({
        proxy:bucket.proxy,
        profileIds,
        channelIds,
        count:profileIds.length,
      });
    }
  }

  const codexDelegation={
    supported:true,
    eligibleProfileIds:inventory
      .filter(p=>p.kind==='dedicated' && p.codexAutomation==='draft_only' && Boolean(p.channelId))
      .map(p=>p.id),
    mode:'draft_only',
    rules:{
      personalChromeBlocked:true,
      requiresDedicatedProfile:true,
      requiresOptIn:true,
      humanPublishGate:true,
      abortOnAuthChallenge:true,
    },
  };

  return {inventory,sharedProxyWarnings,codexDelegation,dedicatedEntries};
}

function readProfileSecretRaw(profileId,kind){
  if(kind==='existing'){
    const rec=profileRecord(profileId);
    if(!rec.proxyKey)return '';
    return proxySecret('open',fs.readFileSync(secretFile({id:profileId,isProfile:true},rec.proxyKey))).toString('utf8');
  }
  const ded=dedicatedRecord(profileId);
  if(ded){
    if(!ded.proxyKey)return '';
    return proxySecret('open',fs.readFileSync(secretFile({id:profileId,isDedicated:true},ded.proxyKey))).toString('utf8');
  }
  const chRec=readJsonSafe(settingsFile(profileId,'settings'),null);
  if(chRec?.proxyKey){
    return proxySecret('open',fs.readFileSync(secretFile({id:profileId},chRec.proxyKey))).toString('utf8');
  }
  return '';
}

export function preparePcExtension(key,port){return prepareProfileExtension(findProfile(key),port);}
export function pcNetwork(key){
  const record=profileRecord(key);
  return profileNetwork(key,record,()=>proxySecret('open',fs.readFileSync(secretFile({id:key,isProfile:true},record.proxyKey))).toString('utf8'));
}

export function chromeSettings(id){
  const channels=monitorIdentities();
  const channel=id?channels.find(c=>c.id===id):channels[0];
  if(!channel)throw Object.assign(Error('Không tìm thấy kênh.'),{status:404});
  const profiles=availableProfiles().map(p=>{
    const network=networkSummary(profileRecord(p.key));
    return {...p,...network,connection:profileConnection(p.key,network.revision)};
  });
  const bindings=channels.map(c=>{
    const row=publicSettings(saved(c));
    const network=row.mode==='existing' && profiles.find(p=>p.key===row.profile);
    return {id:c.id,title:c.title,...row,...(network && {proxy:network.proxy,hasProxyAuth:network.hasProxyAuth,proxyColor:network.proxyColor})};
  });
  const {inventory,sharedProxyWarnings,codexDelegation}=buildInventorySync(channels,profiles);
  return {
    channel,
    channels:channels.map(c=>({id:c.id,title:c.title,yt:c.yt || null})),
    supportsAuthenticatedProxy:true,
    supportsProfileProxy:true,
    supportsUnlinkedStudio:true,
    supportsInventory:true,
    supportsSocks5Auth:true,
    profiles,
    bindings,
    settings:publicSettings(saved(channel)),
    inventory,
    sharedProxyWarnings,
    codexDelegation,
  };
}

function currentDedicatedProxyKey(profileId){
  const ded=dedicatedRecord(profileId);
  if(ded)return ded.proxyKey || '';
  const chRec=readJsonSafe(settingsFile(profileId,'settings'),null);
  return chRec?.proxyKey || '';
}

export async function liveChromeStatus({fresh=false,processSnapshot=null}={}){
  const snap=processSnapshot || await getChromeProcessSnapshot({fresh});
  const channels=monitorIdentities();
  const pcProfiles=availableProfiles().map(p=>{
    const network=networkSummary(profileRecord(p.key));
    return {...p,...network,connection:profileConnection(p.key,network.revision)};
  });
  const {inventory}=buildInventorySync(channels,pcProfiles);

  let dedicatedOpenCount=0;
  let dedicatedTotalRamMB=0;
  const byId={};

  for(const item of inventory){
    if(item.kind==='dedicated'){
      const proc=item.dataDir?snap.dedicatedByDir.get(normalizeDirPath(item.dataDir)):null;
      if(proc){
        const activeBridge=bridges.get(item.id) || (item.channelId?bridges.get(item.channelId):null);
        let proxyDrift=false;
        if(item.hasProxyAuth){
          const expectedKey=currentDedicatedProxyKey(item.id);
          proxyDrift=!activeBridge || activeBridge.key!==expectedKey || (proc.proxyArg || '')!==activeBridge.address;
        }else{
          proxyDrift=(proc.proxyArg || '')!==(item.proxy || '');
        }
        const running={
          open:true,
          pid:proc.pid,
          ramMB:proc.ramMB,
          processCount:proc.processCount,
          sharedProcess:false,
          proxyArg:proc.proxyArg || null,
          proxyDrift,
          canClose:true,
        };
        byId[item.id]={...running,connection:item.connection};
        dedicatedOpenCount+=1;
        dedicatedTotalRamMB+=proc.ramMB;
      }else{
        byId[item.id]={...defaultRunning('dedicated'),connection:item.connection};
      }
    }else{
      const pOpen=snap.personalChrome.open;
      const dirs=snap.personalChrome.activeDirectories;
      const active=pOpen && (dirs.length?dirs.includes(item.directory):true);
      const running={
        open:active,
        pid:active?snap.personalChrome.pid:null,
        ramMB:active?snap.personalChrome.ramMB:0,
        processCount:active?snap.personalChrome.processCount:0,
        sharedProcess:true,
        proxyArg:null,
        proxyDrift:false,
        canClose:false,
      };
      byId[item.id]={...running,connection:item.connection};
    }
  }

  return {
    checkedAt:snap.checkedAt,
    dedicatedOpenCount,
    dedicatedTotalRamMB:Math.round(dedicatedTotalRamMB*10)/10,
    personalChrome:snap.personalChrome,
    byId,
  };
}

export async function chromeSettingsWithLive(id,{fresh=false,processSnapshot=null}={}){
  const base=chromeSettings(id);
  const liveStatus=await liveChromeStatus({fresh,processSnapshot});
  const inventory=base.inventory.map(item=>{
    const live=liveStatus.byId[item.id];
    if(!live)return item;
    const {connection,...running}=live;
    return {...item,connection:connection || item.connection,running};
  });
  return {...base,inventory,liveStatus};
}

// Preserve legacy proxyServer() strictness (rejects socks5 auth) for check-channel-chrome.mjs compatibility.
export const proxyServer=value=>parseProxy(value,{allowSocks5Auth:false}).server;

function resolveReuseSource(ref,bindings){
  if(!ref || typeof ref!=='object')return null;
  if(ref.profileId){
    const pid=String(ref.profileId);
    if(pid.startsWith('pc-chrome-')){
      const p=findProfile(pid);
      return {id:p.key,isProfile:true,record:profileRecord(p.key)};
    }
    const ded=dedicatedRecord(pid);
    if(ded)return {id:pid,isDedicated:true,record:ded};
    const ch=bindings.find(c=>c.id===pid && c.mode==='dedicated');
    if(ch)return {id:ch.id,record:saved(ch)};
    return null;
  }
  if(ref.profile){
    const p=findProfile(ref.profile);
    return {id:p.key,isProfile:true,record:profileRecord(p.key)};
  }
  if(ref.channel){
    const ch=bindings.find(c=>c.id===ref.channel && c.mode==='dedicated');
    if(!ch)return null;
    const raw=saved(ch);
    if(raw.dedicatedId){
      const ded=dedicatedRecord(raw.dedicatedId);
      if(ded)return {id:raw.dedicatedId,isDedicated:true,record:ded};
    }
    return {id:ch.id,record:raw};
  }
  return null;
}

function ownerKindKey(owner){
  if(owner.isDedicated)return 'dedicated';
  if(owner.isProfile)return 'profile';
  return 'channel';
}

function writeNetwork(owner,current,next,input,bindings,{sourceSecretOwner=null}={}){
  const {server:proxy,authenticatedUrl}=parseProxy(input.proxy,{allowSocks5Auth:true});
  let key='',sealed;
  if(proxy && input.reuseProxy){
    const ref=input.reuseProxy;
    const source=resolveReuseSource(ref,bindings);
    if(!source || authenticatedUrl)throw conflict();
    const record=source.record;
    if((record.revision || '')!==(ref.revision || '') || (record.proxy || '')!==proxy)throw conflict();
    if(record.proxyKey){
      if(source.id===owner.id && ownerKindKey(source)===ownerKindKey(owner))key=record.proxyKey;
      else sealed=fs.readFileSync(secretFile(source,record.proxyKey));
    }
  }else if(authenticatedUrl){
    sealed=proxySecret('seal',Buffer.from(authenticatedUrl));
  }else if(proxy && proxy===(current.proxy || '') && !input.replaceProxyAuth){
    if(current.proxyKey){
      if(sourceSecretOwner && ownerKindKey(sourceSecretOwner)!==ownerKindKey(owner)){
        sealed=fs.readFileSync(secretFile(sourceSecretOwner,current.proxyKey));
      }else{
        key=current.proxyKey;
      }
    }
  }
  const proxyColor=input.proxyColor ?? current.proxyColor ?? 'teal';
  if(!colors.has(proxyColor))throw Error('Chọn một màu có trong danh sách.');
  next.proxy=proxy;
  if(proxy)next.proxyColor=proxyColor;
  const group=owner.isDedicated?'dedicated':owner.isProfile?'profiles':'settings';
  const file=settingsFile(owner.id,group),tmp=file+'.'+randomUUID()+'.tmp';
  fs.mkdirSync(path.dirname(file),{recursive:true});
  let newSecret;
  try{
    if(sealed){
      key=randomUUID();newSecret=secretFile(owner,key);
      fs.mkdirSync(path.dirname(newSecret),{recursive:true});
      fs.writeFileSync(newSecret,sealed,{flag:'wx'});
    }
    if(key)next.proxyKey=key;
    fs.writeFileSync(tmp,JSON.stringify(next,null,2)+'\n',{flag:'wx'});
    fs.renameSync(tmp,file);
  }catch(err){if(newSecret)fs.rmSync(newSecret,{force:true});throw err;}
  finally{fs.rmSync(tmp,{force:true});}
  if(current.proxyKey && current.proxyKey!==key && (!sourceSecretOwner || ownerKindKey(sourceSecretOwner)===ownerKindKey(owner))){
    fs.rmSync(secretFile(owner,current.proxyKey),{force:true});
  }
}

export function saveChrome(input){
  const {channel,profiles,bindings}=chromeSettings(input.channel);
  const current=saved(channel);
  if((current.revision || '')!==(input.revision || ''))throw conflict();
  if(!['existing','dedicated'].includes(input.mode))throw Error('Loại hồ sơ không hợp lệ.');
  const profile=input.profile || '';
  if(input.mode==='existing' && !profiles.some(p=>p.key===profile))throw Error('Chọn một hồ sơ Chrome có trên PC.');
  const next={mode:input.mode,profile:input.mode==='existing'?profile:'',revision:randomUUID()};
  writeNetwork(channel,current,next,input.mode==='existing'?{proxy:''}:input,bindings);
  return chromeSettings(channel.id);
}

export function savePcProxy(input){
  const {bindings,channel}=chromeSettings(input.channel);
  const {key}=findProfile(input.profile),current=profileRecord(key);
  if((current.revision || '')!==(input.revision || ''))throw conflict();
  const next={
    ...(current.name?{name:current.name}:{}),
    ...(Array.isArray(current.tags) && current.tags.length?{tags:current.tags}:{}),
    ...(current.note?{note:current.note}:{}),
    ...(current.lastProxyCheck?{lastProxyCheck:current.lastProxyCheck}:{}),
    revision:randomUUID(),
    updatedAt:new Date().toISOString(),
  };
  writeNetwork({id:key,isProfile:true},current,next,input,bindings);
  if(current.proxyKey!==next.proxyKey || current.proxy!==next.proxy)releaseProfileRelay(key);
  return chromeSettings(channel.id);
}

function bindChannelToDedicated(channelId,dedicatedId){
  const channels=monitorIdentities();
  const channel=channels.find(c=>c.id===channelId);
  if(!channel)throw Object.assign(Error('Không tìm thấy kênh để gắn hồ sơ.'),{status:404});
  const current=saved(channel);
  const next={mode:'dedicated',dedicatedId,profile:'',proxy:'',revision:randomUUID()};
  writeJsonAtomic(settingsFile(channel.id,'settings'),next);
  if(current.proxyKey && channel.id!==dedicatedId){
    fs.rmSync(secretFile(channel,current.proxyKey),{force:true});
  }
}

function bindChannelToExisting(channelId,pcKey){
  const channels=monitorIdentities();
  const channel=channels.find(c=>c.id===channelId);
  if(!channel)throw Object.assign(Error('Không tìm thấy kênh để gắn hồ sơ.'),{status:404});
  findProfile(pcKey);
  const current=saved(channel);
  const next={mode:'existing',profile:pcKey,proxy:'',revision:randomUUID()};
  writeJsonAtomic(settingsFile(channel.id,'settings'),next);
  if(current.proxyKey){
    fs.rmSync(secretFile(channel,current.proxyKey),{force:true});
  }
}

function unbindChannelsFromProfile(profileId,kind,{markDeletedDedicated=false}={}){
  const channels=monitorIdentities();
  for(const c of channels){
    const rec=saved(c);
    const matches=kind==='existing'
      ?(rec.mode==='existing' && rec.profile===profileId)
      :(rec.mode==='dedicated' && ((rec.dedicatedId && rec.dedicatedId===profileId) || (!rec.dedicatedId && c.id===profileId)));
    if(!matches)continue;
    const next={
      mode:'existing',
      profile:'',
      proxy:'',
      revision:randomUUID(),
      ...(markDeletedDedicated && c.id===profileId?{deletedDedicated:true}:{}),
    };
    writeJsonAtomic(settingsFile(c.id,'settings'),next);
    if(rec.proxyKey){
      fs.rmSync(secretFile(c,rec.proxyKey),{force:true});
    }
  }
}

export async function createDedicatedProfile(input={}){
  const name=normalizeName(input.name);
  const channels=monitorIdentities();
  const snap=chromeSettings(input.channel || input.channelId || null);
  const existingIds=new Set(snap.inventory.map(i=>i.id));

  let id;
  if(input.id!==undefined && String(input.id).trim()!==''){
    id=String(input.id).trim().toLowerCase();
    if(!isValidNewDedicatedId(id)){
      throw Error('Mã hồ sơ Chrome riêng phải gồm 2–48 ký tự thường (a-z, 0-9, -, _), không trùng tên hệ thống và không bắt đầu bằng pc-chrome-.');
    }
    if(existingIds.has(id)){
      throw Object.assign(Error('Mã hồ sơ Chrome riêng này đã tồn tại.'),{status:409});
    }
  }else{
    id=slugifyProfileId(name,existingIds);
  }

  const channelId=input.channelId?String(input.channelId).trim():'';
  if(channelId && !channels.some(c=>c.id===channelId)){
    throw Object.assign(Error('Không tìm thấy kênh cần gắn.'),{status:404});
  }

  const codexAutomation=input.codexAutomation ?? 'off';
  if(!CODEX_MODES.has(codexAutomation))throw Error('Chế độ tự động hóa Codex không hợp lệ.');

  const tags=normalizeTags(input.tags);
  const note=normalizeNote(input.note);
  const now=new Date().toISOString();

  // Validate proxy before creating directory
  parseProxy(input.proxy,{allowSocks5Auth:true});

  // Create isolated browser data dir with realpath check & background_mode.enabled = false
  await prepareDedicatedChrome(id,'');

  const next={
    id,
    name,
    tags,
    note,
    codexAutomation,
    revision:randomUUID(),
    createdAt:now,
    updatedAt:now,
  };
  writeNetwork({id,isDedicated:true},{proxy:''},next,{
    proxy:input.proxy ?? '',
    proxyColor:input.proxyColor ?? 'teal',
    reuseProxy:input.reuseProxy,
  },snap.bindings);

  if(channelId)bindChannelToDedicated(channelId,id);

  const state=await chromeSettingsWithLive(input.channel || channelId || null);
  const profile=state.inventory.find(p=>p.id===id);
  return {ok:true,profile,state};
}

export async function updateInventoryProfile(input={}){
  const id=String(input.id || '').trim();
  if(!id)throw Error('Thiếu mã hồ sơ cần cập nhật.');
  const base=chromeSettings(input.channel || null);
  const existingItem=base.inventory.find(p=>p.id===id);
  if(!existingItem)throw Object.assign(Error('Không tìm thấy hồ sơ Chrome này.'),{status:404});

  if(input.revision===undefined || String(input.revision)!==(existingItem.revision || '')){
    throw conflict();
  }

  const channels=monitorIdentities();
  if(input.channelId!==undefined && input.channelId!==null && String(input.channelId).trim()!==''){
    if(!channels.some(c=>c.id===String(input.channelId).trim())){
      throw Object.assign(Error('Không tìm thấy kênh cần gắn.'),{status:404});
    }
  }

  if(existingItem.kind==='existing'){
    // HARD GUARD: personal PC Chrome profiles can NEVER opt into Codex automation.
    if(input.codexAutomation!==undefined && input.codexAutomation!=='off'){
      throw Object.assign(Error('Không thể bật tự động hóa Codex trên hồ sơ Chrome cá nhân của PC. Chỉ hỗ trợ hồ sơ Chrome riêng.'),{status:400});
    }
    const current=profileRecord(id);
    if((current.revision || '')!==(input.revision || ''))throw conflict();
    const next={
      name:input.name!==undefined?normalizeName(input.name):(current.name || existingItem.name),
      tags:input.tags!==undefined?normalizeTags(input.tags):normalizeTags(current.tags),
      note:input.note!==undefined?normalizeNote(input.note):(current.note || ''),
      ...(current.lastProxyCheck?{lastProxyCheck:current.lastProxyCheck}:{}),
      revision:randomUUID(),
      updatedAt:new Date().toISOString(),
    };
    const proxyInput=input.proxy!==undefined?input.proxy:(current.proxy || '');
    writeNetwork({id,isProfile:true},current,next,{
      proxy:proxyInput,
      proxyColor:input.proxyColor ?? current.proxyColor ?? 'teal',
      replaceProxyAuth:Boolean(input.replaceProxyAuth),
      reuseProxy:input.reuseProxy,
    },base.bindings);
    if(current.proxyKey!==next.proxyKey || (current.proxy || '')!==(next.proxy || '')){
      releaseProfileRelay(id);
    }
    if(input.channelId!==undefined){
      const cid=String(input.channelId || '').trim();
      if(cid)bindChannelToExisting(cid,id);
      else unbindChannelsFromProfile(id,'existing');
    }
    const state=await chromeSettingsWithLive(input.channel || null);
    const profile=state.inventory.find(p=>p.id===id);
    return {ok:true,profile,proxyRestartRequired:false,state};
  }

  // Dedicated profile update
  if(input.codexAutomation!==undefined && !CODEX_MODES.has(input.codexAutomation)){
    throw Error('Chế độ tự động hóa Codex không hợp lệ.');
  }
  const dedExisting=dedicatedRecord(id);
  const isMigratingLegacy=!dedExisting;
  const legacyChannel=isMigratingLegacy?channels.find(c=>c.id===id):null;
  const current=dedExisting || (legacyChannel?saved(legacyChannel):{proxy:'',revision:''});
  if((current.revision || '')!==(input.revision || ''))throw conflict();

  const oldProxy=current.proxy || '';
  const oldHasAuth=Boolean(current.proxyKey);
  const now=new Date().toISOString();
  const next={
    id,
    name:input.name!==undefined?normalizeName(input.name):(current.name || existingItem.name),
    tags:input.tags!==undefined?normalizeTags(input.tags):normalizeTags(current.tags),
    note:input.note!==undefined?normalizeNote(input.note):(current.note || ''),
    codexAutomation:input.codexAutomation!==undefined?input.codexAutomation:(current.codexAutomation==='draft_only'?'draft_only':'off'),
    ...(current.lastProxyCheck?{lastProxyCheck:current.lastProxyCheck}:{}),
    revision:randomUUID(),
    createdAt:current.createdAt || now,
    updatedAt:now,
  };

  const proxyInput=input.proxy!==undefined?input.proxy:oldProxy;
  writeNetwork({id,isDedicated:true},current,next,{
    proxy:proxyInput,
    proxyColor:input.proxyColor ?? current.proxyColor ?? 'teal',
    replaceProxyAuth:Boolean(input.replaceProxyAuth),
    reuseProxy:input.reuseProxy,
  },base.bindings,{
    sourceSecretOwner:isMigratingLegacy?{id}:null,
  });

  // Update channel binding
  if(input.channelId!==undefined){
    const newCid=String(input.channelId || '').trim();
    unbindChannelsFromProfile(id,'dedicated');
    if(newCid)bindChannelToDedicated(newCid,id);
  }else if(isMigratingLegacy && legacyChannel){
    const chRec=saved(legacyChannel);
    if(chRec.mode==='dedicated' && !chRec.dedicatedId){
      bindChannelToDedicated(legacyChannel.id,id);
    }
  }

  const proxyChanged=(next.proxy || '')!==oldProxy || Boolean(next.proxyKey)!==oldHasAuth || Boolean(input.replaceProxyAuth) || Boolean(input.proxy && parseProxy(input.proxy,{allowSocks5Auth:true}).authenticatedUrl);
  const state=await chromeSettingsWithLive(input.channel || null);
  const profile=state.inventory.find(p=>p.id===id);
  const proxyRestartRequired=Boolean(profile?.running?.open && proxyChanged);
  return {ok:true,profile,proxyRestartRequired,state};
}

export async function deleteDedicatedProfile(input={}){
  const id=String(input.id || '').trim();
  if(!id)throw Error('Thiếu mã hồ sơ cần xóa.');
  if(id.toLowerCase().startsWith('pc-chrome-'))throw personalDeleteRefusal();

  const liveState=await chromeSettingsWithLive(input.channel || null,{fresh:true});
  const item=liveState.inventory.find(p=>p.id===id);
  if(!item)throw Object.assign(Error('Không tìm thấy hồ sơ Chrome này.'),{status:404});
  if(item.kind==='existing')throw personalDeleteRefusal();

  if(input.revision!==undefined && String(input.revision)!==(item.revision || '')){
    throw conflict();
  }
  if(item.running?.open){
    throw Object.assign(Error('Hãy đóng cửa sổ Chrome riêng này trước khi xóa hồ sơ.'),{status:409});
  }

  // Close active proxy bridge if any
  const bridge=bridges.get(id);
  if(bridge){
    bridges.delete(id);
    await bridge.close().catch(()=>{});
  }

  // Unbind channels pointing to this dedicated profile
  unbindChannelsFromProfile(id,'dedicated',{markDeletedDedicated:true});

  // For unbound legacy channel dirs (e.g. channel already bound to an existing PC profile),
  // persist deletedDedicated:true while preserving its existing mode/profile binding so
  // buildInventorySync does not resurrect the folder when deleteDataDir is false.
  if(item.isDefaultChannelDir){
    const ch=monitorIdentities().find(c=>c.id===id);
    if(ch){
      const cur=saved(ch);
      if(!cur.deletedDedicated){
        writeJsonAtomic(settingsFile(ch.id,'settings'),{
          ...cur,
          deletedDedicated:true,
          revision:cur.revision || randomUUID(),
        });
      }
    }
  }

  // Delete metadata & encrypted credentials
  fs.rmSync(settingsFile(id,'dedicated'),{force:true});
  fs.rmSync(path.join(chromeBase(),'dedicated-credentials',id),{recursive:true,force:true});
  if(item.isDefaultChannelDir){
    fs.rmSync(path.join(chromeBase(),'credentials',id),{recursive:true,force:true});
  }

  let deletedDataDir=false;
  if(input.deleteDataDir===true && item.dataDir){
    if(isPersonalChromeDir(item.dataDir) || !isValidDedicatedDir(item.dataDir)){
      throw personalDeleteRefusal();
    }
    if(fs.existsSync(item.dataDir)){
      const baseReal=fs.realpathSync(chromeBase());
      const targetReal=fs.realpathSync(item.dataDir);
      const rel=path.relative(baseReal,targetReal);
      if(!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep) ||
         rel.toLowerCase().startsWith('pc-chrome-') || RESERVED_DEDICATED_DIRS.has(rel.toLowerCase())){
        throw Object.assign(Error('Đường dẫn thư mục hồ sơ không hợp lệ để xóa.'),{status:403});
      }
      fs.rmSync(targetReal,{recursive:true,force:true});
      deletedDataDir=true;
    }
  }

  const state=await chromeSettingsWithLive(input.channel || null,{fresh:true});
  return {ok:true,deletedId:id,deletedDataDir,state};
}

function persistLastProxyCheck(item,result){
  const sanitized=sanitizeLastProxyCheck(result);
  if(item.kind==='existing'){
    const file=settingsFile(item.id,'profiles');
    const cur=profileRecord(item.id);
    writeJsonAtomic(file,{...cur,lastProxyCheck:sanitized});
    return;
  }
  const dedFile=settingsFile(item.id,'dedicated');
  const ded=dedicatedRecord(item.id);
  if(ded){
    writeJsonAtomic(dedFile,{...ded,lastProxyCheck:sanitized});
    return;
  }
  // Legacy channel settings
  const chFile=settingsFile(item.id,'settings');
  const cur=readJsonSafe(chFile,null);
  if(cur){
    writeJsonAtomic(chFile,{...cur,lastProxyCheck:sanitized});
  }
}

export async function checkProfileProxy(input={}){
  const timeoutMs=input.timeoutMs;
  const endpoints=input.endpoints;
  const ca=input.ca;

  // Mode C: Bulk check
  if(Array.isArray(input.profileIds)){
    const ids=[...new Set(input.profileIds.map(v=>String(v || '').trim()).filter(Boolean))];
    if(!ids.length)throw Error('Chọn ít nhất 1 hồ sơ để kiểm tra proxy.');
    if(ids.length>25)throw Error('Chỉ kiểm tra hàng loạt tối đa 25 hồ sơ mỗi lượt.');
    const snap=chromeSettings(input.channel || null);
    const saveResult=input.saveResult!==false;
    const jobs=[];
    for(const pid of ids){
      const item=snap.inventory.find(p=>p.id===pid);
      if(!item)throw Object.assign(Error(`Không tìm thấy hồ sơ ${pid}.`),{status:404});
      const rawProxy=item.hasProxyAuth?readProfileSecretRaw(item.id,item.kind):(item.proxy || '');
      jobs.push({item,proxy:rawProxy});
    }
    const batch=await checkProxiesBatch(jobs,{concurrency:4,timeoutMs,endpoints,ca});
    let passed=0,failed=0;
    const results=[];
    for(const entry of batch){
      if(entry.result.ok)passed++;else failed++;
      if(saveResult)persistLastProxyCheck(entry.item,entry.result);
      results.push({
        profileId:entry.item.id,
        proxy:entry.item.proxy,
        hasProxyAuth:entry.item.hasProxyAuth,
        result:entry.result,
      });
    }
    return {ok:true,checked:results.length,passed,failed,results};
  }

  // Mode B: Saved profile check
  if(input.profileId){
    const pid=String(input.profileId).trim();
    const snap=chromeSettings(input.channel || null);
    const item=snap.inventory.find(p=>p.id===pid);
    if(!item)throw Object.assign(Error('Không tìm thấy hồ sơ Chrome này.'),{status:404});
    const rawProxy=item.hasProxyAuth?readProfileSecretRaw(item.id,item.kind):(item.proxy || '');
    const result=await checkProxy(rawProxy,{timeoutMs,endpoints,ca});
    if(input.saveResult!==false)persistLastProxyCheck(item,result);
    return {
      ok:result.ok,
      profileId:item.id,
      proxy:item.proxy,
      hasProxyAuth:item.hasProxyAuth,
      result,
    };
  }

  // Mode A: Raw pasted proxy (or empty for direct)
  if(input.proxy!==undefined){
    const raw=String(input.proxy ?? '').trim();
    const parsed=raw?parseProxy(raw,{allowSocks5Auth:true}):{server:'',authenticatedUrl:'',protocol:'direct'};
    const result=await checkProxy(parsed.authenticatedUrl || parsed.server,{timeoutMs,endpoints,ca});
    return {
      ok:result.ok,
      proxy:parsed.server,
      hasProxyAuth:Boolean(parsed.authenticatedUrl),
      result,
    };
  }

  throw Error('Truyền proxy, profileId hoặc profileIds để kiểm tra.');
}

export function chromeArgs(settings,profiles,folder,url,effectiveProxy){
  if(settings.mode==='existing'){
    const p=profiles.find(p=>p.key===settings.profile);
    if(!p)throw Error('Hãy chọn và lưu hồ sơ Chrome đang dùng cho kênh.');
    return ['--profile-directory='+p.directory,'--new-window',url];
  }
  const args=['--user-data-dir='+folder,'--no-first-run','--no-default-browser-check','--disable-background-mode'];
  if(settings.hasProxyAuth && !/^http:\/\/127\.0\.0\.1:\d+$/.test(effectiveProxy))throw Error('Chưa kết nối được bộ xác thực proxy.');
  const network=effectiveProxy ?? settings.proxy;
  if(network){
    const proxyFlag=/^http:\/\/127\.0\.0\.1:\d+$/.test(network)?network:parseProxy(network,{allowSocks5Auth:false}).server;
    args.push(
      '--proxy-server='+proxyFlag,
      '--proxy-bypass-list=localhost;127.0.0.1;[::1]',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    );
  }
  return [...args,url];
}

// Chrome forwards new tabs to a running process for the same user-data directory.
// A changed proxy only takes effect after the owner closes that dedicated browser.
async function dedicatedChromeRunning(folder,wanted){
  const snap=await getChromeProcessSnapshot({fresh:true});
  const entry=snap.dedicatedByDir.get(normalizeDirPath(folder));
  if(!entry)return false;
  if((entry.proxyArg || '')!==(wanted || '')){
    throw Error('Đóng cửa sổ Chrome riêng của kênh rồi mở lại từ app để dùng proxy vừa lưu.');
  }
  return true;
}

export async function prepareDedicatedChrome(profileId,wanted=''){
  if(!isSafeDedicatedSegment(profileId))throw Error('Mã hồ sơ hoặc kênh không hợp lệ.');
  const relative=path.join('AbyssStudio','ChannelChrome',profileId);
  const folder=path.join(process.env.LOCALAPPDATA,relative);
  if(await dedicatedChromeRunning(folder,wanted))return folder;
  fs.mkdirSync(folder,{recursive:true});
  if(path.relative(fs.realpathSync(process.env.LOCALAPPDATA),fs.realpathSync(folder))!==relative)
    throw Error('Hồ sơ Chrome riêng phải nằm trong thư mục của Abyss.');
  // Background apps read this browser-wide preference from the dedicated user-data directory.
  const file=path.join(folder,'Local State');
  if(fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())throw Error('Local State phải thuộc hồ sơ Chrome riêng.');
  let state={};
  try{state=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}
  catch(error){
    if(error instanceof SyntaxError)throw Error('Chrome riêng có tệp Local State không hợp lệ.');
    if(error.code!=='ENOENT')throw error;
  }
  const isObject=value=>value!==null && typeof value==='object' && !Array.isArray(value);
  if(!isObject(state) || (state.background_mode!==undefined && !isObject(state.background_mode)))
    throw Error('Cấu trúc Local State của Chrome riêng không hợp lệ.');
  if(state.background_mode?.enabled!==false){
    state.background_mode={...state.background_mode,enabled:false};
    const tmp=file+'.'+randomUUID()+'.tmp';
    try{
      fs.writeFileSync(tmp,JSON.stringify(state),{flag:'wx'});
      fs.renameSync(tmp,file);
    }finally{fs.rmSync(tmp,{force:true});}
  }
  return folder;
}

function studioUrl(id){
  if(!id)return 'https://studio.youtube.com/';
  if(!/^UC[\w-]{22}$/.test(id))throw conflict();
  return 'https://studio.youtube.com/channel/'+id;
}

const ALLOWED_OPEN_TARGETS=new Set([
  'studio','youtube','google','blank',
  'meta-suite','facebook-reels','facebook-profile-reels','instagram','tiktok-studio',
]);

function resolveTargetUrl(target,channelYt){
  if(target==='studio')return studioUrl(channelYt);
  if(target==='youtube')return 'https://www.youtube.com/';
  if(target==='blank')return 'about:blank';
  if(target==='meta-suite' || target==='facebook-reels')return 'https://business.facebook.com/latest/reels_composer';
  if(target==='facebook-profile-reels')return 'https://www.facebook.com/reels/create';
  if(target==='instagram')return 'https://www.instagram.com/';
  if(target==='tiktok-studio')return 'https://www.tiktok.com/tiktokstudio/upload';
  return studioUrl(channelYt);
}

// Recheck the exact channel binding and proxy saved when the owner clicked Studio.
export function studioLaunchStatus(params){
  const channel=monitorIdentities().find(c=>c.id===params.get('channel'));
  if(!channel || (channel.yt || '')!==params.get('youtube'))throw conflict();
  const url=studioUrl(channel.yt);
  const binding=saved(channel);
  if(binding.mode!=='existing' || binding.profile!==params.get('profile') || binding.revision!==params.get('binding'))throw conflict();
  const profile=availableProfiles().find(p=>p.key===binding.profile);
  if(!profile)throw conflict();
  const network=profileRecord(profile.key);
  if(network.revision!==params.get('network'))throw conflict();
  const connection=profileConnection(profile.key,network.revision);
  return {channel:channel.title,profile:profile.name+' · '+profile.directory,connection,
    directory:extensionDir(profile.key),url:connection==='applied'?url:null};
}

export async function openChrome(input,port){
  if(process.env.ABYSS_BACKGROUND_CHANNEL)throw Error('Chủ kênh mở Chrome thủ công từ app.');
  const target=input.target || 'studio';
  if(!ALLOWED_OPEN_TARGETS.has(target))throw Error('Trang mở không hợp lệ.');

  // Direct profileId mode (from unified inventory)
  if(input.profileId){
    const pid=String(input.profileId).trim();
    const snap=chromeSettings(input.channel || null);
    const item=snap.inventory.find(p=>p.id===pid);
    if(!item)throw Object.assign(Error('Không tìm thấy hồ sơ Chrome này.'),{status:404});
    if(input.revision!==undefined && String(input.revision)!==(item.revision || ''))throw Error('Hãy tải lại cấu hình Chrome.');
    const boundChannel=item.channelId?monitorIdentities().find(c=>c.id===item.channelId):null;
    const effectiveChannel=boundChannel || (input.channel?monitorIdentities().find(c=>c.id===input.channel):null);
    if(target==='google' && !effectiveChannel?.yt)throw Error('Gắn mã YouTube của kênh trước khi cấp quyền Google.');

    const pcProfile=item.kind==='existing'?snap.profiles.find(p=>p.key===item.id):null;
    const waitingForProxy=Boolean(pcProfile && (pcProfile.proxy || pcProfile.connection==='pending') && pcProfile.connection!=='applied');
    if(waitingForProxy && !boundChannel){
      throw Object.assign(
        Error('Hồ sơ Chrome PC này đang cấu hình proxy nhưng chưa gắn kênh và tiện ích Abyss Proxy chưa xác nhận áp dụng. Hãy gắn kênh hoặc cài/bật tiện ích Abyss Proxy để tránh rò rỉ IP thật.'),
        {status:409},
      );
    }
    if(waitingForProxy && target!=='studio')throw Error('Mở đúng hồ sơ Chrome và chờ tiện ích xác nhận proxy trong mục Chrome & proxy.');

    if(opening.has(pid))throw Error('Đang mở Chrome cho hồ sơ này.');
    opening.add(pid);
    let created=null;
    try{
      const exe=chromeExecutable();
      let effective=item.proxy;
      let proxyVerified=null;
      const rawDedicatedProxy=item.kind==='dedicated' && (item.proxy || item.hasProxyAuth)
        ?(item.hasProxyAuth?readProfileSecretRaw(pid,'dedicated'):(item.proxy || ''))
        :'';
      if(item.kind==='dedicated' && rawDedicatedProxy && input.skipProxyPreflight!==true){
        const checkedAtMs=item.lastProxyCheck?.checkedAt?Date.parse(item.lastProxyCheck.checkedAt):0;
        const freshOk=Boolean(item.lastProxyCheck?.ok && checkedAtMs && (Date.now()-checkedAtMs)<90_000);
        if(freshOk){
          proxyVerified={ip:item.lastProxyCheck.ip,countryCode:item.lastProxyCheck.countryCode,latencyMs:item.lastProxyCheck.latencyMs};
        }else{
          const pre=await checkProxy(rawDedicatedProxy,{timeoutMs:6000});
          persistLastProxyCheck(item,pre);
          if(!pre.ok){
            throw Object.assign(
              Error(`Proxy ${item.proxy} chưa kết nối được HTTPS (${pre.error || 'không phản hồi'}). Kiểm tra lại địa chỉ/cổng/mật khẩu proxy hoặc bấm Kiểm tra IP trước khi mở Chrome.`),
              {status:502},
            );
          }
          proxyVerified={ip:pre.ip,countryCode:pre.countryCode,latencyMs:pre.latencyMs};
        }
      }
      if(item.kind==='dedicated' && item.hasProxyAuth){
        const ded=dedicatedRecord(pid);
        const rawRec=ded || readJsonSafe(settingsFile(pid,'settings'),{});
        let bridge=bridges.get(pid);
        if(bridge?.key!==rawRec.proxyKey){
          const upstream=rawDedicatedProxy || readProfileSecretRaw(pid,'dedicated');
          created=await startChromeProxy(upstream);
          created.key=rawRec.proxyKey;
          bridge=created;
        }else if(bridge){
          bridge._openedAt=Date.now();
          bridge._absentStreak=0;
        }
        effective=bridge.address;
      }
      let url=resolveTargetUrl(target,effectiveChannel?.yt || null);
      if(waitingForProxy && boundChannel && pcProfile){
        if(!fs.existsSync(path.join(extensionDir(pcProfile.key),'manifest.json')))prepareProfileExtension(pcProfile,port);
        const bindingRec=saved(boundChannel);
        const query=new URLSearchParams({
          channel:boundChannel.id,
          youtube:boundChannel.yt || '',
          profile:pcProfile.key,
          binding:bindingRec.revision || '',
          network:pcProfile.revision || '',
        });
        url='http://127.0.0.1:'+port+'/chrome-studio?'+query;
      }
      const folder=item.kind==='dedicated'?await prepareDedicatedChrome(pid,effective):null;
      const pseudoSettings=item.kind==='existing'
        ?{mode:'existing',profile:item.id}
        :{mode:'dedicated',proxy:item.proxy,hasProxyAuth:item.hasProxyAuth};
      const args=chromeArgs(pseudoSettings,snap.profiles,folder,url,effective);
      if(target==='google'){
        const state=await youtubeAction('authorize',{channel:effectiveChannel.yt,expected:effectiveChannel.yt});
        args[args.length-1]=state.authorization.url;
      }
      await new Promise((resolve,reject)=>{
        const spawnEnv=item.kind==='existing'
          ?{...process.env,LOCALAPPDATA:personalChromeLocalAppData() || process.env.LOCALAPPDATA}
          :process.env;
        const child=spawn(exe,args,{env:spawnEnv,detached:true,stdio:'ignore',windowsHide:false});
        child.once('error',reject);child.once('spawn',()=>{
          if(created){
            const owned=created;created=null;
            attachBridgeLifecycle(pid,owned,folder);
          }else if(bridges.has(pid)){
            attachBridgeLifecycle(pid,bridges.get(pid),folder);
          }
          child.unref();resolve();
        });
      });
      invalidateChromeProcessCache();
      return {opened:true,profileId:pid,channel:effectiveChannel?.id || null,target,waitingForProxy,proxyVerified};
    }finally{opening.delete(pid);if(created)await created.close();}
  }

  // Legacy channel-based openChrome flow
  const {channel,settings,profiles}=chromeSettings(input.channel);
  if(input.revision!==undefined && input.revision!==settings.revision)throw Error('Hãy tải lại cấu hình Chrome của kênh.');
  if(target==='google' && !channel.yt)throw Error('Gắn mã YouTube của kênh trước khi cấp quyền Google.');
  const profile=settings.mode==='existing' && profiles.find(p=>p.key===settings.profile);
  const waitingForProxy=Boolean(profile && (profile.proxy || profile.connection==='pending') && profile.connection!=='applied');
  if(waitingForProxy && target!=='studio')throw Error('Mở đúng hồ sơ Chrome và chờ tiện ích xác nhận proxy trong mục Chrome & proxy.');

  const resolvedProfileId=settings.mode==='existing'?(settings.profile || ''):(settings.dedicatedId || channel.id);
  const lockKey=resolvedProfileId || channel.id;
  if(opening.has(lockKey))throw Error('Đang mở Chrome cho kênh này.');
  opening.add(lockKey);
  let created=null;
  try{
    const exe=chromeExecutable();
    let effective=settings.proxy;
    if(settings.mode==='dedicated' && settings.hasProxyAuth){
      const record=saved(channel);
      if(record.revision!==settings.revision)throw conflict();
      const targetDedId=record.dedicatedId || channel.id;
      const secretOwner=record.dedicatedId?dedicatedRecord(record.dedicatedId):record;
      let bridge=bridges.get(targetDedId);
      if(bridge?.key!==secretOwner?.proxyKey){
        const upstream=record.dedicatedId
          ?readProfileSecretRaw(targetDedId,'dedicated')
          :proxySecret('open',fs.readFileSync(secretFile(channel,record.proxyKey))).toString('utf8');
        created=await startChromeProxy(upstream);
        created.key=secretOwner.proxyKey;bridge=created;
      }
      effective=bridge.address;
    }
    let url=resolveTargetUrl(target,channel.yt);
    if(waitingForProxy){
      if(!fs.existsSync(path.join(extensionDir(profile.key),'manifest.json')))prepareProfileExtension(profile,port);
      const query=new URLSearchParams({channel:channel.id,youtube:channel.yt || '',profile:profile.key,binding:settings.revision,network:profile.revision});
      url='http://127.0.0.1:'+port+'/chrome-studio?'+query;
    }
    const folder=settings.mode==='dedicated'?await prepareDedicatedChrome(resolvedProfileId,effective):null;
    const args=chromeArgs(settings,profiles,folder,url,effective);
    if(target==='google'){
      const state=await youtubeAction('authorize',{channel:channel.yt,expected:channel.yt});
      args[args.length-1]=state.authorization.url;
    }
    if(monitorIdentities().find(c=>c.id===channel.id)?.yt!==channel.yt || saved(channel).revision!==settings.revision || (profile && profileRecord(profile.key).revision!==profile.revision))throw conflict();
    await new Promise((resolve,reject)=>{
      const spawnEnv=settings.mode==='existing'
        ?{...process.env,LOCALAPPDATA:personalChromeLocalAppData() || process.env.LOCALAPPDATA}
        :process.env;
      const child=spawn(exe,args,{env:spawnEnv,detached:true,stdio:'ignore',windowsHide:false});
      child.once('error',reject);child.once('spawn',()=>{
        if(created){
          const owned=created;created=null;
          attachBridgeLifecycle(resolvedProfileId,owned,folder);
        }else if(bridges.has(resolvedProfileId)){
          attachBridgeLifecycle(resolvedProfileId,bridges.get(resolvedProfileId),folder);
        }
        child.unref();resolve();
      });
    });
    invalidateChromeProcessCache();
    return {opened:true,profileId:resolvedProfileId,channel:channel.id,target,waitingForProxy};
  }finally{opening.delete(lockKey);if(created)await created.close();}
}

export async function closeChromeProfile(input={},options={}){
  const profileId=typeof input==='string'?input.trim():String(input?.profileId || input?.id || '').trim();
  if(!profileId)throw Error('Thiếu mã hồ sơ Chrome cần đóng.');
  if(profileId.toLowerCase().startsWith('pc-chrome-'))throw personalCloseRefusal();

  const snap=chromeSettings(null);
  const item=snap.inventory.find(p=>p.id===profileId);
  if(!item)throw Object.assign(Error('Không tìm thấy hồ sơ Chrome này.'),{status:404});
  if(item.kind==='existing')throw personalCloseRefusal();

  const res=await closeDedicatedChrome(item.dataDir,options);

  let closedBridge=false;
  for(const key of new Set([profileId,item.channelId].filter(Boolean))){
    const bridge=bridges.get(key);
    if(bridge){
      if(bridge._watchTimer){clearInterval(bridge._watchTimer);bridge._watchTimer=null;}
      bridges.delete(key);
      await bridge.close().catch(()=>{});
      closedBridge=true;
    }
  }

  invalidateChromeProcessCache();
  return {
    ok:true,
    closed:res.closed,
    alreadyClosed:res.alreadyClosed,
    profileId,
    closedPid:res.closedPid,
    freedRamMB:res.freedRamMB,
    closedBridge,
  };
}

export async function resolveCodexProfile(channelSlug,{processSnapshot=null,profileId=null}={}){
  const slug=String(channelSlug || '').trim();
  const channel=monitorIdentities().find(c=>c.id===slug);
  if(!channel)throw Object.assign(Error('Không tìm thấy kênh cho Codex Studio.'),{status:404});

  const explicitProfileId=profileId?String(profileId).trim():'';
  if(explicitProfileId && explicitProfileId.toLowerCase().startsWith('pc-chrome-')){
    throw Object.assign(Error('Cấm sử dụng hồ sơ Chrome cá nhân của PC cho tự động hóa Codex.'),{status:403});
  }

  const state=await chromeSettingsWithLive(slug,{fresh:true,processSnapshot});
  const boundDedicated=explicitProfileId
    ?state.inventory.find(p=>p.id===explicitProfileId && p.kind==='dedicated')
    :state.inventory.find(p=>p.kind==='dedicated' && p.channelIds.includes(slug));
  if(!boundDedicated || boundDedicated.codexAutomation!=='draft_only'){
    throw Object.assign(
      Error('Kênh chưa bật hồ sơ Chrome riêng chế độ Codex chỉ nháp (draft_only). Không được chạm hồ sơ Chrome cá nhân; hãy bật opt-in trong Control Room (#chrome).'),
      {status:403},
    );
  }
  if(!boundDedicated.dataDir || isPersonalChromeDir(boundDedicated.dataDir) || !isValidDedicatedDir(boundDedicated.dataDir)){
    throw Object.assign(Error('Thư mục hồ sơ Codex không hợp lệ hoặc trùng vùng Chrome cá nhân.'),{status:403});
  }
  if(boundDedicated.running?.open){
    throw Object.assign(
      Error('Cửa sổ Chrome riêng của kênh đang mở. Hãy đóng cửa sổ đó trong mục Chrome & proxy trước khi Codex chạy nháp để tránh xung đột hồ sơ.'),
      {status:409},
    );
  }

  let tempBridge=null;
  let effectiveProxy=boundDedicated.proxy || '';
  try{
    if(boundDedicated.hasProxyAuth){
      const upstream=readProfileSecretRaw(boundDedicated.id,'dedicated');
      if(!upstream)throw Error('Không đọc được thông tin xác thực proxy của hồ sơ Chrome riêng.');
      tempBridge=await startChromeProxy(upstream);
      effectiveProxy=tempBridge.address;
    }
    const folder=await prepareDedicatedChrome(boundDedicated.id,effectiveProxy);
    return {
      profileId:boundDedicated.id,
      channelId:channel.id,
      channelYt:channel.yt || null,
      userDataDir:folder,
      proxyServer:effectiveProxy,
      hasProxyAuth:boundDedicated.hasProxyAuth,
      codexAutomation:'draft_only',
      cleanup:async()=>{
        if(tempBridge){
          const b=tempBridge;tempBridge=null;
          await b.close().catch(()=>{});
        }
      },
    };
  }catch(err){
    if(tempBridge)await tempBridge.close().catch(()=>{});
    throw err;
  }
}

export function channelBridgeStats(){
  return {activeBridges:bridges.size,channels:[...bridges.keys()]};
}

export async function closeAllChannelBridges(){
  const pending=[];
  for(const [id,bridge] of [...bridges.entries()]){
    if(bridge._watchTimer){clearInterval(bridge._watchTimer);bridge._watchTimer=null;}
    bridges.delete(id);
    pending.push(bridge.close().catch(()=>{}));
  }
  await Promise.allSettled(pending);
  return pending.length;
}
