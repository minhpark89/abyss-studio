const fs=require('node:fs');
const path=require('node:path');
const {spawn,execFile}=require('node:child_process');
const {promisify}=require('node:util');
const root=path.resolve(__dirname,'..');
const dataRoot=process.env.ABYSS_DATA_DIR?path.resolve(process.env.ABYSS_DATA_DIR):root;
const dataDir=path.join(dataRoot,'data');
fs.mkdirSync(dataDir,{recursive:true});
const port=Number(process.env.NATIVE_STUDIO_PORT||4320);
if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid Studio port');
const studioOrigin='http://127.0.0.1:'+port;
async function reachable(url){try{return (await fetch(url,{signal:AbortSignal.timeout(1500)})).ok;}catch{return false;}}
function background(script,logName,overrides={}){
 const fd=fs.openSync(path.join(dataDir,logName),'a');
 const child=spawn(process.execPath,[path.join(root,script)],{cwd:root,env:{...process.env,...overrides,ELECTRON_RUN_AS_NODE:'1'},windowsHide:true,detached:true,stdio:['ignore',fd,fd]});
 child.on('error',()=>{});child.unref();fs.closeSync(fd);return child;
}
async function waitFor(url,attempts=30){for(let i=0;i<attempts;i++){if(await reachable(url))return true;await new Promise(r=>setTimeout(r,350));}return false;}
async function profileManagerReady(port){
 try{
  const response=await fetch('http://127.0.0.1:'+port+'/api/studio/channel-chrome?channel=abyss-fieldnotes',{signal:AbortSignal.timeout(3000),redirect:'error'});
  return response.ok && (await response.json()).supportsProfileProxy===true;
 }catch{return false;}
}
async function ensureProfileProxyService(primary=4320,companion=4321){
 if(await profileManagerReady(primary) || await profileManagerReady(companion))return true;
 if(process.platform==='win32'){
  // Chrome owns the native host's pipes. ShellExecute starts an independent service
  // without passing those handles to it, so Chrome can exit while the relay stays up.
  await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',
   "$ErrorActionPreference='Stop'; Start-Process -FilePath $env:ABYSS_PROXY_RUNTIME -ArgumentList 'native-server.js' -WorkingDirectory $env:ABYSS_PROXY_ROOT -WindowStyle Hidden"],
   {windowsHide:true,timeout:10000,env:{...process.env,ABYSS_PROXY_RUNTIME:process.execPath,ABYSS_PROXY_ROOT:root,ELECTRON_RUN_AS_NODE:'1',NATIVE_STUDIO_PORT:String(companion)}});
 }else background('native-server.js','desktop-channel-manager.log',{NATIVE_STUDIO_PORT:String(companion)});
 for(let attempt=0;attempt<25;attempt++){
  await new Promise(resolve=>setTimeout(resolve,250));
  if(await profileManagerReady(companion))return true;
 }
 return false;
}
function currentReleaseInfo(){
 let version='';try{version=JSON.parse(fs.readFileSync(path.join(root,'desktop/release.json'),'utf8')).version||'';}catch{}
 let serverMtimeMs=0;try{serverMtimeMs=Math.round(fs.statSync(path.join(root,'native-server.js')).mtimeMs);}catch{}
 return {version,serverMtimeMs};
}
function readRuntimeMeta(){
 try{return JSON.parse(fs.readFileSync(path.join(dataDir,'native-app-runtime.json'),'utf8'));}catch{return null;}
}
async function isStudioBackendFresh(){
 if(!(await reachable(studioOrigin+'/api/studio/runtime')))return false;
 if(port===4320){
  const rt=readRuntimeMeta();
  const rel=currentReleaseInfo();
  if(rt){
   if(rel.version&&rt.version!==rel.version)return false;
   if(rel.serverMtimeMs&&rt.serverMtimeMs&&rt.serverMtimeMs<rel.serverMtimeMs)return false;
  }
  // Also confirm key v1.6+ endpoints are mounted (catches pre-versioned / stale legacy daemons)
  const [catOk,schedOk,pubOk]=await Promise.all([
   reachable(studioOrigin+'/api/studio/channels/catalog'),
   reachable(studioOrigin+'/api/scheduler/status'),
   reachable(studioOrigin+'/api/publish/vault/status'),
  ]);
  if(!catOk||!schedOk||!pubOk)return false;
 }
 return true;
}
async function stopStaleStudioBackend(){
 if(port!==4320)return;
 const rt=readRuntimeMeta();
 const pid=Number(rt?.pid||0);
 if(Number.isInteger(pid)&&pid>0&&pid!==process.pid){
  try{process.kill(pid);}catch{}
  for(let i=0;i<15;i++){
   await new Promise(r=>setTimeout(r,200));
   if(!(await reachable(studioOrigin+'/api/studio/runtime')))return;
  }
 }
}
async function ensureServices(){
 const studioURL=studioOrigin+'/api/studio/runtime',apiURL='http://127.0.0.1:18610/healthz';
 const [studioAlive,studioFresh,api]=await Promise.all([reachable(studioURL),isStudioBackendFresh(),reachable(apiURL)]);
 // The gateway reads local credentials itself. Nothing secret is passed on a command line.
 if(!api)background('scripts/muse-gateway.mjs','desktop-gateway.log');
 let studio=studioFresh;
 if(studioAlive&&!studioFresh){
  await stopStaleStudioBackend();
  studio=false;
 }
 if(!studio)background('native-server.js','desktop-server.log');
 const [studioReady,apiReady]=await Promise.all([studio||waitFor(studioURL,35),api||waitFor(apiURL,45)]);
 const profileProxy=port===4320?await ensureProfileProxyService():await profileManagerReady(port);
 return {studio:studioReady,api:apiReady,profileProxy,mode:'background-api',browser_launches:0};
}
module.exports={ensureServices,ensureProfileProxyService,studioOrigin};
