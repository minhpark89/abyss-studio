/* Manage HTTP proxy configuration for the isolated local Muse2API gateway.
 * Credentials are stored only in data/muse-api-vip/.env and are NEVER returned
 * in API responses (only masked host:port and GeoIP diagnostics leave this module). */
import fs from 'node:fs';
import path from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {data,root} from './config.js';
import {checkProxy} from './proxy-checker.js';
import {GatewayError,resetAdminCookie} from './muse-api-client.js';

const execFileAsync=promisify(execFile);
const ENV_HEADER='# Proxy HTTP cho Muse2API (ưu tiên IP Mỹ US, tránh khối Châu Âu EU như DE/NL/FR/GB).\n';
const EU_BLOCKED=new Set(['AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE','IT','LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE','IS','LI','NO','GB','CH']);
const REGION_BLOCKED=new Set(['VN','CN','HK','MO','RU','BY','IR','KP','SY','CU']);
const PREFERRED_REGIONS=new Set(['US','CA','AU','NZ','SG','JP','KR']);

export function envFilePath(){
  return path.join(data,'muse-api-vip','.env');
}

export function parseMuseProxyInput(raw){
  const text=String(raw??'').trim();
  if(!text)return {empty:true,url:'',masked:'',host:'',port:null,scheme:'',hasAuth:false};
  if(/[\r\n\x00-\x1f\x7f\s]/.test(text)){
    throw new GatewayError('Chuỗi proxy không được chứa khoảng trắng hoặc ký tự xuống dòng.',400);
  }
  if(/^socks[45]h?:\/\//i.test(text)){
    throw new GatewayError('Muse Gateway dùng WebSocket nên chỉ hỗ trợ proxy HTTP (http://...), không hỗ trợ socks5://.',400);
  }
  let normalized=text;
  if(!/^https?:\/\//i.test(normalized)){
    const parts=normalized.split(':');
    if(parts.length===4&&/^\d{1,5}$/.test(parts[1])){
      // Webshare / common provider format: host:port:username:password
      const [host,port,user,pass]=parts;
      normalized=`http://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`;
    }else if(parts.length===2&&/^\d{1,5}$/.test(parts[1])){
      normalized=`http://${normalized}`;
    }else if(normalized.includes('@')){
      normalized=`http://${normalized}`;
    }else{
      throw new GatewayError('Định dạng proxy chưa đúng. Dùng http://user:pass@ip:port hoặc ip:port:user:pass (Webshare).',400);
    }
  }
  let parsed;
  try{parsed=new URL(normalized);}catch{throw new GatewayError('Địa chỉ proxy HTTP không hợp lệ.',400);}
  if(!['http:','https:'].includes(parsed.protocol)){
    throw new GatewayError('Chỉ hỗ trợ proxy HTTP hoặc HTTPS cho Muse Gateway.',400);
  }
  const port=Number(parsed.port||(parsed.protocol==='https:'?443:80));
  if(!parsed.hostname||!Number.isInteger(port)||port<1||port>65535){
    throw new GatewayError('Thiếu tên máy chủ hoặc cổng proxy hợp lệ (1–65535).',400);
  }
  const scheme=parsed.protocol.slice(0,-1);
  const hasAuth=Boolean(parsed.username||parsed.password);
  const masked=`${scheme}://${hasAuth?'***@':''}${parsed.hostname}:${port}`;
  return {empty:false,url:parsed.toString().replace(/\/$/,''),masked,host:parsed.hostname,port,scheme,hasAuth};
}

function readRawProxyFromEnv(){
  const file=envFilePath();
  if(!fs.existsSync(file))return '';
  const lines=fs.readFileSync(file,'utf8').split(/\r?\n/);
  for(const line of lines){
    const trimmed=line.trim();
    if(!trimmed||trimmed.startsWith('#'))continue;
    const eq=trimmed.indexOf('=');
    if(eq<1)continue;
    const key=trimmed.slice(0,eq).trim();
    if(key==='MUSE2API_PROXY'){
      return trimmed.slice(eq+1).trim().replace(/^(['"])(.*)\1$/,'$2');
    }
  }
  return '';
}

function readVpnRuntime(){
  try{
    const fp=path.join(data,'muse-vpn','runtime.json');
    if(!fs.existsSync(fp))return null;
    const obj=JSON.parse(fs.readFileSync(fp,'utf8'));
    if(!obj||obj.active!==true)return null;
    return {
      active:true,
      http_proxy:obj.http_proxy||'http://127.0.0.1:18619',
      conf_file:obj.conf_file||null,
      exit_ip:obj.exit_ip||null,
      country_code:obj.country_code||null,
      city:obj.city||null,
      isp:obj.isp||null,
      checked_at:obj.checked_at||null,
    };
  }catch{return null;}
}

export function getMuseProxyStatus(){
  const raw=readRawProxyFromEnv();
  const vpn_bridge=readVpnRuntime();
  if(!raw)return {configured:false,masked:'',host:'',port:null,scheme:'',hasAuth:false,vpn_bridge};
  try{
    const info=parseMuseProxyInput(raw);
    return {configured:!info.empty,masked:info.masked,host:info.host,port:info.port,scheme:info.scheme,hasAuth:info.hasAuth,vpn_bridge};
  }catch{
    return {configured:true,masked:'(cấu hình không hợp lệ)',host:'',port:null,scheme:'',hasAuth:false,invalid:true,vpn_bridge};
  }
}

export function classifyMuseRegion(countryCode){
  const cc=String(countryCode||'').trim().toUpperCase();
  if(!cc)return {verdict:'unknown',note:'Không xác định được quốc gia của IP; nên dùng proxy Mỹ (US).'};
  if(EU_BLOCKED.has(cc))return {verdict:'blocked_eu',note:`IP thuộc khối Châu Âu/UK (${cc}) — Meta Muse chặn EU (status=unavailable). Hãy đổi sang proxy Mỹ (US)!`};
  if(REGION_BLOCKED.has(cc))return {verdict:'blocked_region',note:`IP thuộc vùng hạn chế (${cc}) — Muse Video 2 thường chặn tạo video. Hãy dùng proxy Mỹ (US)!`};
  if(PREFERRED_REGIONS.has(cc))return {verdict:'ok',note:`Vùng ${cc} phù hợp cho Muse Video 2.`};
  return {verdict:'unknown',note:`Quốc gia ${cc} chưa xác nhận hỗ trợ Muse Video 2; ưu tiên proxy Mỹ (US).`};
}

export async function testMuseProxy(rawInput=''){
  const candidate=String(rawInput??'').trim();
  let targetUrl='',masked='';
  if(candidate){
    const parsed=parseMuseProxyInput(candidate);
    targetUrl=parsed.url;
    masked=parsed.masked;
  }else{
    const saved=readRawProxyFromEnv();
    if(saved){
      const parsed=parseMuseProxyInput(saved);
      targetUrl=parsed.url;
      masked=parsed.masked;
    }else{
      const vpn=readVpnRuntime();
      if(vpn?.active&&vpn.http_proxy){
        targetUrl=vpn.http_proxy;
        masked=`VPN tách luồng (${vpn.http_proxy})`;
      }
    }
  }
  const result=await checkProxy(targetUrl,{timeoutMs:10000});
  const region=result.ok?classifyMuseRegion(result.countryCode):{verdict:'error',note:result.error||'Không kết nối được tới proxy.'};
  return {
    ok:result.ok,
    mode:targetUrl?'proxy':'direct',
    masked:masked||'Mạng gốc (không proxy)',
    ip:result.ip,
    country:result.country,
    countryCode:result.countryCode,
    city:result.city,
    isp:result.isp,
    latencyMs:result.latencyMs,
    region_verdict:region.verdict,
    region_note:region.note,
    error:result.error||null,
  };
}

async function stopLocalGateway(){
  if(process.platform!=='win32')return false;
  try{
    const cmd="$c=Get-NetTCPConnection -LocalPort 18610 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if($c){$p=Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue; if($p -and $p.ProcessName -match 'muse2api|python'){Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue; Write-Output $c.OwningProcess}}";
    const {stdout}=await execFileAsync('powershell.exe',['-NoProfile','-NonInteractive','-Command',cmd],{windowsHide:true,timeout:8000});
    if(String(stdout||'').trim()){
      await new Promise(r=>setTimeout(r,800));
      return true;
    }
  }catch{}
  return false;
}

async function startLocalGateway(){
  const script=path.join(root,'scripts','muse-gateway.mjs');
  if(!fs.existsSync(script))return false;
  const child=spawn(process.execPath,[script],{cwd:root,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},windowsHide:true,detached:true,stdio:'ignore'});
  child.unref();
  for(let i=0;i<25;i++){
    await new Promise(r=>setTimeout(r,250));
    try{
      const r=await fetch('http://127.0.0.1:18610/healthz',{signal:AbortSignal.timeout(1000)});
      if(r.ok)return true;
    }catch{}
  }
  return false;
}

export async function saveMuseProxy(rawInput='',{restart=true}={}){
  const parsed=parseMuseProxyInput(rawInput);
  const file=envFilePath();
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const body=parsed.empty
    ?ENV_HEADER+'# MUSE2API_PROXY=http://username:password@ip:port\n'
    :ENV_HEADER+`MUSE2API_PROXY=${parsed.url}\n`;
  const tmp=file+'.'+process.pid+'.tmp';
  fs.writeFileSync(tmp,body,{encoding:'utf8',mode:0o600});
  fs.renameSync(tmp,file);
  resetAdminCookie();
  let restarted=false,online=false;
  if(restart){
    await stopLocalGateway();
    online=await startLocalGateway();
    restarted=online;
  }
  return {
    saved:true,
    restarted,
    online,
    proxy:getMuseProxyStatus(),
  };
}
