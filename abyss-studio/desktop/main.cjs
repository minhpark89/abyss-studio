const {app,BrowserWindow,dialog,clipboard,shell}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const {ensureServices,studioOrigin}=require('./services.cjs');
const {createTray,icon}=require('./tray.cjs');
app.setName('Abyss Studio');
app.setAppUserModelId('local.abyss.studio');
const dataRoot=process.env.ABYSS_DATA_DIR?path.resolve(process.env.ABYSS_DATA_DIR):path.resolve(__dirname,'..');
const dataDir=path.join(dataRoot,'data');
fs.mkdirSync(dataDir,{recursive:true});
app.setPath('userData',path.join(dataDir,'abyss-desktop'));
const allowed=studioOrigin,runtimeFile=path.join(dataDir,'desktop-runtime.json');
const reviewPreferences={preload:path.join(__dirname,'review-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true};
let window,tray,quitting=false,booting=true,services={studio:false,api:false};
function record(){
 fs.writeFileSync(runtimeFile,JSON.stringify({at:new Date().toISOString(),pid:process.pid,running:!quitting,visible:!!window&&!window.isDestroyed()&&window.isVisible(),tray:!!tray&&!tray.isDestroyed(),booting,services,mode:'background-api-with-desktop-ui',automatic_browser_launches:0},null,2));
}
async function show(tab){
 if(!window||window.isDestroyed())return;
 if(!booting){
  const alive=await fetch(studioOrigin+'/api/studio/runtime',{signal:AbortSignal.timeout(1200)}).then(r=>r.ok).catch(()=>false);
  if(!alive){
   booting=true;record();
   try{services=await ensureServices();}catch{}
   booting=false;record();
   if(services.studio)window.loadURL(workspaceURL(tab||'channels'));
  }
 }
 if(!tab && !booting && !window.isVisible()){
  const current=window.webContents.getURL();
  if(local(current)){
   const url=new URL(current);
   if(url.pathname.startsWith('/production/') || url.hash.startsWith('#watch=/production/'))tab='channels';
  }
 }
 if(tab&&!booting)window.loadURL(workspaceURL(tab));
 if(window.isMinimized())window.restore();window.show();window.focus();record();
}
function hide(){if(window&&!window.isDestroyed()){window.hide();record();}}
function local(url){try{return new URL(url).origin===allowed;}catch{return false;}}
async function externalLink(url){
 if(!/^https?:\/\//.test(url))return;
 if(/^https:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?v=[\w-]+|shorts\/[\w-]+|@[\w.-]+|channel\/UC[\w-]{22}|results\?)|youtu\.be\/[\w-]+)/.test(url)){
  await shell.openExternal(url);
  return;
 }
 if(/^https:\/\/studio\.youtube\.com\/(?:video\/[\w-]{11}\/(?:analytics\/tab-overview\/period-default|edit)|channel\/UC[\w-]{22}\/analytics\/tab-overview\/period-default)$/.test(url)){
  const {response}=await dialog.showMessageBox(window,{title:'YouTube Studio',message:'Mở YouTube Studio trong trình duyệt của bạn?',detail:url,buttons:['Mở Studio','Chép liên kết','Đóng'],defaultId:0,cancelId:2});
  if(response===0)await shell.openExternal(url);
  if(response===1)clipboard.writeText(url);
  return;
 }
 const {response}=await dialog.showMessageBox(window,{type:'info',title:'Liên kết ngoài Abyss',message:'Liên kết này nằm ngoài cửa sổ sản xuất.',detail:url,buttons:['Mở trình duyệt','Chép liên kết','Đóng'],defaultId:0,cancelId:2});
 if(response===0)await shell.openExternal(url);
 if(response===1)clipboard.writeText(url);
}
function guard(contents){
 contents.setWindowOpenHandler(({url})=>{
  if(local(url))return {action:'allow',overrideBrowserWindowOptions:{title:'Abyss · Phòng xem',icon:icon(),width:1200,height:850,autoHideMenuBar:true,backgroundColor:'#071823',webPreferences:reviewPreferences}};
  externalLink(url);return {action:'deny'};
 });
 contents.on('will-navigate',(event,url)=>{if(!local(url)){event.preventDefault();externalLink(url);}});
 contents.on('will-redirect',(event,url)=>{if(!local(url)){event.preventDefault();externalLink(url);}});
}
function workspaceURL(tab){
 const url=new URL('/',allowed);
 try{
  const {channel}=JSON.parse(fs.readFileSync(path.join(dataDir,'desktop-workspace.json'),'utf8'));
  if(/^[a-z0-9-]+$/.test(channel))url.searchParams.set('workspace',channel);
 }catch(error){if(error.code!=='ENOENT')console.warn('Invalid desktop workspace settings');}
 url.hash=tab;return url.href;
}
let startTab=process.argv.includes('--production')?'production':'channels';
if(!app.requestSingleInstanceLock({mainMenu:process.argv.includes('--main-menu')})){app.quit();}else{
 app.on('second-instance',(_event,_argv,_cwd,data)=>{
  if(data?.mainMenu===true){startTab='channels';show('channels');}
  else show();
 });
 app.on('activate',()=>show());
 app.on('before-quit',()=>{
  quitting=true;record();
  fetch(studioOrigin+'/api/studio/browsers/cleanup',{method:'POST',headers:{'Content-Type':'application/json','X-Abyss-Client':'1'},body:JSON.stringify({forceAll:false}),signal:AbortSignal.timeout(1500)}).catch(()=>{});
 });
 app.on('window-all-closed',()=>{});
 app.whenReady().then(async()=>{
  window=new BrowserWindow({title:'Abyss Studio',icon:icon(),width:1440,height:1000,minWidth:760,minHeight:600,show:false,backgroundColor:'#0c1318',autoHideMenuBar:true,webPreferences:reviewPreferences});
  window.on('close',event=>{if(!quitting){event.preventDefault();hide();}});
  window.on('show',record);window.on('hide',record);
  window.webContents.on('did-create-window',child=>guard(child.webContents));guard(window.webContents);
  let recovering=false;
  window.webContents.on('did-fail-load',async(_ev,code,_desc,failedUrl,isMainFrame)=>{
   if(!isMainFrame||recovering||quitting||code===-3)return;
   if(failedUrl&&!local(failedUrl))return;
   recovering=true;
   try{
    services=await ensureServices();record();
    if(services.studio&&window&&!window.isDestroyed())await window.loadURL(failedUrl||workspaceURL(startTab));
   }finally{recovering=false;}
  });
  tray=createTray({show,hide,quit:()=>app.quit()});
  window.once('ready-to-show',()=>show());
  await window.loadFile(path.join(__dirname,'starting.html'));
  services=await ensureServices();booting=false;record();
  if(services.studio)await window.loadURL(workspaceURL(startTab));
  else await window.loadFile(path.join(__dirname,'starting.html'),{query:{error:'1'}});
  const timer=setInterval(record,10000);timer.unref();
 }).catch(error=>{booting=false;record();dialog.showErrorBox('Abyss chưa mở được',error.message);});
}
