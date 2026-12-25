const {Tray,Menu,nativeImage,shell,dialog}=require('electron');
const path=require('node:path');
const fs=require('node:fs');
function icon(){
 return nativeImage.createFromPath(path.join(__dirname,'abyss-studio.png'));
}
function trayIcon(){
 const trayPng=path.join(__dirname,'abyss-studio-tray.png');
 const src=fs.existsSync(trayPng)?trayPng:path.join(__dirname,'abyss-studio.png');
 return nativeImage.createFromPath(src).resize({width:24,height:24,quality:'best'});
}
function createTray({show,hide,quit}){
 const tray=new Tray(trayIcon());tray.setToolTip('Abyss Studio · Dịch vụ chạy nền');
 tray.setContextMenu(Menu.buildFromTemplate([
  {label:'Abyss Studio '+require('./release.json').version,enabled:false},
  {label:'Cập nhật Abyss Studio',enabled:fs.existsSync(path.resolve(__dirname,'../../Update.cmd')),click:async()=>{
    const error=await shell.openPath(path.resolve(__dirname,'../../Update.cmd'));
    if(error)dialog.showErrorBox('Cập nhật Abyss Studio',error);
  }},
  {label:'Mở cửa sổ theo dõi',click:()=>show()},
  {label:'Kênh & công việc',click:()=>show('channels')},
  {label:'Tài khoản Muse',click:()=>require('electron').shell.openPath(require('node:path').join(__dirname,'../Open-Muse-Accounts.cmd'))},
  {label:'Sản xuất Muse',click:()=>show('production')},
  {label:'Phòng xem tập hiện tại',click:()=>show('overview')},
  {type:'separator'},
  {label:'Ẩn xuống khay hệ thống',click:hide},
  {label:'Thoát giao diện · dịch vụ vẫn chạy',click:quit}
 ]));
 tray.on('click',()=>show());tray.on('double-click',()=>show());return tray;
}
module.exports={createTray,icon};
