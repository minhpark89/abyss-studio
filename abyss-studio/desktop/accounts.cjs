const {app,BrowserWindow,ipcMain,session}=require('electron');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const {icon}=require('./tray.cjs');
const {ensureServices}=require('./services.cjs');
const view=path.join(__dirname,'accounts.html'),viewURL=pathToFileURL(view).href;
const operations=new Set(['account-rename','account-delete','account-check','account-session']);
app.setName('Abyss · Tài khoản Muse');
app.setPath('userData',path.resolve(__dirname,'../data/abyss-account-window'));
let win;
async function open(){
 const {manageMuseAccount,listMuseAccounts,addMuseAccount}=await import('../lib/muse-accounts.js');
 const partition='abyss-account-ui';
 session.fromPartition(partition).setPermissionRequestHandler((_web,_permission,callback)=>callback(false));
 ipcMain.handle('muse:account',async(event,action,input)=>{
  if(event.sender!==win?.webContents||event.senderFrame!==win.webContents.mainFrame||event.senderFrame.url!==viewURL)return {error:'Yêu cầu không hợp lệ.'};
  if(action==='open-main-menu'){
   try{
    if(!(await ensureServices()).studio)return {error:'Chưa kết nối được Abyss Studio. Hãy thử mở menu chính lần nữa.'};
    const child=spawn(process.execPath,[path.join(__dirname,'main.cjs'),'--main-menu'],{detached:true,stdio:'ignore',windowsHide:true});
    await new Promise((resolve,reject)=>{child.once('error',reject);child.once('spawn',resolve);});
    child.unref();
    return {value:true};
   }catch{return {error:'Chưa mở được menu chính của Abyss Studio. Hãy thử lại.'};}
  }
  try{
   if(action==='list')return {value:await listMuseAccounts()};
   if(action==='accounts')return {value:await addMuseAccount(input)};
   if(operations.has(action))return {value:await manageMuseAccount(action,input)};
   return {error:'Thao tác không hợp lệ.'};
  }catch(error){return {error:error.name==='Error'&&error.status?error.message:'Chưa kết nối được Muse API. Hãy kiểm tra dịch vụ trong Abyss.'};}
 });
 win=new BrowserWindow({title:'Abyss Studio · Tài khoản Muse',icon:icon(),width:820,height:850,minWidth:500,minHeight:450,show:false,autoHideMenuBar:true,backgroundColor:'#10191f',
  webPreferences:{partition,preload:path.join(__dirname,'accounts-preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true}});
 win.webContents.on('will-navigate',event=>event.preventDefault());
 win.webContents.on('will-redirect',event=>event.preventDefault());
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 win.once('ready-to-show',()=>win.show());
 await win.loadFile(view);
}
if(!app.requestSingleInstanceLock())app.quit();
else{
 app.on('second-instance',()=>{if(win){if(win.isMinimized())win.restore();win.show();win.focus();}});
 app.on('window-all-closed',()=>app.quit());
 app.whenReady().then(open).catch(()=>{require('electron').dialog.showErrorBox('Abyss Studio','Chưa mở được cửa sổ tài khoản Muse.');app.quit();});
}
