import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import {parseProxy,sanitizeProxyText} from './chrome-proxy.js';

const DEFAULT_TIMEOUT_MS=8000;
const MAX_BODY_BYTES=64*1024;
// All default endpoints use HTTPS so an HTTP-only proxy that fails HTTPS CONNECT
// (and would show "No internet" on YouTube/Google) can never falsely pass as OK.
const DEFAULT_ENDPOINTS=[
  'https://ipwho.is/',
  'https://ipinfo.io/json',
  'https://api.ipify.org?format=json',
];

let regionNames=null;
try{regionNames=new Intl.DisplayNames(['en'],{type:'region'});}catch{}

function countryNameFromCode(code){
  if(!code || !/^[A-Z]{2}$/.test(code) || !regionNames)return null;
  try{return regionNames.of(code) || null;}catch{return null;}
}

function clampTimeout(ms){
  const n=Number(ms);
  if(!Number.isFinite(n) || n<=0)return DEFAULT_TIMEOUT_MS;
  return Math.max(1000,Math.min(20_000,Math.round(n)));
}

function extractSecrets(urlObj){
  if(!urlObj)return [];
  const out=[];
  if(urlObj.username){
    out.push(urlObj.username);
    try{out.push(decodeURIComponent(urlObj.username));}catch{}
  }
  if(urlObj.password){
    out.push(urlObj.password);
    try{out.push(decodeURIComponent(urlObj.password));}catch{}
  }
  if(urlObj.username && urlObj.password){
    try{
      const basic=Buffer.from(decodeURIComponent(urlObj.username)+':'+decodeURIComponent(urlObj.password)).toString('base64');
      out.push(basic);
    }catch{}
  }
  return [...new Set(out.filter(s=>typeof s==='string' && s.length>=2))];
}

function formatProxyError(err,secrets){
  const code=err?.code || '';
  const raw=sanitizeProxyText(err?.message || String(err || 'Lỗi kết nối proxy'),secrets);
  if(err?.isAuthError)return raw;
  if(code==='ETIMEDOUT' || /timed? ?out|hết thời gian/i.test(raw))return 'Hết thời gian chờ kết nối proxy.';
  if(code==='ECONNREFUSED')return 'Proxy từ chối kết nối (ECONNREFUSED).';
  if(code==='ENOTFOUND' || code==='EAI_AGAIN')return 'Không phân giải được địa chỉ máy chủ proxy.';
  if(code==='ECONNRESET')return 'Kết nối tới proxy bị ngắt đột ngột (ECONNRESET).';
  if(code==='EHOSTUNREACH' || code==='ENETUNREACH')return 'Không thể định tuyến tới máy chủ proxy.';
  return raw || 'Kiểm tra proxy thất bại.';
}

function normalizeIpPayload(payload){
  if(!payload || typeof payload!=='object')return null;
  if(payload.success===false)return null;
  if(payload.status==='fail')return null;
  const ip=typeof payload.ip==='string' && payload.ip.trim()?payload.ip.trim()
    :typeof payload.query==='string' && payload.query.trim()?payload.query.trim():null;
  if(!ip)return null;
  let countryCode=typeof payload.country_code==='string'?payload.country_code.trim().toUpperCase()
    :typeof payload.countryCode==='string'?payload.countryCode.trim().toUpperCase():null;
  let country=typeof payload.country==='string' && payload.country.trim()?payload.country.trim():null;
  if(country && /^[A-Z]{2}$/.test(country) && !countryCode){
    countryCode=country;
    country=countryNameFromCode(countryCode) || country;
  }else if(countryCode && !country){
    country=countryNameFromCode(countryCode);
  }
  const city=typeof payload.city==='string' && payload.city.trim()?payload.city.trim():null;
  const ispRaw=payload.connection?.isp || payload.connection?.org || payload.isp || payload.org || null;
  const isp=typeof ispRaw==='string' && ispRaw.trim()?ispRaw.trim():null;
  return {ip,country:country || null,countryCode:countryCode || null,city,isp};
}

function readSocketBytes(socket,count,deadline){
  return new Promise((resolve,reject)=>{
    let buf=Buffer.alloc(0);
    const remaining=Math.max(50,deadline-Date.now());
    const timer=setTimeout(()=>{cleanup();reject(Object.assign(Error('Hết thời gian chờ phản hồi proxy.'),{code:'ETIMEDOUT'}));},remaining);
    function cleanup(){
      clearTimeout(timer);
      socket.pause();
      socket.removeListener('data',onData);
      socket.removeListener('error',onError);
      socket.removeListener('close',onClose);
      socket.removeListener('end',onEnd);
    }
    function onData(chunk){
      buf=Buffer.concat([buf,chunk]);
      if(buf.length>=count){
        cleanup();
        const head=buf.subarray(0,count);
        const rest=buf.subarray(count);
        if(rest.length)socket.unshift(rest);
        resolve(head);
      }
    }
    function onError(err){cleanup();reject(err);}
    function onClose(){cleanup();reject(Error('Proxy đóng kết nối sớm.'));}
    function onEnd(){cleanup();reject(Error('Proxy kết thúc kết nối sớm.'));}
    socket.on('data',onData);
    socket.on('error',onError);
    socket.on('close',onClose);
    socket.on('end',onEnd);
    socket.resume();
  });
}

function readHttpHeaderBlock(socket,deadline){
  return new Promise((resolve,reject)=>{
    let buf=Buffer.alloc(0);
    const remaining=Math.max(50,deadline-Date.now());
    const timer=setTimeout(()=>{cleanup();reject(Object.assign(Error('Hết thời gian chờ phản hồi CONNECT từ proxy.'),{code:'ETIMEDOUT'}));},remaining);
    function cleanup(){
      clearTimeout(timer);
      socket.pause();
      socket.removeListener('data',onData);
      socket.removeListener('error',onError);
      socket.removeListener('close',onClose);
      socket.removeListener('end',onEnd);
    }
    function onData(chunk){
      buf=Buffer.concat([buf,chunk]);
      const idx=buf.indexOf('\r\n\r\n');
      if(idx!==-1){
        cleanup();
        const headerText=buf.subarray(0,idx).toString('latin1');
        const rest=buf.subarray(idx+4);
        if(rest.length)socket.unshift(rest);
        resolve(headerText);
        return;
      }
      if(buf.length>16384){
        cleanup();
        reject(Error('Phản hồi tiêu đề CONNECT từ proxy quá lớn.'));
      }
    }
    function onError(err){cleanup();reject(err);}
    function onClose(){cleanup();reject(Error('Proxy đóng kết nối khi thiết lập tunnel.'));}
    function onEnd(){cleanup();reject(Error('Proxy kết thúc kết nối khi thiết lập tunnel.'));}
    socket.on('data',onData);
    socket.on('error',onError);
    socket.on('close',onClose);
    socket.on('end',onEnd);
    socket.resume();
  });
}

function connectSocket({host,port,useTls,servername,ca,deadline}){
  return new Promise((resolve,reject)=>{
    const remaining=Math.max(100,deadline-Date.now());
    let settled=false;
    const sock=useTls
      ?tls.connect({host,port,servername:servername || host,...(ca?{ca}:{})})
      :net.connect({host,port});
    const event=useTls?'secureConnect':'connect';
    const timer=setTimeout(()=>{
      if(settled)return;
      settled=true;
      sock.destroy();
      reject(Object.assign(Error('Hết thời gian chờ kết nối proxy.'),{code:'ETIMEDOUT'}));
    },remaining);
    sock.once(event,()=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      resolve(sock);
    });
    sock.once('error',err=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

function upgradeToTls(socket,servername,ca,deadline){
  return new Promise((resolve,reject)=>{
    const remaining=Math.max(100,deadline-Date.now());
    let settled=false;
    socket.resume();
    const tlsSock=tls.connect({socket,servername,...(ca?{ca}:{})});
    const timer=setTimeout(()=>{
      if(settled)return;
      settled=true;
      tlsSock.destroy();
      reject(Object.assign(Error('Hết thời gian chờ bắt tay TLS qua proxy.'),{code:'ETIMEDOUT'}));
    },remaining);
    tlsSock.once('secureConnect',()=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      resolve(tlsSock);
    });
    tlsSock.once('error',err=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

function httpGetOverSocket(socket,targetUrl,deadline){
  return new Promise((resolve,reject)=>{
    const remaining=Math.max(100,deadline-Date.now());
    let settled=false;
    const finish=(err,value)=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      if(err){socket.destroy();reject(err);}
      else resolve(value);
    };
    const timer=setTimeout(()=>finish(Object.assign(Error('Hết thời gian chờ phản hồi từ máy chủ kiểm tra IP.'),{code:'ETIMEDOUT'})),remaining);
    const singleAgent=new http.Agent({keepAlive:false});
    singleAgent.createConnection=()=>socket;
    const req=http.request({
      host:targetUrl.hostname,
      port:Number(targetUrl.port || (targetUrl.protocol==='https:'?443:80)),
      path:targetUrl.pathname+targetUrl.search,
      method:'GET',
      agent:singleAgent,
      headers:{
        Host:targetUrl.host,
        Accept:'application/json',
        'User-Agent':'AbyssStudio-ProxyCheck/1.0',
        Connection:'close',
      },
    },res=>{
      const chunks=[];
      let size=0;
      res.on('data',chunk=>{
        size+=chunk.length;
        if(size>MAX_BODY_BYTES){
          res.destroy();
          finish(Error('Phản hồi kiểm tra IP quá lớn.'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end',()=>{
        const body=Buffer.concat(chunks).toString('utf8');
        finish(null,{statusCode:res.statusCode || 0,body});
      });
      res.on('error',err=>finish(err));
    });
    req.on('socket',s=>s.resume());
    req.on('error',err=>finish(err));
    req.end();
  });
}

function directHttpGet(targetUrl,ca,deadline){
  return new Promise((resolve,reject)=>{
    const remaining=Math.max(100,deadline-Date.now());
    let settled=false;
    const mod=targetUrl.protocol==='https:'?https:http;
    const finish=(err,value)=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      if(err)reject(err);else resolve(value);
    };
    const req=mod.request(targetUrl,{
      method:'GET',
      agent:false,
      ...(ca && targetUrl.protocol==='https:'?{ca}:{}),
      headers:{
        Accept:'application/json',
        'User-Agent':'AbyssStudio-ProxyCheck/1.0',
        Connection:'close',
      },
    },res=>{
      const chunks=[];
      let size=0;
      res.on('data',chunk=>{
        size+=chunk.length;
        if(size>MAX_BODY_BYTES){res.destroy();finish(Error('Phản hồi kiểm tra IP quá lớn.'));return;}
        chunks.push(chunk);
      });
      res.on('end',()=>finish(null,{statusCode:res.statusCode || 0,body:Buffer.concat(chunks).toString('utf8')}));
      res.on('error',err=>finish(err));
    });
    const timer=setTimeout(()=>{req.destroy();finish(Object.assign(Error('Hết thời gian chờ kết nối trực tiếp.'),{code:'ETIMEDOUT'}));},remaining);
    req.on('socket',s=>s.resume());
    req.on('error',err=>finish(err));
    req.end();
  });
}

async function fetchViaHttpProxy(proxyUrl,targetUrl,ca,deadline){
  const proxyHost=proxyUrl.hostname;
  const proxyPort=Number(proxyUrl.port || (proxyUrl.protocol==='https:'?443:80));
  const useTlsProxy=proxyUrl.protocol==='https:';
  const authHeader=(proxyUrl.username && proxyUrl.password)
    ?'Basic '+Buffer.from(decodeURIComponent(proxyUrl.username)+':'+decodeURIComponent(proxyUrl.password)).toString('base64')
    :null;

  if(targetUrl.protocol==='http:'){
    // Plain HTTP target via HTTP/HTTPS proxy (absolute-form request URI).
    return new Promise((resolve,reject)=>{
      const remaining=Math.max(100,deadline-Date.now());
      let settled=false;
      const mod=useTlsProxy?https:http;
      const finish=(err,value)=>{
        if(settled)return;
        settled=true;
        clearTimeout(timer);
        if(err)reject(err);else resolve(value);
      };
      const headers={
        Host:targetUrl.host,
        Accept:'application/json',
        'User-Agent':'AbyssStudio-ProxyCheck/1.0',
        'Proxy-Connection':'close',
        Connection:'close',
      };
      if(authHeader)headers['Proxy-Authorization']=authHeader;
      const req=mod.request({
        host:proxyHost,
        port:proxyPort,
        method:'GET',
        path:targetUrl.href,
        agent:false,
        ...(useTlsProxy && ca?{ca}:{}),
        headers,
      },res=>{
        if(res.statusCode===407){
          res.resume();
          finish(Object.assign(Error('Proxy yêu cầu hoặc từ chối tài khoản/mật khẩu (HTTP 407).'),{isAuthError:true}));
          return;
        }
        const chunks=[];
        let size=0;
        res.on('data',chunk=>{
          size+=chunk.length;
          if(size>MAX_BODY_BYTES){res.destroy();finish(Error('Phản hồi kiểm tra IP quá lớn.'));return;}
          chunks.push(chunk);
        });
        res.on('end',()=>finish(null,{statusCode:res.statusCode || 0,body:Buffer.concat(chunks).toString('utf8')}));
        res.on('error',err=>finish(err));
      });
      const timer=setTimeout(()=>{req.destroy();finish(Object.assign(Error('Hết thời gian chờ kết nối proxy.'),{code:'ETIMEDOUT'}));},remaining);
      req.on('error',err=>finish(err));
      req.end();
    });
  }

  // HTTPS target via HTTP/HTTPS CONNECT tunnel.
  const targetHost=targetUrl.hostname;
  const targetPort=Number(targetUrl.port || 443);
  const authority=(net.isIP(targetHost)===6?`[${targetHost}]`:targetHost)+':'+targetPort;
  const sock=await connectSocket({host:proxyHost,port:proxyPort,useTls:useTlsProxy,servername:proxyHost,ca,deadline});
  try{
    const lines=[
      `CONNECT ${authority} HTTP/1.1`,
      `Host: ${authority}`,
      'Proxy-Connection: keep-alive',
    ];
    if(authHeader)lines.push(`Proxy-Authorization: ${authHeader}`);
    sock.write(lines.join('\r\n')+'\r\n\r\n');
    const headerBlock=await readHttpHeaderBlock(sock,deadline);
    const firstLine=headerBlock.split('\r\n')[0] || '';
    const statusMatch=/^HTTP\/\d\.\d\s+(\d{3})/i.exec(firstLine);
    const statusCode=statusMatch?Number(statusMatch[1]):0;
    if(statusCode===407){
      throw Object.assign(Error('Proxy yêu cầu hoặc từ chối tài khoản/mật khẩu (HTTP 407).'),{isAuthError:true});
    }
    if(statusCode<200 || statusCode>=300){
      throw Error(`Proxy CONNECT từ chối kết nối (HTTP ${statusCode || 'không xác định'}).`);
    }
    const tlsSock=await upgradeToTls(sock,targetHost,ca,deadline);
    return await httpGetOverSocket(tlsSock,targetUrl,deadline);
  }catch(err){
    sock.destroy();
    throw err;
  }
}

const SOCKS5_ERRORS={
  0x01:'Lỗi chung từ máy chủ SOCKS5.',
  0x02:'Proxy SOCKS5 chặn kết nối theo quy tắc.',
  0x03:'Mạng đích không thể truy cập qua SOCKS5.',
  0x04:'Máy chủ đích không thể truy cập qua SOCKS5.',
  0x05:'Máy chủ đích từ chối kết nối qua SOCKS5.',
  0x06:'Hết TTL khi định tuyến qua SOCKS5.',
  0x07:'Proxy SOCKS5 không hỗ trợ lệnh CONNECT.',
  0x08:'Proxy SOCKS5 không hỗ trợ kiểu địa chỉ này.',
};

async function fetchViaSocks5Proxy(proxyUrl,targetUrl,ca,deadline){
  const proxyHost=proxyUrl.hostname;
  const proxyPort=Number(proxyUrl.port || 1080);
  const hasAuth=Boolean(proxyUrl.username && proxyUrl.password);
  const sock=await connectSocket({host:proxyHost,port:proxyPort,useTls:false,deadline});
  try{
    // RFC 1928 Greeting
    const methods=hasAuth?Buffer.from([0x05,0x02,0x00,0x02]):Buffer.from([0x05,0x01,0x00]);
    sock.write(methods);
    const greet=await readSocketBytes(sock,2,deadline);
    if(greet[0]!==0x05)throw Error('Máy chủ không phản hồi đúng giao thức SOCKS5.');
    if(greet[1]===0xff){
      throw Object.assign(Error(hasAuth?'Proxy SOCKS5 không hỗ trợ xác thực tài khoản/mật khẩu.':'Proxy SOCKS5 yêu cầu tài khoản và mật khẩu.'),{isAuthError:true});
    }
    // RFC 1929 Username/Password Authentication
    if(greet[1]===0x02){
      if(!hasAuth)throw Object.assign(Error('Proxy SOCKS5 yêu cầu tài khoản và mật khẩu.'),{isAuthError:true});
      const uBuf=Buffer.from(decodeURIComponent(proxyUrl.username),'utf8');
      const pBuf=Buffer.from(decodeURIComponent(proxyUrl.password),'utf8');
      if(uBuf.length>255 || pBuf.length>255)throw Object.assign(Error('Tài khoản hoặc mật khẩu SOCKS5 vượt quá 255 byte.'),{isAuthError:true});
      sock.write(Buffer.concat([Buffer.from([0x01,uBuf.length]),uBuf,Buffer.from([pBuf.length]),pBuf]));
      const authReply=await readSocketBytes(sock,2,deadline);
      if(authReply[1]!==0x00){
        throw Object.assign(Error('Proxy SOCKS5 từ chối tài khoản hoặc mật khẩu.'),{isAuthError:true});
      }
    }else if(greet[1]!==0x00){
      throw Error('Proxy SOCKS5 chọn phương thức xác thực không được hỗ trợ.');
    }

    // RFC 1928 CONNECT Request (ATYP=0x03 remote DNS for hostnames, 0x01 for IPv4, 0x04 for IPv6)
    const targetHost=targetUrl.hostname.replace(/^\[|\]$/g,'');
    const targetPort=Number(targetUrl.port || (targetUrl.protocol==='https:'?443:80));
    const ipType=net.isIP(targetHost);
    let addrPart;
    if(ipType===4){
      const octets=targetHost.split('.').map(Number);
      addrPart=Buffer.from([0x01,...octets]);
    }else if(ipType===6){
      const hostBuf=Buffer.from(targetHost,'ascii');
      addrPart=Buffer.concat([Buffer.from([0x03,hostBuf.length]),hostBuf]);
    }else{
      const hostBuf=Buffer.from(targetHost,'ascii');
      if(hostBuf.length>255)throw Error('Tên miền đích quá dài cho SOCKS5.');
      addrPart=Buffer.concat([Buffer.from([0x03,hostBuf.length]),hostBuf]);
    }
    const portBuf=Buffer.alloc(2);
    portBuf.writeUInt16BE(targetPort,0);
    sock.write(Buffer.concat([Buffer.from([0x05,0x01,0x00]),addrPart,portBuf]));

    const head=await readSocketBytes(sock,4,deadline);
    if(head[0]!==0x05)throw Error('Phản hồi CONNECT SOCKS5 không hợp lệ.');
    if(head[1]!==0x00)throw Error(SOCKS5_ERRORS[head[1]] || `SOCKS5 từ chối kết nối (mã 0x${head[1].toString(16)}).`);
    // Drain BND.ADDR + BND.PORT
    if(head[3]===0x01)await readSocketBytes(sock,4+2,deadline);
    else if(head[3]===0x04)await readSocketBytes(sock,16+2,deadline);
    else if(head[3]===0x03){
      const len=await readSocketBytes(sock,1,deadline);
      await readSocketBytes(sock,len[0]+2,deadline);
    }else throw Error('Địa chỉ ràng buộc SOCKS5 không hợp lệ.');

    const activeSock=targetUrl.protocol==='https:'
      ?await upgradeToTls(sock,targetHost,ca,deadline)
      :sock;
    return await httpGetOverSocket(activeSock,targetUrl,deadline);
  }catch(err){
    sock.destroy();
    throw err;
  }
}

export async function checkProxy(proxyInput,{timeoutMs=DEFAULT_TIMEOUT_MS,endpoints=DEFAULT_ENDPOINTS,ca=null}={}){
  const startedAt=Date.now();
  const checkedAt=new Date(startedAt).toISOString();
  const timeout=clampTimeout(timeoutMs);
  const raw=String(proxyInput ?? '').trim();

  let parsed={server:'',authenticatedUrl:'',protocol:''};
  let proxyUrl=null;
  if(raw){
    parsed=parseProxy(raw,{allowSocks5Auth:true});
    proxyUrl=new URL(parsed.authenticatedUrl || parsed.server);
  }
  const protocol=parsed.protocol || 'direct';
  const secrets=extractSecrets(proxyUrl);
  const deadline=startedAt+timeout;
  const list=Array.isArray(endpoints) && endpoints.length?endpoints:DEFAULT_ENDPOINTS;

  let lastError=null;
  for(let i=0;i<list.length;i++){
    if(Date.now()>=deadline){
      lastError=Object.assign(Error('Hết thời gian chờ kết nối proxy.'),{code:'ETIMEDOUT'});
      break;
    }
    const endpoint=list[i];
    const remainingEndpoints=list.length-i;
    const perTryBudget=Math.max(1500,Math.floor((deadline-Date.now())/Math.max(1,remainingEndpoints===1?1:Math.min(2,remainingEndpoints))));
    const tryDeadline=Math.min(deadline,Date.now()+perTryBudget);
    let targetUrl;
    try{targetUrl=new URL(endpoint);}catch{continue;}
    try{
      let response;
      if(protocol==='direct'){
        response=await directHttpGet(targetUrl,ca,tryDeadline);
      }else if(protocol==='socks5'){
        response=await fetchViaSocks5Proxy(proxyUrl,targetUrl,ca,tryDeadline);
      }else{
        response=await fetchViaHttpProxy(proxyUrl,targetUrl,ca,tryDeadline);
      }
      if(response.statusCode<200 || response.statusCode>=300){
        throw Error(`Máy chủ kiểm tra IP trả về HTTP ${response.statusCode}.`);
      }
      let data;
      try{data=JSON.parse(response.body);}catch{throw Error('Phản hồi kiểm tra IP không phải JSON hợp lệ.');}
      const info=normalizeIpPayload(data);
      if(!info)throw Error('Không đọc được địa chỉ IP từ dịch vụ kiểm tra.');
      return {
        ok:true,
        ip:info.ip,
        country:info.country,
        countryCode:info.countryCode,
        city:info.city,
        isp:info.isp,
        protocol,
        latencyMs:Math.max(1,Date.now()-startedAt),
        checkedAt,
        error:null,
      };
    }catch(err){
      lastError=err;
      // Don't retry fallback endpoints on definitive proxy authentication errors.
      if(err?.isAuthError)break;
    }
  }

  return {
    ok:false,
    ip:null,
    country:null,
    countryCode:null,
    city:null,
    isp:null,
    protocol,
    latencyMs:Math.max(1,Date.now()-startedAt),
    checkedAt,
    error:formatProxyError(lastError,secrets),
  };
}

export async function checkProxiesBatch(items,{concurrency=4,timeoutMs=DEFAULT_TIMEOUT_MS,endpoints=DEFAULT_ENDPOINTS,ca=null}={}){
  const limit=Math.max(1,Math.min(8,Number(concurrency) || 4));
  const results=new Array(items.length);
  let cursor=0;
  async function worker(){
    while(cursor<items.length){
      const idx=cursor++;
      const item=items[idx];
      const res=await checkProxy(item.proxy,{timeoutMs,endpoints,ca});
      results[idx]={...item,result:res};
    }
  }
  await Promise.all(Array.from({length:Math.min(limit,items.length)},()=>worker()));
  return results;
}
