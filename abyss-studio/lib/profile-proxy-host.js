import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {root} from './config.js';

// Chromium derives the unpacked extension ID from the UTF-16 path on Windows.
export function installProxyHost(extension,key){
  if(!/^pc-chrome-(?:default|profile-\d+)$/.test(key))throw Error('Hồ sơ không hợp lệ.');
  const canonical=path.resolve(extension).replace(/^[a-z]:/,drive=>drive.toUpperCase());
  const extensionId=createHash('sha256').update(canonical,'utf16le').digest('hex').slice(0,32)
    .replace(/[0-9a-f]/g,digit=>String.fromCharCode(97+parseInt(digit,16)));
  const name='local.abyss.proxy.'+key.replaceAll('-','_');
  const dir=path.join(path.dirname(path.dirname(extension)),'native-hosts');
  fs.mkdirSync(dir,{recursive:true});
  const launcher=path.join(dir,'restore-proxy.cmd'),manifest=path.join(dir,name+'.json');
  const quote=value=>'"'+value.replaceAll('%','%%')+'"';
  fs.writeFileSync(launcher,'@echo off\r\nsetlocal DisableDelayedExpansion\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n'+
    quote(process.execPath)+' '+quote(path.join(root,'tools/profile-proxy/restore.cjs'))+'\r\n');
  fs.writeFileSync(manifest,JSON.stringify({name,description:'Restore the Abyss profile proxy service',
    path:launcher,type:'stdio',allowed_origins:['chrome-extension://'+extensionId+'/']},null,2));
  execFileSync('reg.exe',['add','HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\'+name,
    '/ve','/t','REG_SZ','/d',manifest,'/f','/reg:32'],{windowsHide:true,stdio:'ignore',timeout:5000});
  return name;
}
