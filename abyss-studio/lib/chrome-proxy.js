import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const secretScript=fileURLToPath(new URL('../scripts/chrome-proxy-secret.py',import.meta.url));
function resolvePythonBin(){
  const root=path.resolve(path.dirname(secretScript),'..');
  for(const cand of [
    process.env.ABYSS_PYTHON,
    path.resolve(root,'../runtime/python/python.exe'),
    path.resolve(root,'runtime/python/python.exe'),
  ]){
    if(cand && fs.existsSync(cand))return cand;
  }
  return 'python';
}
const formatError=()=>Error('Nhập http/https/socks5://[tài_khoản:mật_khẩu@]máy:cổng hoặc dán nhanh máy:cổng[:tài_khoản:mật_khẩu]. Với ký tự đặc biệt trong URL, dùng mã URL như %40 cho @.');

function isValidHost(host){
  if(!host || host.startsWith('-') || host.endsWith('-'))return false;
  if(host.startsWith('[') && host.endsWith(']'))return /^\[[a-f\d:.]+\]$/i.test(host);
  return /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host) && !host.includes('..');
}

function validateParsedUrl(raw,{allowSocks5Auth=true}={}){
  const match=/^(https?|socks5):\/\/(?:(?<login>[^@/?#\s\\]+)@)?(?<host>\[[a-f\d:.]+\]|[\w.-]+):(?<port>\d{1,5})\/?$/i.exec(raw);
  if(raw.length>2048 || !match || /[\u0000-\u001f\u007f]/.test(raw))throw formatError();
  if(!isValidHost(match.groups.host))throw formatError();
  let url;
  try{url=new URL(raw);}catch{throw formatError();}
  const port=Number(match.groups.port);
  if(!url.hostname || port<1 || port>65535)throw formatError();
  const authority=url.hostname+':'+port;
  const protocol=url.protocol.slice(0,-1);
  const server=url.protocol+'//'+authority;
  if(!match.groups.login)return {server,authenticatedUrl:'',protocol};
  if(url.protocol==='socks5:' && !allowSocks5Auth)throw Error('Proxy có tài khoản sử dụng HTTP hoặc HTTPS. SOCKS5 chỉ hỗ trợ địa chỉ máy và cổng.');
  if(!url.username || !url.password)throw formatError();
  try{
    const decodedUser=decodeURIComponent(url.username);
    const decodedPass=decodeURIComponent(url.password);
    if(!decodedUser || !decodedPass || /[:\u0000-\u001f\u007f]/.test(decodedUser) || /[\u0000-\u001f\u007f]/.test(decodedPass))throw formatError();
  }catch{throw formatError();}
  return {server,authenticatedUrl:url.protocol+'//'+url.username+':'+url.password+'@'+authority,protocol};
}

function normalizeShorthand(raw){
  // Normalize socks5h:// -> socks5:// (remote DNS is handled by SOCKS5 ATYP=0x03 / proxy-chain).
  const text=raw.replace(/^socks5h:\/\//i,'socks5://');
  if(text.includes('://')){
    // Allow shorthand scheme://host:port:user:pass when there is no '@' and no path slash before user:pass.
    const schemeShorthand=/^(https?|socks5):\/\/(?<host>\[[a-f\d:.]+\]|[a-z0-9][a-z0-9.-]*):(?<port>\d{1,5}):(?<user>[^:@/?#\s\\]+):(?<pass>[^\s]+)$/i.exec(text);
    if(schemeShorthand){
      const {1:scheme}=schemeShorthand;
      const {host,port,user,pass}=schemeShorthand.groups;
      if(!isValidHost(host))throw formatError();
      return `${scheme.toLowerCase()}://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`;
    }
    return text;
  }
  // Reject flag-like values without a scheme.
  if(text.startsWith('-'))throw formatError();
  // Shorthand: host:port:user:pass (checked BEFORE user:pass@host:port because password may contain '@' or '#')
  const four=/^(?<host>\[[a-f\d:.]+\]|[a-z0-9][a-z0-9.-]*):(?<port>\d{1,5}):(?<user>[^:\s/?#\\]+):(?<pass>[^\s]+)$/i.exec(text);
  if(four){
    const {host,port,user,pass}=four.groups;
    const portNum=Number(port);
    if(isValidHost(host) && portNum>=1 && portNum<=65535){
      return `http://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`;
    }
  }
  // Shorthand: user:pass@host:port
  const atIndex=text.lastIndexOf('@');
  if(atIndex>0){
    const login=text.slice(0,atIndex),hostPort=text.slice(atIndex+1);
    const hp=/^(?<host>\[[a-f\d:.]+\]|[a-z0-9][a-z0-9.-]*):(?<port>\d{1,5})$/i.exec(hostPort);
    const colon=login.indexOf(':');
    if(!hp || colon<=0 || colon===login.length-1)throw formatError();
    const user=login.slice(0,colon),pass=login.slice(colon+1);
    if(!isValidHost(hp.groups.host))throw formatError();
    if(/[/?#\\]/.test(user))throw formatError();
    try{
      if(/[:\u0000-\u001f\u007f]/.test(decodeURIComponent(user)))throw formatError();
    }catch{
      if(/[:\u0000-\u001f\u007f]/.test(user))throw formatError();
    }
    const encUser=/%[0-9a-f]{2}/i.test(user)?user:encodeURIComponent(user);
    const encPass=/%[0-9a-f]{2}/i.test(pass)?pass:encodeURIComponent(pass);
    return `http://${encUser}:${encPass}@${hp.groups.host}:${hp.groups.port}`;
  }
  if(/[/?#\\]/.test(text))throw formatError();
  // Shorthand: host:port
  const two=/^(?<host>\[[a-f\d:.]+\]|[a-z0-9][a-z0-9.-]*):(?<port>\d{1,5})$/i.exec(text);
  if(two){
    const {host,port}=two.groups;
    if(!isValidHost(host))throw formatError();
    return `http://${host}:${port}`;
  }
  throw formatError();
}

export function parseProxy(value,{allowSocks5Auth=true}={}){
  const raw=String(value ?? '').trim();
  if(!raw)return {server:'',authenticatedUrl:'',protocol:''};
  if(raw.length>2048 || /[\u0000-\u001f\u007f\s]/.test(raw))throw formatError();
  const normalized=normalizeShorthand(raw);
  return validateParsedUrl(normalized,{allowSocks5Auth});
}

export function sanitizeProxyText(text,secrets=[]){
  let out=String(text ?? '');
  out=out.replace(/((?:https?|socks5h?):\/\/)([^@\s/?#]+)@/gi,'$1***@');
  out=out.replace(/(Proxy-Authorization:\s*Basic\s+)[A-Za-z0-9+/=]+/gi,'$1***');
  for(const secret of secrets){
    if(typeof secret==='string' && secret.length>=2){
      out=out.split(secret).join('***');
    }
  }
  return out;
}

export function proxySecret(operation,input){
  const result=spawnSync(resolvePythonBin(),['-X','utf8',secretScript,operation],{
    input,windowsHide:true,timeout:8000,stdio:['pipe','pipe','ignore']
  });
  if(result.status!==0 || !result.stdout?.length)throw Error('Windows chưa đọc hoặc lưu được mật khẩu proxy cho tài khoản này.');
  return result.stdout;
}

// Chrome gets only a loopback address. The upstream receives Basic auth (HTTP/HTTPS) or RFC 1929 auth (SOCKS5).
export async function startChromeProxy(authenticatedUrl){
  const {Server}=await import('proxy-chain');
  const proxy=new Server({
    host:'127.0.0.1',port:0,verbose:false,
    prepareRequestFunction:()=>({upstreamProxyUrl:authenticatedUrl})
  });
  await proxy.listen();
  return {address:'http://127.0.0.1:'+proxy.port,close:()=>proxy.close(true)};
}
