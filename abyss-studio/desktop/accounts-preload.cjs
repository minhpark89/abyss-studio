const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('abyssAccounts',{
 perform:(action,input)=>ipcRenderer.invoke('muse:account',action,input)
});
