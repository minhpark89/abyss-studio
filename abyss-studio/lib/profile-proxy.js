import fs from 'node:fs';
import path from 'node:path';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {root} from './config.js';
import {startChromeProxy} from './chrome-proxy.js';
import {installProxyHost} from './profile-proxy-host.js';

const reports=new Map(), relays=new Map();
const RELAY_IDLE_MS=Math.max(60_000,Number(process.env.ABYSS_PROXY_RELAY_IDLE_MS||15*60*1000));
export function extensionDir(key){
  if(!/^pc-chrome-(?:default|profile-\d+)$/.test(key))throw Error('Hồ sơ Chrome không hợp lệ.');
  return path.join(process.env.LOCALAPPDATA,'AbyssStudio','ChannelChrome','extensions',key);
}
export function syncInstalledProxyWorkers(){
  const base=path.join(process.env.LOCALAPPDATA||'','AbyssStudio','ChannelChrome','extensions');
  const src=path.join(root,'tools/profile-proxy/worker.js');
  if(!base || !fs.existsSync(base) || !fs.existsSync(src))return 0;
  let updated=0;
  for(const entry of fs.readdirSync(base,{withFileTypes:true})){
    if(!entry.isDirectory() || !/^pc-chrome-(?:default|profile-\d+)$/.test(entry.name))continue;
    const dst=path.join(base,entry.name,'worker.js');
    if(!fs.existsSync(dst))continue;
    try{
      if(fs.readFileSync(dst,'utf8')!==fs.readFileSync(src,'utf8')){
        fs.copyFileSync(src,dst);
        updated++;
      }
    }catch{}
  }
  return updated;
}
export function prepareProfileExtension(profile,port){
  const dir=extensionDir(profile.key),tokenPath=path.join(dir,'pairing.json');
  fs.mkdirSync(dir,{recursive:true});
  try{fs.writeFileSync(tokenPath,JSON.stringify(randomBytes(32).toString('hex')),{flag:'wx'});}
  catch(e){if(e.code!=='EEXIST')throw e;}
  const ports=[4320,4321].includes(port)?[4320,4321]:[port];
  const origins=ports.map(p=>'http://127.0.0.1:'+p);
  const host=ports.length===2 && process.platform==='win32'?installProxyHost(dir,profile.key):null;
  const manifest={manifest_version:3,name:'Abyss Proxy · '+profile.directory,version:'1.2.1',minimum_chrome_version:'120',
    description:'Đồng bộ proxy của hồ sơ Chrome này với Abyss Studio trên PC.',
    permissions:['proxy','alarms',...(host?['nativeMessaging']:[])],host_permissions:['http://127.0.0.1/*'],
    icons:{128:'icon.png'},background:{service_worker:'worker.js'}};
  fs.copyFileSync(path.join(root,'desktop/abyss-studio.png'),path.join(dir,'icon.png'));
  fs.copyFileSync(path.join(root,'tools/profile-proxy/worker.js'),path.join(dir,'worker.js'));
  fs.writeFileSync(path.join(dir,'config.js'),'const profileKey='+JSON.stringify(profile.key)+', origins='+JSON.stringify(origins)+', recoveryHost='+JSON.stringify(host)+';\n');
  fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifest,null,2));
  return {directory:dir};
}
export function authorizeProfile(key,headers){
  const denied=()=>Object.assign(Error('Ghép tiện ích với hồ sơ Chrome này trước.'),{status:403});
  if(!/^Bearer [\da-f]{64}$/.test(headers.authorization||'') ||
      (headers.origin && !/^chrome-extension:\/\/[a-p]{32}$/.test(headers.origin)))throw denied();
  let token;
  try{token=JSON.parse(fs.readFileSync(path.join(extensionDir(key),'pairing.json'),'utf8'));}catch{throw denied();}
  if(!timingSafeEqual(Buffer.from(token),Buffer.from(headers.authorization.slice(7))))throw denied();
}
export function profileConnection(key,revision){
  const last=reports.get(key);
  if(!last || Date.now()-last.at>660_000)return 'offline';
  if(last.revision!==revision)return 'pending';
  return last.ok?'applied':'blocked';
}
export function reportProfile(key,revision,ok){
  reports.set(key,{revision,ok,at:Date.now()});
  touchRelay(key);
}
function touchRelay(key){
  const entry=relays.get(key);
  if(!entry)return;
  entry.lastUsedAt=Date.now();
  if(entry.idleTimer)clearTimeout(entry.idleTimer);
  entry.idleTimer=setTimeout(()=>{releaseProfileRelay(key);},RELAY_IDLE_MS);
  entry.idleTimer.unref?.();
}
export function releaseProfileRelay(key){
  const old=relays.get(key);relays.delete(key);
  if(old?.idleTimer)clearTimeout(old.idleTimer);
  old?.ready.then(bridge=>bridge.close()).catch(()=>{});
}
export async function closeAllProfileRelays(){
  const pending=[];
  for(const key of [...relays.keys()]){
    const old=relays.get(key);relays.delete(key);
    if(old?.idleTimer)clearTimeout(old.idleTimer);
    if(old?.ready)pending.push(old.ready.then(b=>b.close()).catch(()=>{}));
  }
  await Promise.allSettled(pending);
  return pending.length;
}
export function profileRelayStats(){
  return {activeRelays:relays.size,profiles:[...relays.keys()]};
}
export async function profileNetwork(key,record,openSecret){
  let address=record.proxy;
  if(record.proxyKey){
    let relay=relays.get(key);
    if(relay?.key!==record.proxyKey){
      releaseProfileRelay(key);
      relay={key:record.proxyKey,ready:startChromeProxy(openSecret()),lastUsedAt:Date.now(),idleTimer:null};
      relays.set(key,relay);
    }
    touchRelay(key);
    try{address=(await relay.ready).address;}
    catch(e){if(relays.get(key)===relay)relays.delete(key);throw e;}
    if(relays.get(key)!==relay)throw Error('Proxy vừa thay đổi. Tiện ích sẽ đồng bộ lại.');
  }else releaseProfileRelay(key);
  if(!address)return {revision:record.revision,value:null};
  const url=new URL(address);
  const proxy={scheme:url.protocol.slice(0,-1),host:url.hostname,port:Number(url.port || (url.protocol==='https:'?443:80))};
  return {revision:record.revision,value:{mode:'fixed_servers',rules:{singleProxy:proxy,bypassList:['localhost','127.0.0.1','[::1]']}}};
}
