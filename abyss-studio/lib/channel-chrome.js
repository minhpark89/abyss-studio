import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {availableProfiles,chromeExecutable} from './native-profiles.js';
import {monitorIdentities} from './channel-monitor.js';
import {parseProxy,proxySecret,startChromeProxy} from './chrome-proxy.js';
import {extensionDir,prepareProfileExtension,profileConnection,profileNetwork,releaseProfileRelay} from './profile-proxy.js';
import {youtubeAction} from './youtube-dashboard.js';

const exec=promisify(execFile);
const opening=new Set(),bridges=new Map();
const colors=new Set(['teal','blue','violet','amber','rose']);


function settingsFile(id,group='settings'){
  if(!/^[\w-]+$/.test(id))throw Error('Mã kênh không hợp lệ.');
  return path.join(process.env.LOCALAPPDATA,'AbyssStudio','ChannelChrome',group,id+'.json');
}
function saved(channel){
  try{return JSON.parse(fs.readFileSync(settingsFile(channel.id),'utf8'));}
  catch(e){if(e.code!=='ENOENT')throw e;}
  const weather=channel.id==='weather-casebook' && channel.yt==='UCrTkobPvAIWmyQMqqojUOnA';
  return {mode:'existing',profile:weather?'pc-chrome-profile-33':'',proxy:'',revision:''};
}
function publicSettings(record){
  return {
    mode:record.mode,profile:record.profile,proxy:record.proxy,revision:record.revision,
    hasProxyAuth:Boolean(record.proxyKey),proxyColor:colors.has(record.proxyColor)?record.proxyColor:'teal'
  };
}
function secretFile(channel,key){
  if(!/^[0-9a-f-]{36}$/.test(key))throw Error('Thông tin xác thực proxy đã lưu không hợp lệ.');
  return path.join(path.dirname(settingsFile(channel.id)),'..',channel.isProfile?'profile-credentials':'credentials',channel.id,key+'.bin');
}
function profileRecord(key){
  const file=settingsFile(key,'profiles');
  try{return JSON.parse(fs.readFileSync(file,'utf8'));}
  catch(e){if(e.code!=='ENOENT')throw e;return {proxy:'',revision:''};}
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
export function preparePcExtension(key,port){return prepareProfileExtension(findProfile(key),port);}
export function pcNetwork(key){
  const record=profileRecord(key);
  return profileNetwork(key,record,()=>proxySecret('open',fs.readFileSync(secretFile({id:key,isProfile:true},record.proxyKey))).toString('utf8'));
}
export function chromeSettings(id){
  const channels=monitorIdentities(),channel=channels.find(c=>c.id===id);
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
  return {channel,supportsAuthenticatedProxy:true,supportsProfileProxy:true,supportsUnlinkedStudio:true,profiles,bindings,settings:publicSettings(saved(channel))};
}
export const proxyServer=value=>parseProxy(value).server;
const conflict=()=>Object.assign(Error('Cấu hình Chrome hoặc proxy vừa thay đổi. Tải lại để xem bản mới.'),{status:409});
export function saveChrome(input){
  const {channel,profiles,bindings}=chromeSettings(input.channel);
  const current=saved(channel);
  if(current.revision!==input.revision)throw conflict();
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
  if(current.revision!==input.revision)throw conflict();
  const next={revision:randomUUID()};
  writeNetwork({id:key,isProfile:true},current,next,input,bindings);
  if(current.proxyKey!==next.proxyKey)releaseProfileRelay(key);
  return chromeSettings(channel.id);
}
function writeNetwork(owner,current,next,input,bindings){
  const {server:proxy,authenticatedUrl}=parseProxy(input.proxy);
  let key='',sealed;
  if(proxy && input.reuseProxy){
    const ref=input.reuseProxy;
    const source=ref.profile?{id:findProfile(ref.profile).key,isProfile:true}:bindings.find(c=>c.id===ref.channel && c.mode==='dedicated');
    if(!source || authenticatedUrl)throw conflict();
    const record=source.isProfile?profileRecord(source.id):saved(source);
    if(record.revision!==ref.revision || record.proxy!==proxy)throw conflict();
    if(record.proxyKey){
      if(source.id===owner.id && !!source.isProfile===!!owner.isProfile)key=record.proxyKey;
      else sealed=fs.readFileSync(secretFile(source,record.proxyKey));
    }
  }else if(authenticatedUrl)sealed=proxySecret('seal',Buffer.from(authenticatedUrl));
  else if(proxy && proxy===current.proxy && !input.replaceProxyAuth)key=current.proxyKey || '';
  const proxyColor=input.proxyColor ?? current.proxyColor ?? 'teal';
  if(!colors.has(proxyColor))throw Error('Chọn một màu có trong danh sách.');
  next.proxy=proxy;
  if(proxy)next.proxyColor=proxyColor;
  const file=settingsFile(owner.id,owner.isProfile?'profiles':'settings'),tmp=file+'.'+randomUUID()+'.tmp';
  fs.mkdirSync(path.dirname(file),{recursive:true});
  let newSecret;
  try{
    if(sealed){
      key=randomUUID();newSecret=secretFile(owner,key);
      fs.mkdirSync(path.dirname(newSecret),{recursive:true});
      fs.writeFileSync(newSecret,sealed,{flag:'wx'});
    }
    if(key)next.proxyKey=key;
    fs.writeFileSync(tmp,JSON.stringify(next,null,2)+'\n',{flag:'wx'});fs.renameSync(tmp,file);
  }catch(err){if(newSecret)fs.rmSync(newSecret,{force:true});throw err;}
  finally{fs.rmSync(tmp,{force:true});}
  if(current.proxyKey && current.proxyKey!==key)fs.rmSync(secretFile(owner,current.proxyKey),{force:true});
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
  if(network)args.push('--proxy-server='+proxyServer(network),'--proxy-bypass-list=localhost;127.0.0.1;[::1]');
  return [...args,url];
}
// Chrome forwards new tabs to a running process for the same user-data directory.
// A changed proxy only takes effect after the owner closes that dedicated browser.
async function dedicatedChromeRunning(folder,wanted){
  const script=String.raw`$dir=[regex]::Escape($env:ABYSS_MANUAL_PROFILE_DIR)
$match='(?i)(?:^|\s)"?--user-data-dir="?'+$dir+'"?(?:\s|$)'
foreach($p in (Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction Stop)){
  if($p.CommandLine -match $match -and $p.CommandLine -notmatch '--type='){
    $proxy=''; if($p.CommandLine -match '(?i)--proxy-server="?([^"\s]+)'){$proxy=$Matches[1]}
    if($proxy -cne $env:ABYSS_MANUAL_PROXY){Write-Output 'different';break}
    Write-Output 'running';break
  }
}`;
  const {stdout}=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
    {windowsHide:true,timeout:12000,env:{...process.env,ABYSS_MANUAL_PROFILE_DIR:folder,ABYSS_MANUAL_PROXY:wanted}});
  if(stdout.trim()==='different')throw Error('Đóng cửa sổ Chrome riêng của kênh rồi mở lại từ app để dùng proxy vừa lưu.');
  return stdout.trim()==='running';
}
export async function prepareDedicatedChrome(channel,wanted=''){
  if(typeof channel!=='string' || !/^[\w-]+$/.test(channel))throw Error('Mã kênh không hợp lệ.');
  const relative=path.join('AbyssStudio','ChannelChrome',channel);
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
  const {channel,settings,profiles}=chromeSettings(input.channel);
  if(input.revision!==settings.revision)throw Error('Hãy tải lại cấu hình Chrome của kênh.');
  if(!['studio','google'].includes(input.target))throw Error('Trang mở không hợp lệ.');
  if(input.target==='google' && !channel.yt)throw Error('Gắn mã YouTube của kênh trước khi cấp quyền Google.');
  const profile=settings.mode==='existing' && profiles.find(p=>p.key===settings.profile);
  const waitingForProxy=Boolean(profile && (profile.proxy || profile.connection==='pending') && profile.connection!=='applied');
  if(waitingForProxy && input.target!=='studio')throw Error('Mở đúng hồ sơ Chrome và chờ tiện ích xác nhận proxy trong mục Chrome & proxy.');
  if(opening.has(channel.id))throw Error('Đang mở Chrome cho kênh này.');
  opening.add(channel.id);
  let created=null;
  try{
    const exe=chromeExecutable();
    let effective=settings.proxy;
    if(settings.hasProxyAuth){
      const record=saved(channel);
      if(record.revision!==settings.revision)throw conflict();
      let bridge=bridges.get(channel.id);
      if(bridge?.key!==record.proxyKey){
        const upstream=proxySecret('open',fs.readFileSync(secretFile(channel,record.proxyKey))).toString('utf8');
        created=await startChromeProxy(upstream);
        created.key=record.proxyKey;bridge=created;
      }
      effective=bridge.address;
    }
    let url=studioUrl(channel.yt);
    if(waitingForProxy){
      // Start the selected PC profile even on a cold start. Its first page stays on loopback
      // until its own extension confirms the saved network.
      if(!fs.existsSync(path.join(extensionDir(profile.key),'manifest.json')))prepareProfileExtension(profile,port);
      const query=new URLSearchParams({channel:channel.id,youtube:channel.yt || '',profile:profile.key,binding:settings.revision,network:profile.revision});
      url='http://127.0.0.1:'+port+'/chrome-studio?'+query;
    }
    const folder=settings.mode==='dedicated'?await prepareDedicatedChrome(channel.id,effective):null;
    const args=chromeArgs(settings,profiles,folder,url,effective);
    if(input.target==='google'){
      const state=await youtubeAction('authorize',{channel:channel.yt,expected:channel.yt});
      args[args.length-1]=state.authorization.url;
    }
    if(monitorIdentities().find(c=>c.id===channel.id)?.yt!==channel.yt || saved(channel).revision!==settings.revision || (profile && profileRecord(profile.key).revision!==profile.revision))throw conflict();
    await new Promise((resolve,reject)=>{
      const child=spawn(exe,args,{detached:true,stdio:'ignore',windowsHide:false});
      child.once('error',reject);child.once('spawn',()=>{
        if(created){
          const owned=created;bridges.set(channel.id,owned);created=null;
          child.once('exit',()=>{
            if(bridges.get(channel.id)===owned)bridges.delete(channel.id);
            owned.close().catch(()=>{});
          });
        }
        child.unref();resolve();
      });
    });
    return {opened:true,channel:channel.id,waitingForProxy};
  }finally{opening.delete(channel.id);if(created)await created.close();}
}
