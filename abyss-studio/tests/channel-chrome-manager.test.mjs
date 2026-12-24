import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';

// Isolate LOCALAPPDATA BEFORE importing channel-chrome / native-profiles so real PC Chrome & Abyss settings are NEVER touched.
const tempLocalAppData=fs.mkdtempSync(path.join(os.tmpdir(),'abyss-chrome-mgr-test-'));
const originalLocalAppData=process.env.LOCALAPPDATA;
process.env.LOCALAPPDATA=tempLocalAppData;

const fakePersonalChromeDir=path.join(tempLocalAppData,'Google','Chrome','User Data');
fs.mkdirSync(path.join(fakePersonalChromeDir,'Default'),{recursive:true});
fs.mkdirSync(path.join(fakePersonalChromeDir,'Profile 30'),{recursive:true});
fs.mkdirSync(path.join(fakePersonalChromeDir,'Profile 33'),{recursive:true});
const personalLocalStateRaw=JSON.stringify({
  profile:{
    last_used:'Profile 33',
    last_active_profiles:['Profile 30','Profile 33'],
    info_cache:{
      Default:{name:'Personal Default'},
      'Profile 30':{name:'Muse Owner'},
      'Profile 33':{name:'Weather Owner'},
    },
  },
  background_mode:{enabled:true},
},null,2);
fs.writeFileSync(path.join(fakePersonalChromeDir,'Local State'),personalLocalStateRaw);

const studioRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');

const {parseProxy,sanitizeProxyText,startChromeProxy}=await import('../lib/chrome-proxy.js');
const {checkProxy}=await import('../lib/proxy-checker.js');
const {
  summarizeChromeProcesses,
  closeDedicatedChrome,
  isPersonalChromeDir,
  isValidDedicatedDir,
  normalizeDirPath,
  personalChromeLocalAppData,
  personalChromeUserDataDir,
  readPersonalActiveDirectories,
}=await import('../lib/chrome-process.js');
const {availableProfiles}=await import('../lib/native-profiles.js');
const {
  chromeSettings,
  chromeSettingsWithLive,
  liveChromeStatus,
  saveChrome,
  savePcProxy,
  proxyServer,
  chromeArgs,
  createDedicatedProfile,
  updateInventoryProfile,
  deleteDedicatedProfile,
  checkProfileProxy,
  openChrome,
  closeChromeProfile,
  resolveCodexProfile,
  closeAllChannelBridges,
}=await import('../lib/channel-chrome.js');
const {isAuthOrBotChallenge}=await import('../lib/channel-browser.js');

test.after(async ()=>{
  // Assert fake personal Chrome Local State was NEVER mutated by any test.
  assert.equal(
    fs.readFileSync(path.join(fakePersonalChromeDir,'Local State'),'utf8'),
    personalLocalStateRaw,
    'Personal Chrome Local State must stay untouched byte-for-byte',
  );
  await closeAllChannelBridges();
  if(originalLocalAppData===undefined)delete process.env.LOCALAPPDATA;
  else process.env.LOCALAPPDATA=originalLocalAppData;
  fs.rmSync(tempLocalAppData,{recursive:true,force:true,maxRetries:6,retryDelay:150});
});

test('parseProxy supports HTTP/HTTPS/SOCKS5 + auth + smart-paste shorthand while proxyServer keeps legacy guard',()=>{
  assert.deepEqual(parseProxy(''),{server:'',authenticatedUrl:'',protocol:''});

  // Smart paste host:port
  const hp=parseProxy('198.51.100.10:8080');
  assert.equal(hp.server,'http://198.51.100.10:8080');
  assert.equal(hp.authenticatedUrl,'');
  assert.equal(hp.protocol,'http');

  // Smart paste host:port:user:pass with special characters in password
  const four=parseProxy('198.51.100.11:8080:myuser:p@ss:1#2');
  assert.equal(four.server,'http://198.51.100.11:8080');
  assert.equal(four.authenticatedUrl,'http://myuser:p%40ss%3A1%232@198.51.100.11:8080');
  assert.equal(four.protocol,'http');

  // Smart paste user:pass@host:port
  const uphp=parseProxy('alice:s3cr3t@proxy.example.com:3128');
  assert.equal(uphp.server,'http://proxy.example.com:3128');
  assert.equal(uphp.authenticatedUrl,'http://alice:s3cr3t@proxy.example.com:3128');

  // SOCKS5 + auth & socks5h normalization
  const s5=parseProxy('socks5://suser:spass@203.0.113.5:1080');
  assert.equal(s5.server,'socks5://203.0.113.5:1080');
  assert.equal(s5.authenticatedUrl,'socks5://suser:spass@203.0.113.5:1080');
  assert.equal(s5.protocol,'socks5');

  const s5h=parseProxy('socks5h://suser:spass@203.0.113.5:1080');
  assert.equal(s5h.server,'socks5://203.0.113.5:1080');
  assert.equal(s5h.authenticatedUrl,'socks5://suser:spass@203.0.113.5:1080');

  const s5Short=parseProxy('socks5://203.0.113.6:1080:socku:sockp');
  assert.equal(s5Short.server,'socks5://203.0.113.6:1080');
  assert.equal(s5Short.authenticatedUrl,'socks5://socku:sockp@203.0.113.6:1080');

  // HTTPS + auth
  const httpsP=parseProxy('https://u1:p1@proxy.example.com:8443');
  assert.equal(httpsP.server,'https://proxy.example.com:8443');
  assert.equal(httpsP.authenticatedUrl,'https://u1:p1@proxy.example.com:8443');
  assert.equal(httpsP.protocol,'https');

  // Legacy proxyServer() backwards-compatibility (must still reject socks5 auth and malformed values)
  for(const bad of [
    'socks5://user:pass@server:1234',
    'http://user@server:1234',
    'http://u%3As:p@server:80',
    'http://host:80/path',
    'http://server:65536',
    'ftp://server:21',
    '--proxy-server=a',
    'socks5://host:0',
  ]){
    assert.throws(()=>proxyServer(bad),`Expected proxyServer to reject ${bad}`);
  }

  // Sanitization scrubs credentials
  const scrubbed=sanitizeProxyText(
    'Error connecting to socks5://secretUser:superSecretPass@1.2.3.4:1080 with Proxy-Authorization: Basic dXNlcjpwYXNz',
    ['secretUser','superSecretPass'],
  );
  assert.ok(!scrubbed.includes('secretUser'));
  assert.ok(!scrubbed.includes('superSecretPass'));
  assert.ok(!scrubbed.includes('dXNlcjpwYXNz'));
});

test('proxy-checker validates direct, HTTP Basic auth, 407 redaction, HTTP CONNECT, SOCKS5+auth, and endpoint fallback',async ()=>{
  const secretUser='chkuser-'+randomUUID().slice(0,8);
  const secretPass='chkpass-'+randomUUID().slice(0,8);
  const expectedBasic='Basic '+Buffer.from(secretUser+':'+secretPass).toString('base64');

  // Local mock IP info server (simulates ipwho.is / ip-api.com + fallback failure on /fail)
  const ipApi=http.createServer((req,res)=>{
    if(req.url==='/fail'){
      res.writeHead(500,{'Content-Type':'application/json'});
      res.end(JSON.stringify({success:false}));
      return;
    }
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({
      success:true,
      ip:'203.0.113.77',
      country:'United States',
      country_code:'US',
      city:'Los Angeles',
      connection:{isp:'Mock Residential ISP'},
    }));
  });
  ipApi.listen(0,'127.0.0.1');
  await once(ipApi,'listening');
  const ipApiPort=ipApi.address().port;

  // Local mock HTTP + CONNECT proxy with Basic auth
  const connectLog=[];
  const httpProxy=http.createServer((req,res)=>{
    if(req.headers['proxy-authorization']!==expectedBasic){
      res.writeHead(407,{'Proxy-Authenticate':'Basic realm="Mock"'});
      res.end(`Denied for ${secretUser}:${secretPass}`);
      return;
    }
    const target=new URL(req.url);
    const up=http.get({host:target.hostname,port:target.port,path:target.pathname+target.search},upRes=>{
      res.writeHead(upRes.statusCode,upRes.headers);
      upRes.pipe(res);
    });
    up.on('error',err=>{res.writeHead(502);res.end(err.message);});
  });
  httpProxy.on('connect',(req,clientSocket)=>{
    const authOk=req.headers['proxy-authorization']===expectedBasic;
    connectLog.push({url:req.url,authOk});
    if(!authOk){
      clientSocket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
      return;
    }
    clientSocket.end('HTTP/1.1 502 Mock Tunnel Reached\r\n\r\n');
  });
  httpProxy.listen(0,'127.0.0.1');
  await once(httpProxy,'listening');
  const httpProxyPort=httpProxy.address().port;

  // Local mock SOCKS5 proxy supporting RFC 1929 username/password auth + remote CONNECT
  const socksLog=[];
  const socksProxy=net.createServer(socket=>{
    let stage=0;
    let buf=Buffer.alloc(0);
    let upstream=null;
    const handle=()=>{
      if(stage===0){
        if(buf.length<2)return;
        const nMethods=buf[1];
        if(buf.length<2+nMethods)return;
        const methods=[...buf.subarray(2,2+nMethods)];
        buf=buf.subarray(2+nMethods);
        if(!methods.includes(0x02)){
          socket.end(Buffer.from([0x05,0xff]));
          return;
        }
        socket.write(Buffer.from([0x05,0x02]));
        stage=1;
        handle();
      }else if(stage===1){
        if(buf.length<2)return;
        const uLen=buf[1];
        if(buf.length<2+uLen+1)return;
        const pLen=buf[2+uLen];
        if(buf.length<2+uLen+1+pLen)return;
        const u=buf.subarray(2,2+uLen).toString('utf8');
        const p=buf.subarray(3+uLen,3+uLen+pLen).toString('utf8');
        buf=buf.subarray(3+uLen+pLen);
        const ok=u===secretUser && p===secretPass;
        socksLog.push({authOk:ok});
        socket.write(Buffer.from([0x01,ok?0x00:0x01]));
        if(!ok){socket.end();return;}
        stage=2;
        handle();
      }else if(stage===2){
        if(buf.length<4)return;
        const atyp=buf[3];
        let host='',offset=4;
        if(atyp===0x01){
          if(buf.length<10)return;
          host=[buf[4],buf[5],buf[6],buf[7]].join('.');
          offset=8;
        }else if(atyp===0x03){
          if(buf.length<5)return;
          const dLen=buf[4];
          if(buf.length<5+dLen+2)return;
          host=buf.subarray(5,5+dLen).toString('ascii');
          offset=5+dLen;
        }else{
          socket.end(Buffer.from([0x05,0x08,0x00,0x01,0,0,0,0,0,0]));
          return;
        }
        const port=buf.readUInt16BE(offset);
        buf=buf.subarray(offset+2);
        stage=3;
        upstream=net.connect({host,port},()=>{
          socket.write(Buffer.from([0x05,0x00,0x00,0x01,127,0,0,1,0,0]));
          if(buf.length)upstream.write(buf);
          socket.pipe(upstream);
          upstream.pipe(socket);
        });
        upstream.on('error',()=>socket.destroy());
      }
    };
    socket.on('data',chunk=>{
      if(stage<3){buf=Buffer.concat([buf,chunk]);handle();}
    });
    socket.on('error',()=>upstream?.destroy());
  });
  socksProxy.listen(0,'127.0.0.1');
  await once(socksProxy,'listening');
  const socksPort=socksProxy.address().port;

  try{
    const endpoints=[`http://127.0.0.1:${ipApiPort}/fail`,`http://127.0.0.1:${ipApiPort}/json`];

    // 1. Direct check + fallback from /fail to /json
    const direct=await checkProxy('',{endpoints,timeoutMs:4000});
    assert.equal(direct.ok,true);
    assert.equal(direct.protocol,'direct');
    assert.equal(direct.ip,'203.0.113.77');
    assert.equal(direct.countryCode,'US');
    assert.equal(direct.city,'Los Angeles');
    assert.equal(direct.isp,'Mock Residential ISP');
    assert.equal(direct.error,null);

    // 2. HTTP proxy with smart-paste host:port:user:pass
    const httpOk=await checkProxy(`127.0.0.1:${httpProxyPort}:${secretUser}:${secretPass}`,{endpoints,timeoutMs:4000});
    assert.equal(httpOk.ok,true);
    assert.equal(httpOk.protocol,'http');
    assert.equal(httpOk.ip,'203.0.113.77');

    // 3. HTTP proxy wrong credentials -> 407, ZERO credential leak
    const badPass='WrongSecret999';
    const httpBad=await checkProxy(`http://${secretUser}:${badPass}@127.0.0.1:${httpProxyPort}`,{endpoints,timeoutMs:4000});
    assert.equal(httpBad.ok,false);
    assert.match(httpBad.error,/407/);
    assert.ok(!JSON.stringify(httpBad).includes(secretUser));
    assert.ok(!JSON.stringify(httpBad).includes(badPass));

    // 4. HTTP CONNECT path sends Proxy-Authorization on HTTPS target
    const connectRes=await checkProxy(`http://${secretUser}:${secretPass}@127.0.0.1:${httpProxyPort}`,{
      endpoints:['https://ipwho.test:443/'],
      timeoutMs:4000,
    });
    assert.equal(connectRes.ok,false);
    assert.equal(connectLog.length,1);
    assert.equal(connectLog[0].authOk,true);
    assert.equal(connectLog[0].url,'ipwho.test:443');
    assert.ok(!JSON.stringify(connectRes).includes(secretPass));

    // 5. SOCKS5 proxy with RFC 1929 auth
    const socksOk=await checkProxy(`socks5://${secretUser}:${secretPass}@127.0.0.1:${socksPort}`,{endpoints,timeoutMs:4000});
    assert.equal(socksOk.ok,true);
    assert.equal(socksOk.protocol,'socks5');
    assert.equal(socksOk.ip,'203.0.113.77');

    // 6. SOCKS5 proxy wrong auth -> ZERO credential leak
    const socksBad=await checkProxy(`socks5://${secretUser}:${badPass}@127.0.0.1:${socksPort}`,{endpoints,timeoutMs:4000});
    assert.equal(socksBad.ok,false);
    assert.match(socksBad.error,/SOCKS5/);
    assert.ok(!JSON.stringify(socksBad).includes(secretUser));
    assert.ok(!JSON.stringify(socksBad).includes(badPass));

    // 7. proxy-chain loopback bridge with SOCKS5+auth works end-to-end
    const bridge=await startChromeProxy(`socks5://${secretUser}:${secretPass}@127.0.0.1:${socksPort}`);
    try{
      const bUrl=new URL(bridge.address);
      const req=http.get({hostname:bUrl.hostname,port:bUrl.port,path:`http://127.0.0.1:${ipApiPort}/json`,agent:false});
      const [res]=await once(req,'response');
      assert.equal(res.statusCode,200);
      let body='';
      for await(const chunk of res)body+=chunk;
      assert.equal(JSON.parse(body).ip,'203.0.113.77');
    }finally{
      await bridge.close();
    }
  }finally{
    ipApi.closeAllConnections();ipApi.close();
    httpProxy.closeAllConnections();httpProxy.close();
    socksProxy.close();
  }
});

test('chrome-process accurately rolls up ParentProcessId trees and hard-refuses closing personal Chrome',async ()=>{
  const dedDirA=path.join(tempLocalAppData,'AbyssStudio','ChannelChrome','af-us-01');
  const dedDirB=path.join(tempLocalAppData,'AbyssStudio','ChannelChrome','wc-eu-01');
  fs.mkdirSync(dedDirA,{recursive:true});
  fs.mkdirSync(dedDirB,{recursive:true});

  assert.equal(isPersonalChromeDir(''),true);
  assert.equal(isPersonalChromeDir(fakePersonalChromeDir),true);
  assert.equal(isPersonalChromeDir(dedDirA),false);
  assert.equal(isValidDedicatedDir(dedDirA),true);
  assert.equal(isValidDedicatedDir(fakePersonalChromeDir),false);
  assert.equal(isValidDedicatedDir(path.join(tempLocalAppData,'AbyssStudio','ChannelChrome','settings')),false);
  assert.equal(isValidDedicatedDir(path.join(tempLocalAppData,'AbyssStudio','ChannelChrome','pc-chrome-profile-33')),false);

  const mockProcs=[
    // Dedicated profile A root + 2 children (children omit --user-data-dir!)
    {pid:1001,parentPid:500,ramMB:120.5,executablePath:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',commandLine:`chrome.exe --user-data-dir="${dedDirA}" --proxy-server=http://127.0.0.1:51111 https://studio.youtube.com/`},
    {pid:1002,parentPid:1001,ramMB:85.2,executablePath:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',commandLine:'chrome.exe --type=renderer --field-trial-handle=1'},
    {pid:1003,parentPid:1001,ramMB:44.3,executablePath:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',commandLine:'chrome.exe --type=gpu-process'},
    // Personal Chrome root + child
    {pid:2001,parentPid:500,ramMB:210.0,executablePath:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',commandLine:'chrome.exe --profile-directory="Profile 33"'},
    {pid:2002,parentPid:2001,ramMB:190.0,executablePath:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',commandLine:'chrome.exe --type=renderer'},
    // Playwright Chromium process must be ignored
    {pid:3001,parentPid:500,ramMB:99.0,executablePath:'C:\\Users\\PV\\AppData\\Local\\ms-playwright\\chromium\\chrome.exe',commandLine:'chrome.exe --headless'},
  ];

  const snap=summarizeChromeProcesses(mockProcs,{localAppData:tempLocalAppData});
  const bucketA=snap.dedicatedByDir.get(normalizeDirPath(dedDirA));
  assert.ok(bucketA);
  assert.equal(bucketA.pid,1001);
  assert.equal(bucketA.processCount,3);
  assert.equal(bucketA.ramMB,250.0);
  assert.equal(bucketA.proxyArg,'http://127.0.0.1:51111');
  assert.equal(bucketA.canClose,true);

  assert.equal(snap.personalChrome.open,true);
  assert.equal(snap.personalChrome.pid,2001);
  assert.equal(snap.personalChrome.processCount,2);
  assert.equal(snap.personalChrome.ramMB,400.0);
  assert.deepEqual(snap.personalChrome.activeDirectories,['Profile 30','Profile 33']);

  // Hard 403 refusal closing personal Chrome or reserved dirs
  await assert.rejects(()=>closeDedicatedChrome(fakePersonalChromeDir),e=>e.status===403);
  await assert.rejects(()=>closeDedicatedChrome(''),e=>e.status===403);
  await assert.rejects(()=>closeDedicatedChrome(path.join(tempLocalAppData,'AbyssStudio','ChannelChrome','settings')),e=>e.status===403);

  // Safe close on dedicated dir: graceful first, then fallback taskkill ONLY on dedicated root PID (NEVER 2001!)
  const gracefulCalls=[];
  const killedPids=[];
  let remainingProcs=[...mockProcs];
  const closeRes=await closeDedicatedChrome(dedDirA,{
    localAppData:tempLocalAppData,
    queryFn:async()=>remainingProcs,
    gracefulCloseFn:async pids=>{gracefulCalls.push([...pids]);},
    killTreeFn:async pid=>{
      killedPids.push(pid);
      remainingProcs=remainingProcs.filter(p=>p.pid!==1001 && p.parentPid!==1001);
      return true;
    },
    sleepFn:async()=>{},
    gracefulTimeoutMs:200,
  });
  assert.equal(closeRes.closed,true);
  assert.equal(closeRes.closedPid,1001);
  assert.equal(closeRes.freedRamMB,250.0);
  assert.deepEqual(gracefulCalls,[[1001]]);
  assert.deepEqual(killedPids,[1001]);
  assert.ok(!killedPids.includes(2001),'Personal Chrome PID must NEVER be killed');

  // Already closed dedicated dir returns alreadyClosed:true
  const already=await closeDedicatedChrome(dedDirB,{
    localAppData:tempLocalAppData,
    queryFn:async()=>remainingProcs,
    sleepFn:async()=>{},
  });
  assert.equal(already.closed,false);
  assert.equal(already.alreadyClosed,true);
});

test('Unified inventory CRUD, shared-proxy warning, WebRTC flag, 403 personal guards, no proxyKey leak, and resolveCodexProfile',async ()=>{
  // Synchronous chromeSettings invariant check
  const syncSnap=chromeSettings('abyss-fieldnotes');
  assert.equal(syncSnap.supportsInventory,true);
  assert.equal(syncSnap.supportsSocks5Auth,true);
  assert.ok(Array.isArray(syncSnap.channels) && syncSnap.channels.length>=2);
  assert.ok(syncSnap.inventory.some(p=>p.id==='pc-chrome-profile-33' && p.kind==='existing' && p.canClose===false && p.canDelete===false));

  // Hard refusals on existing PC Chrome profiles
  await assert.rejects(()=>closeChromeProfile({profileId:'pc-chrome-profile-33'}),e=>e.status===403 && /Google\\Chrome\\User Data/.test(e.message));
  await assert.rejects(()=>deleteDedicatedProfile({id:'pc-chrome-profile-33',revision:''}),e=>e.status===403);
  await assert.rejects(
    ()=>updateInventoryProfile({id:'pc-chrome-profile-33',revision:'',codexAutomation:'draft_only'}),
    e=>e.status===400,
  );

  // Create dedicated profile with smart-paste auth proxy bound to abyss-fieldnotes
  const secretU='dedUser-'+randomUUID().slice(0,6);
  const secretP='dedP@ss-'+randomUUID().slice(0,6);
  const created1=await createDedicatedProfile({
    name:'AF Studio US',
    id:'af-studio-us',
    channelId:'abyss-fieldnotes',
    proxy:`198.51.100.55:8080:${secretU}:${secretP}`,
    proxyColor:'violet',
    tags:['us','studio','us'],
    note:'Sticky residential US',
    codexAutomation:'off',
  });
  assert.equal(created1.ok,true);
  assert.equal(created1.profile.id,'af-studio-us');
  assert.equal(created1.profile.kind,'dedicated');
  assert.equal(created1.profile.channelId,'abyss-fieldnotes');
  assert.equal(created1.profile.proxy,'http://198.51.100.55:8080');
  assert.equal(created1.profile.hasProxyAuth,true);
  assert.equal(created1.profile.proxyColor,'violet');
  assert.deepEqual(created1.profile.tags,['us','studio']);
  assert.equal(created1.profile.codexAutomation,'off');
  assert.ok(!JSON.stringify(created1).includes('proxyKey'),'NEVER leak proxyKey');
  assert.ok(!JSON.stringify(created1).includes(secretU),'NEVER leak proxy username');
  assert.ok(!JSON.stringify(created1).includes(secretP),'NEVER leak proxy password');

  // Reserved / invalid / duplicate ID rejections
  await assert.rejects(()=>createDedicatedProfile({name:'Bad',id:'settings'}));
  await assert.rejects(()=>createDedicatedProfile({name:'Bad',id:'pc-chrome-99'}));
  await assert.rejects(()=>createDedicatedProfile({name:'Dup',id:'af-studio-us'}),e=>e.status===409);

  // Create second dedicated profile sharing the SAME proxy server -> triggers sharedProxyWarnings!
  const created2=await createDedicatedProfile({
    name:'WC Studio US',
    id:'wc-studio-us',
    channelId:'weather-casebook',
    proxy:'http://198.51.100.55:8080',
    reuseProxy:{profileId:'af-studio-us',revision:created1.profile.revision},
    proxyColor:'blue',
  });
  assert.equal(created2.profile.hasProxyAuth,true);
  assert.equal(created2.state.sharedProxyWarnings.length,1);
  assert.deepEqual(created2.state.sharedProxyWarnings[0].profileIds.sort(),['af-studio-us','wc-studio-us']);
  assert.equal(created2.profile.sharedProxyCount,2);
  assert.deepEqual(created2.profile.sharedWithChannels,['abyss-fieldnotes']);

  // WebRTC leak protection flag present ONLY when proxied
  const proxiedArgs=chromeArgs(
    {mode:'dedicated',proxy:'http://198.51.100.55:8080',hasProxyAuth:true},
    [],'C:\\temp\\af','https://studio.youtube.com/','http://127.0.0.1:51234',
  );
  assert.ok(proxiedArgs.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'));
  assert.ok(proxiedArgs.includes('--proxy-server=http://127.0.0.1:51234'));

  const directArgs=chromeArgs(
    {mode:'dedicated',proxy:'',hasProxyAuth:false},
    [],'C:\\temp\\af','https://studio.youtube.com/','',
  );
  assert.ok(!directArgs.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'));

  // Stale revision rejected with 409; valid update preserves proxy auth when editing note/codexAutomation
  await assert.rejects(
    ()=>updateInventoryProfile({id:'af-studio-us',revision:'stale-rev',note:'nope'}),
    e=>e.status===409,
  );
  // resolveCodexProfile refuses while codexAutomation is 'off'
  await assert.rejects(()=>resolveCodexProfile('abyss-fieldnotes'),e=>e.status===403);

  const updated1=await updateInventoryProfile({
    id:'af-studio-us',
    revision:created1.profile.revision,
    note:'Enabled draft_only',
    codexAutomation:'draft_only',
  });
  assert.equal(updated1.profile.hasProxyAuth,true,'Editing meta must preserve encrypted proxy auth');
  assert.equal(updated1.profile.codexAutomation,'draft_only');
  assert.ok(updated1.state.codexDelegation.eligibleProfileIds.includes('af-studio-us'));
  assert.ok(!JSON.stringify(updated1).includes('proxyKey'));

  // resolveCodexProfile refuses (409) if the dedicated Chrome window is currently open
  const runningSnap=summarizeChromeProcesses([
    {pid:7777,parentPid:1,ramMB:180,executablePath:'C:\\Chrome\\chrome.exe',commandLine:`chrome.exe --user-data-dir="${updated1.profile.dataDir}"`},
  ],{localAppData:tempLocalAppData});
  await assert.rejects(
    ()=>resolveCodexProfile('abyss-fieldnotes',{processSnapshot:runningSnap}),
    e=>e.status===409,
  );

  // resolveCodexProfile succeeds when closed, starting temporary loopback bridge for auth proxy
  const closedSnap=summarizeChromeProcesses([],{localAppData:tempLocalAppData});
  const delegated=await resolveCodexProfile('abyss-fieldnotes',{processSnapshot:closedSnap});
  try{
    assert.equal(delegated.profileId,'af-studio-us');
    assert.equal(delegated.codexAutomation,'draft_only');
    assert.match(delegated.proxyServer,/^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(!isPersonalChromeDir(delegated.userDataDir));
  }finally{
    await delegated.cleanup();
  }

  // checkProfileProxy saved profile mode + bulk mode (mock local IP server, no revision clobber, no cred leak)
  const mockIp=http.createServer((_req,res)=>{
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({ip:'198.51.100.99',country:'Japan',countryCode:'JP',city:'Tokyo',isp:'Mock JP'}));
  });
  mockIp.listen(0,'127.0.0.1');
  await once(mockIp,'listening');
  try{
    const directProf=await createDedicatedProfile({name:'Direct Profile',id:'direct-prof',proxy:''});
    const revBeforeCheck=directProf.profile.revision;
    const savedCheck=await checkProfileProxy({
      profileId:'direct-prof',
      endpoints:[`http://127.0.0.1:${mockIp.address().port}/json`],
    });
    assert.equal(savedCheck.ok,true);
    assert.equal(savedCheck.result.ip,'198.51.100.99');
    assert.equal(savedCheck.result.countryCode,'JP');
    const afterCheck=chromeSettings('abyss-fieldnotes').inventory.find(p=>p.id==='direct-prof');
    assert.equal(afterCheck.revision,revBeforeCheck,'Saving lastProxyCheck must not clobber revision');
    assert.equal(afterCheck.lastProxyCheck.ip,'198.51.100.99');

    const bulk=await checkProfileProxy({
      profileIds:['direct-prof'],
      endpoints:[`http://127.0.0.1:${mockIp.address().port}/json`],
    });
    assert.equal(bulk.checked,1);
    assert.equal(bulk.passed,1);
    assert.equal(bulk.failed,0);

    // Delete dedicated profile + dataDir cleanly
    const del=await deleteDedicatedProfile({id:'direct-prof',revision:afterCheck.revision,deleteDataDir:true});
    assert.equal(del.ok,true);
    assert.equal(del.deletedDataDir,true);
    assert.equal(fs.existsSync(directProf.profile.dataDir),false);
  }finally{
    mockIp.closeAllConnections();mockIp.close();
  }

  // liveChromeStatus separates personalChrome RAM from dedicatedTotalRamMB (never double counts)
  const live=await liveChromeStatus({processSnapshot:runningSnap});
  assert.equal(live.dedicatedOpenCount,1);
  assert.equal(live.dedicatedTotalRamMB,180);
  assert.equal(live.byId['af-studio-us'].open,true);
  assert.equal(live.byId['pc-chrome-profile-33'].canClose,false);
  assert.equal(live.byId['pc-chrome-profile-33'].sharedProcess,true);

  // Sync legacy saveChrome & savePcProxy still work synchronously
  const pcSaved=savePcProxy({channel:'abyss-fieldnotes',profile:'pc-chrome-profile-30',revision:'',proxy:'198.51.100.20:8080',proxyColor:'amber'});
  assert.equal(pcSaved.profiles.find(p=>p.key==='pc-chrome-profile-30').proxy,'http://198.51.100.20:8080');
  const chSaved=saveChrome({channel:'second-bell',...chromeSettings('second-bell').settings,mode:'dedicated',proxy:'socks5://198.51.100.21:1080'});
  assert.equal(chSaved.settings.proxy,'socks5://198.51.100.21:1080');

  // Cleanup custom profiles created in this test
  const latest=chromeSettings('abyss-fieldnotes');
  for(const pid of ['af-studio-us','wc-studio-us']){
    const row=latest.inventory.find(p=>p.id===pid);
    if(row)await deleteDedicatedProfile({id:pid,revision:row.revision,deleteDataDir:true});
  }
});

test('isAuthOrBotChallenge detects Google login, 2FA, passkey, and CAPTCHA while allowing normal Studio pages',()=>{
  assert.equal(isAuthOrBotChallenge('https://accounts.google.com/v3/signin/identifier'),true);
  assert.equal(isAuthOrBotChallenge('https://studio.youtube.com/channel/UC123','2-Step Verification required'),true);
  assert.equal(isAuthOrBotChallenge('https://studio.youtube.com/channel/UC123','Use your passkey to confirm it’s you'),true);
  assert.equal(isAuthOrBotChallenge('https://www.google.com/sorry/index'),true);
  assert.equal(isAuthOrBotChallenge('https://studio.youtube.com/channel/UC123','Xác minh 2 bước để tiếp tục'),true);
  assert.equal(isAuthOrBotChallenge('https://studio.youtube.com/channel/UC0HHGW2X_MPmuB8CQ_HzV_Q/videos/upload','Channel dashboard · Videos · Analytics'),false);
});

test('native-server exposes all /api/studio/channel-chrome/* routes on an isolated ephemeral port',async ()=>{
  const child=spawn(process.execPath,[path.join(studioRoot,'native-server.js')],{
    cwd:studioRoot,
    env:{
      ...process.env,
      LOCALAPPDATA:tempLocalAppData,
      NATIVE_STUDIO_PORT:'0',
      ABYSS_BIND_HOST:'127.0.0.1',
    },
    stdio:['ignore','pipe','pipe'],
    windowsHide:true,
  });

  let baseUrl='';
  try{
    baseUrl=await new Promise((resolve,reject)=>{
      let out='',err='';
      const timer=setTimeout(()=>reject(Error(`Timed out starting test native-server: ${err || out}`)),12000);
      child.stdout.on('data',chunk=>{
        out+=chunk.toString();
        const m=/http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
        if(m){clearTimeout(timer);resolve(m[0]);}
      });
      child.stderr.on('data',chunk=>{err+=chunk.toString();});
      child.once('exit',code=>{clearTimeout(timer);reject(Error(`Server exited (${code}): ${err || out}`));});
    });

    const api=async(route,body=null)=>{
      const res=await fetch(baseUrl+route,body!==null?{
        method:'POST',
        headers:{'Content-Type':'application/json','X-Abyss-Client':'1'},
        body:JSON.stringify(body),
      }:{});
      return {status:res.status,data:await res.json()};
    };

    const getRes=await api('/api/studio/channel-chrome?channel=abyss-fieldnotes');
    assert.equal(getRes.status,200);
    assert.equal(getRes.data.supportsInventory,true);
    assert.ok(getRes.data.liveStatus);
    assert.ok(!JSON.stringify(getRes.data).includes('proxyKey'));

    const liveRes=await api('/api/studio/channel-chrome/live');
    assert.equal(liveRes.status,200);
    assert.equal(typeof liveRes.data.dedicatedOpenCount,'number');
    assert.ok(liveRes.data.personalChrome);

    const createRes=await api('/api/studio/channel-chrome/profiles/create',{
      name:'HTTP API Test Profile',
      id:'http-api-prof',
      proxy:'198.51.100.88:8080:apiuser:apipass',
      tags:['api-test'],
    });
    assert.equal(createRes.status,201);
    assert.equal(createRes.data.profile.id,'http-api-prof');
    assert.equal(createRes.data.profile.hasProxyAuth,true);
    assert.ok(!JSON.stringify(createRes.data).includes('proxyKey'));
    assert.ok(!JSON.stringify(createRes.data).includes('apipass'));

    const updRes=await api('/api/studio/channel-chrome/profiles/update',{
      id:'http-api-prof',
      revision:createRes.data.profile.revision,
      note:'Updated via HTTP',
    });
    assert.equal(updRes.status,200);
    assert.equal(updRes.data.profile.note,'Updated via HTTP');

    const closePersonal=await api('/api/studio/channel-chrome/close',{profileId:'pc-chrome-profile-33'});
    assert.equal(closePersonal.status,403);

    const closeDed=await api('/api/studio/channel-chrome/close',{profileId:'http-api-prof'});
    assert.equal(closeDed.status,200);
    assert.equal(closeDed.data.alreadyClosed,true);

    const delPersonal=await api('/api/studio/channel-chrome/profiles/delete',{id:'pc-chrome-profile-33',revision:''});
    assert.equal(delPersonal.status,403);

    const badProxyCheck=await api('/api/studio/channel-chrome/proxy-check',{proxy:'ftp://bad:21'});
    assert.equal(badProxyCheck.status,400);

    const delDed=await api('/api/studio/channel-chrome/profiles/delete',{
      id:'http-api-prof',
      revision:updRes.data.profile.revision,
      deleteDataDir:true,
    });
    assert.equal(delDed.status,200);
    assert.equal(delDed.data.deletedDataDir,true);
  }finally{
    child.kill('SIGTERM');
    await Promise.race([once(child,'exit'),new Promise(r=>setTimeout(r,2000))]);
    if(child.exitCode===null)child.kill('SIGKILL');
  }
});

test('Regression: unused placeholder channel dir stays hidden, active legacy dedicated delete does not resurrect, unbound proxied PC profile fails closed, and auth proxyDrift detects stale bridge/unauth args',async ()=>{
  // 1a. Unused placeholder Local State folder when channel is bound to existing PC Chrome must NOT appear as phantom dedicated row
  const wcBefore=chromeSettings('weather-casebook');
  const pcBind=saveChrome({
    channel:'weather-casebook',
    revision:wcBefore.settings.revision,
    mode:'existing',
    profile:'pc-chrome-profile-33',
  });
  assert.equal(pcBind.settings.mode,'existing');
  assert.equal(pcBind.settings.profile,'pc-chrome-profile-33');

  const legacyDir=path.join(tempLocalAppData,'AbyssStudio','ChannelChrome','weather-casebook');
  fs.mkdirSync(legacyDir,{recursive:true});
  fs.writeFileSync(path.join(legacyDir,'Local State'),JSON.stringify({background_mode:{enabled:false}}));

  assert.equal(
    chromeSettings('weather-casebook').inventory.some(p=>p.id==='weather-casebook' && p.kind==='dedicated'),
    false,
    'Empty placeholder dir must NOT appear as phantom dedicated row when channel uses existing PC Chrome',
  );

  // 1b. Active mode==='dedicated' legacy channel dir DOES appear, and deleting it with deleteDataDir:false does NOT resurrect
  const dedBind=saveChrome({
    channel:'weather-casebook',
    revision:pcBind.settings.revision,
    mode:'dedicated',
    proxy:'',
  });
  const discovered=dedBind.inventory.find(p=>p.id==='weather-casebook' && p.kind==='dedicated');
  assert.ok(discovered,'Active mode===dedicated legacy channel dir should appear in inventory');
  assert.equal(discovered.isDefaultChannelDir,true);

  const deleted=await deleteDedicatedProfile({
    id:'weather-casebook',
    revision:discovered.revision,
    deleteDataDir:false,
  });
  assert.equal(deleted.ok,true);
  assert.equal(deleted.deletedDataDir,false);
  assert.equal(fs.existsSync(path.join(legacyDir,'Local State')),true,'Folder on disk must be preserved when deleteDataDir is false');
  assert.equal(
    deleted.state.inventory.some(p=>p.id==='weather-casebook'),
    false,
    'Deleted legacy channel dir must NOT resurrect in inventory',
  );
  const afterDelWc=chromeSettings('weather-casebook');
  assert.equal(afterDelWc.inventory.some(p=>p.id==='weather-casebook'),false);
  // Re-bind to PC profile and verify it stays intact
  saveChrome({channel:'weather-casebook',revision:afterDelWc.settings.revision,mode:'existing',profile:'pc-chrome-profile-33'});

  // 2. Unbound existing PC profile with unapplied/offline proxy must fail closed (409) instead of launching unproxied
  const pc30=chromeSettings('abyss-fieldnotes').inventory.find(p=>p.id==='pc-chrome-profile-30');
  assert.ok(pc30);
  if(!pc30.proxy){
    savePcProxy({channel:'abyss-fieldnotes',profile:'pc-chrome-profile-30',revision:pc30.revision,proxy:'198.51.100.20:8080'});
  }
  await assert.rejects(
    ()=>openChrome({profileId:'pc-chrome-profile-30',target:'studio'},4320),
    e=>e.status===409 && /Abyss Proxy/.test(e.message),
  );

  // 3. proxyDrift detects auth proxy configured while Chrome runs with old unauthenticated --proxy-server (no active bridge)
  const driftProf=await createDedicatedProfile({
    name:'Drift Guard',
    id:'drift-guard',
    proxy:'198.51.100.66:8080:driftu:driftp',
  });
  try{
    const runningUnauthSnap=summarizeChromeProcesses([
      {
        pid:8888,
        parentPid:1,
        ramMB:140,
        executablePath:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        commandLine:`chrome.exe --user-data-dir="${driftProf.profile.dataDir}" --proxy-server=http://198.51.100.66:8080`,
      },
    ],{localAppData:tempLocalAppData});
    const liveDrift=await liveChromeStatus({processSnapshot:runningUnauthSnap});
    assert.equal(liveDrift.byId['drift-guard'].open,true);
    assert.equal(liveDrift.byId['drift-guard'].proxyDrift,true,'Auth proxy with no active matching bridge must flag proxyDrift');

    // Switching to matching unauthenticated proxy clears proxyDrift
    const updatedUnauth=await updateInventoryProfile({
      id:'drift-guard',
      revision:driftProf.profile.revision,
      proxy:'http://198.51.100.66:8080',
      replaceProxyAuth:true,
    });
    const liveClean=await liveChromeStatus({processSnapshot:runningUnauthSnap});
    assert.equal(liveClean.byId['drift-guard'].proxyDrift,false);

    await deleteDedicatedProfile({id:'drift-guard',revision:updatedUnauth.profile.revision,deleteDataDir:true});
  }finally{
    const leftover=chromeSettings('abyss-fieldnotes').inventory.find(p=>p.id==='drift-guard');
    if(leftover)await deleteDedicatedProfile({id:'drift-guard',revision:leftover.revision,deleteDataDir:true});
  }
});

test('Hybrid Portable LOCALAPPDATA fallback discovers real Windows personal Chrome while keeping Dedicated profiles portable and personal Chrome protected',()=>{
  const hybridRoot=fs.mkdtempSync(path.join(os.tmpdir(),'abyss-hybrid-portable-'));
  try{
    const portableLocalAppData=path.join(hybridRoot,'runtime','LocalAppData');
    const fakeUserProfile=path.join(hybridRoot,'Users','2KPC.VN');
    const realWinChrome=path.join(fakeUserProfile,'AppData','Local','Google','Chrome','User Data');
    fs.mkdirSync(path.join(portableLocalAppData,'AbyssStudio','ChannelChrome','second-zero'),{recursive:true});
    fs.mkdirSync(path.join(realWinChrome,'Default'),{recursive:true});
    fs.mkdirSync(path.join(realWinChrome,'Profile 3'),{recursive:true});
    fs.mkdirSync(path.join(realWinChrome,'Profile 12'),{recursive:true});
    fs.writeFileSync(path.join(realWinChrome,'Local State'),JSON.stringify({
      profile:{
        last_used:'Profile 3',
        last_active_profiles:['Profile 3','Profile 12'],
        info_cache:{
          Default:{name:'PC Default'},
          'Profile 3':{name:'Muse 03'},
          'Profile 12':{name:'Muse 12'},
        },
      },
    },null,2));

    const opts={localAppData:portableLocalAppData,userProfile:fakeUserProfile};
    assert.equal(normalizeDirPath(personalChromeLocalAppData(opts)),normalizeDirPath(path.join(fakeUserProfile,'AppData','Local')));
    assert.equal(normalizeDirPath(personalChromeUserDataDir(opts)),normalizeDirPath(realWinChrome));
    assert.deepEqual(readPersonalActiveDirectories(opts),['Profile 3','Profile 12']);

    const discovered=availableProfiles(opts);
    assert.deepEqual(discovered.map(p=>p.directory).sort(),['Default','Profile 12','Profile 3']);
    assert.equal(isPersonalChromeDir(realWinChrome,opts),true);
    assert.equal(isValidDedicatedDir(path.join(portableLocalAppData,'AbyssStudio','ChannelChrome','second-zero'),opts),true);
    assert.equal(isValidDedicatedDir(realWinChrome,opts),false);
  }finally{
    fs.rmSync(hybridRoot,{recursive:true,force:true});
  }
});

test('proxy-checker sends HTTPS GET over the TLS-upgraded CONNECT tunnel (never bypasses via agent:false)',()=>{
  const src=fs.readFileSync(path.join(studioRoot,'lib','proxy-checker.js'),'utf8');
  assert.equal(/agent\s*:\s*false\s*,\s*createConnection/.test(src),false,'Must NOT combine agent:false with createConnection in httpGetOverSocket (causes Node to send plain HTTP to port 443 -> HTTP 400)');
  assert.match(src,/singleAgent\.createConnection\s*=\s*\(\)\s*=>\s*socket/);
});
