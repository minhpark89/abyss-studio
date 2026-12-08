import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const secretScript=fileURLToPath(new URL('../scripts/chrome-proxy-secret.py',import.meta.url));
const formatError=()=>Error('Nhập http://tài_khoản:mật_khẩu@máy:cổng hoặc giao_thức://máy:cổng. Với ký tự đặc biệt trong tài khoản, dùng mã URL như %40 cho @.');

export function parseProxy(value){
  const raw=String(value ?? '').trim();
  if(!raw)return {server:'',authenticatedUrl:''};
  const match=/^(https?|socks5):\/\/(?:(?<login>[^@/?#\s\\]+)@)?(?<host>\[[a-f\d:.]+\]|[\w.-]+):(?<port>\d{1,5})\/?$/i.exec(raw);
  if(raw.length>2048 || !match || /[\u0000-\u001f\u007f]/.test(raw))throw formatError();
  let url;
  try{url=new URL(raw);}catch{throw formatError();}
  const port=Number(match.groups.port);
  if(!url.hostname || port<1 || port>65535)throw formatError();
  const authority=url.hostname+':'+port, server=url.protocol+'//'+authority;
  if(!match.groups.login)return {server,authenticatedUrl:''};
  if(url.protocol==='socks5:')throw Error('Proxy có tài khoản sử dụng HTTP hoặc HTTPS. SOCKS5 chỉ hỗ trợ địa chỉ máy và cổng.');
  if(!url.username || !url.password)throw formatError();
  try{
    if(/[:\u0000-\u001f\u007f]/.test(decodeURIComponent(url.username)) ||
       /[\u0000-\u001f\u007f]/.test(decodeURIComponent(url.password)))throw formatError();
  }catch{throw formatError();}
  return {server,authenticatedUrl:url.protocol+'//'+url.username+':'+url.password+'@'+authority};
}

export function proxySecret(operation,input){
  const result=spawnSync('python',['-X','utf8',secretScript,operation],{
    input,windowsHide:true,timeout:8000,stdio:['pipe','pipe','ignore']
  });
  if(result.status!==0 || !result.stdout?.length)throw Error('Windows chưa đọc hoặc lưu được mật khẩu proxy cho tài khoản này.');
  return result.stdout;
}

// Chrome gets only a loopback address. The upstream receives Basic auth for HTTP and CONNECT.
export async function startChromeProxy(authenticatedUrl){
  const {Server}=await import('proxy-chain');
  const proxy=new Server({
    host:'127.0.0.1',port:0,verbose:false,
    prepareRequestFunction:()=>({upstreamProxyUrl:authenticatedUrl})
  });
  await proxy.listen();
  return {address:'http://127.0.0.1:'+proxy.port,close:()=>proxy.close(true)};
}
