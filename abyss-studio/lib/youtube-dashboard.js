import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {data,root} from './config.js';
import {readProductionJSON} from './production-index.js';

const archive = path.join(data,'fieldnotes-daily');
const vault = path.join(process.env.LOCALAPPDATA || os.homedir(),'AbyssStudio','YouTube');
const defaultChannel = 'UC0HHGW2X_MPmuB8CQ_HzV_Q';
const idPattern = /^UC[A-Za-z0-9_-]{22}$/;
const consentWindowMs = 15 * 60_000;
let busy = '', message = '';
const consents = new Map(), connections = new Map(), notices = new Map();
const syncQueue = new Set();
function reject(message,status=400) {throw Object.assign(new Error(message),{status});}

function resolvePythonBin() {
  const candidates = [
    process.env.ABYSS_PYTHON,
    path.resolve(root, '../runtime/python/python.exe'),
    path.resolve(root, 'runtime/python/python.exe'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'python';
}

function python(script,args=[],input=null,{signal,onLine,onInput,timeoutMs=30_000,timeoutMessage='Tác vụ mất quá nhiều thời gian. Bạn có thể thử lại.'}={}) {
  return new Promise((resolve,reject)=>{
    const worker=spawn(resolvePythonBin(),['-X','utf8',path.join(root,'scripts',script),...args],{windowsHide:true,stdio:['pipe','pipe','ignore']});
    let output='', failure='';
    function stop(reason) {
      failure=reason;
      worker.kill();
    }
    const cancel=()=>stop('Đã hủy lượt cấp quyền. Bạn có thể bấm Cấp quyền Google để mở lại.');
    const onExit=()=>worker.kill();
    process.once('exit',onExit);
    signal?.addEventListener('abort',cancel,{once:true});
    const timer=setTimeout(()=>stop(timeoutMessage),timeoutMs);
    timer.unref();
    worker.stdout.setEncoding('utf8');
    if(onLine){
      createInterface({input:worker.stdout,crlfDelay:Infinity}).on('line',line=>{
        try {if(onLine(JSON.parse(line)))return;} catch {}
        output=line;
      });
    }else worker.stdout.on('data',chunk=>{output=(output+chunk).slice(-8192);});
    worker.once('error',()=>{failure='Không khởi chạy được Python trên PC.';});
    worker.once('close',code=>{
      clearTimeout(timer);
      signal?.removeEventListener('abort',cancel);
      process.removeListener('exit',onExit);
      if(failure)return reject(Error(failure));
      if(code===0){
        try {return resolve(JSON.parse(output));}catch{return resolve(null);}
      }
      let error;
      try {error=JSON.parse(output).error;}catch{}
      reject(Error(error || 'Tác vụ YouTube chưa hoàn thành. Kiểm tra cấu hình cục bộ.'));
    });
    worker.stdin.on('error',()=>{});
    if(onInput){
      worker.stdin.write(JSON.stringify(input)+'\n');
      onInput(value=>worker.stdin.write(JSON.stringify(value)+'\n'));
    }else worker.stdin.end(input===null?'':JSON.stringify(input));
  });
}
function profiles() {
  const channels = new Map([[defaultChannel,{id:defaultChannel,title:'Abyss Fieldnotes',handle:'',thumbnail:'',syncedAt:null,authorized:fs.existsSync(path.join(vault,'refresh.bin'))}]]);
  const dir = path.join(vault,'channels');
  for(const file of fs.existsSync(dir)?fs.readdirSync(dir):[]){
    if(!file.endsWith('.json') || !idPattern.test(file.slice(0,-5)))continue;
    const profile=readProductionJSON(path.join(dir,file));
    if(profile?.id===file.slice(0,-5))channels.set(profile.id,{
      id:profile.id,
      title:profile.title,
      handle:profile.handle || '',
      thumbnail:profile.thumbnail || '',
      uploadEnabled:profile.uploadEnabled === true,
      syncedAt:profile.syncedAt || null,
      authorized:true,
    });
  }
  return [...channels.values()];
}
export async function syncYoutubeProfiles(channels=null) {
  const target=Array.isArray(channels)?channels.filter(c=>idPattern.test(String(c||''))):null;
  const result=await python('youtube_account.py',['sync-profiles'],{channels:target},{timeoutMs:45_000,timeoutMessage:'Đồng bộ tên kênh từ YouTube mất quá nhiều thời gian.'});
  return result || {ok:true,updated:[],errors:[]};
}
function channelArchive(channel) {
  if(!idPattern.test(channel))reject('Mã kênh không hợp lệ.');
  return channel===defaultChannel?archive:path.join(archive,'channels',channel);
}
export function dailyReport(day='latest',channel=defaultChannel) {
  if(day!=='latest' && !/^\d{4}-\d{2}-\d{2}$/.test(day))reject('Ngày báo cáo không hợp lệ.');
  return readProductionJSON(path.join(channelArchive(channel),day+'.json'));
}
export function youtubeStatus(channel=defaultChannel) {
  const channels=profiles();
  if(!idPattern.test(channel))reject('Mã kênh không hợp lệ.');
  const selected=channels.find(c=>c.id===channel) || {id:channel,title:channel,authorized:false};
  if(!channels.includes(selected))channels.push(selected);
  const attempt=consents.get(channel);
  const latest=dailyReport('latest',selected.id), dir=channelArchive(selected.id);
  const dates=fs.existsSync(dir)?fs.readdirSync(dir).filter(s=>/^\d{4}-\d{2}-\d{2}\.json$/.test(s)).sort().reverse().map(s=>s.slice(0,10)):[];
  const last=connections.get(channel);
  return {linkConsent:true,manualReturn:true,configured:fs.existsSync(path.join(vault,'client.bin')),authorized:selected.authorized,uploadAuthorized:selected.uploadEnabled===true,channel:selected.id,channels,
    vidiqEnabled:fs.existsSync(path.join(vault,'vidiq',selected.id+'.bin')),
    busy:attempt?'authorize':busy,message:notices.get(channel) || message,lastConnection:last?{id:last.id,channels:last.channels}:null,
    authorization:attempt?{id:attempt.id,url:attempt.url,expiresAt:attempt.expiresAt,expected:attempt.expected}:null,
    dates,latestAt:latest?.at,schedule:readProductionJSON(path.join(data,'fieldnotes-schedule.json'))};
}
function startSync(channels) {
  for(const channel of channels)syncQueue.add(channel);
  if(busy || !syncQueue.size)return;
  channels=[...syncQueue];syncQueue.clear();
  busy='sync';message='';
  python('fieldnotes-daily.py',channels,null,{timeoutMs:20*60_000})
    .then(()=>{const names=profiles().filter(c=>channels.includes(c.id)).map(c=>c.title).join(', ');
      message='Đã cập nhật báo cáo cục bộ'+(names?' cho '+names:'')+'.';},err=>{message=err.message;})
    .finally(()=>{busy='';startSync([]);});
}
async function startAuthorization(channel,email='',expected=null,{includeUpload=false}={}) {
  if(!fs.existsSync(path.join(vault,'client.bin')))reject('Nhập file Desktop app trước.');
  if(typeof email!=='string' || (email && (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)||email.length>254)))reject('Địa chỉ email không hợp lệ.');
  const current=consents.get(channel);
  if(current){
    if(current.expected!==expected || current.email!==email || Boolean(current.includeUpload)!==Boolean(includeUpload))reject('Có lượt cấp quyền khác cho kênh này. Hãy hoàn tất hoặc hủy lượt đó trong cài đặt.',409);
    await current.ready;return;
  }
  const attempt={id:randomUUID(),email,expected,includeUpload:Boolean(includeUpload),url:null,controller:new AbortController(),expiresAt:Date.now()+consentWindowMs};
  let ready,failed;
  attempt.ready=new Promise((resolve,reject)=>{ready=resolve;failed=reject;});
  notices.delete(channel);consents.set(channel,attempt);
  attempt.finished=python('youtube_account.py',['authorize','--manual'],{email,expected,include_upload:Boolean(includeUpload),wait_seconds:consentWindowMs/1000},{
    onInput:send=>{attempt.send=send;},
    onLine(event){
      if(typeof event.consent_url!=='string')return false;
      const u=new URL(event.consent_url);
      if(u.origin==='https://accounts.google.com' && u.pathname==='/o/oauth2/v2/auth'){attempt.url=u.href;ready();}
      return true;
    },
    signal:attempt.controller.signal,timeoutMs:consentWindowMs+60_000,
    timeoutMessage:'Đã hết thời gian cấp quyền. File OAuth đã lưu. Bấm Cấp quyền Google để thử lại.'
  }).then(result=>{
    const confirmed=result?.channels;
    if(!Array.isArray(confirmed) || !confirmed.length || (expected && !confirmed.includes(expected))){
      notices.set(channel,'Chưa xác nhận được quyền của đúng kênh YouTube.');return;
    }
    const params=new URL(attempt.url).searchParams;
    connections.set(channel,{id:attempt.id,channels:confirmed,signature:returnSignature(params.get('redirect_uri'),params.get('state'))});
    startSync(confirmed);
    python('channel_observer.py',confirmed,null,{timeoutMs:180000}).catch(()=>{});
  },err=>{
    notices.set(channel,err.message);failed(err);
  }).finally(()=>{consents.delete(channel);failed(Error('Lượt cấp quyền đã kết thúc.'));});
  await attempt.ready;
}
function returnSignature(redirect,state){
  return createHash('sha256').update(redirect+'\n'+state).digest('hex');
}
async function completeAuthorization(channel,value){
  let url;
  if(typeof value==='string' && value.length<=8192){try{url=new URL(value.trim());}catch{}}
  if(!url || url.protocol!=='http:' || url.hostname!=='127.0.0.1' || !url.port || url.pathname!=='/' ||
     url.username || url.password || url.hash)reject('Dán toàn bộ địa chỉ http://127.0.0.1 mà Google trả về sau khi bạn xác nhận.');
  const q=url.searchParams,state=q.get('state'),code=q.get('code'),denied=q.get('error');
  if(!state || q.getAll('state').length!==1 || Boolean(code)===Boolean(denied) ||
     q.getAll('code').length>1 || q.getAll('error').length>1 ||
     (q.has('iss') && (q.getAll('iss').length!==1 || q.get('iss')!=='https://accounts.google.com')))
    reject('Liên kết thiếu thông tin xác nhận Google. Hãy chép toàn bộ thanh địa chỉ.');
  const redirect=url.origin+'/',signature=returnSignature(redirect,state);
  if(connections.get(channel)?.signature===signature)return youtubeStatus(channel);
  const attempt=consents.get(channel);
  if(!attempt || attempt.expiresAt<=Date.now() || attempt.controller.signal.aborted)
    reject('Lượt cấp quyền đã kết thúc. Bấm Chép liên kết Google để bắt đầu lượt mới.',410);
  await attempt.ready;
  const issued=new URL(attempt.url).searchParams;
  if(issued.get('redirect_uri')!==redirect || issued.get('state')!==state)
    reject('Liên kết thuộc một lượt cấp quyền khác. Mở liên kết Google đang chờ của kênh này rồi dán địa chỉ mới trả về.',409);
  if(!attempt.submitted){
    attempt.submitted=true;
    attempt.send({state,code,denied:Boolean(denied)});
  }
  await attempt.finished;
  if(connections.get(channel)?.id!==attempt.id)reject(notices.get(channel) || 'Google chưa xác nhận kết nối.',409);
  return youtubeStatus(channel);
}
export async function youtubeAction(action,input) {
  const channel=input.channel ?? defaultChannel;
  if(!idPattern.test(channel))reject('Mã kênh không hợp lệ.');
  if(action==='complete-authorization')return completeAuthorization(channel,input.callback);
  if(action==='authorize' || action==='authorize-upload'){
    if(busy && busy!=='sync')reject('Đang cập nhật cấu hình YouTube.',409);
    if(input.expected!=null && input.expected!==channel)reject('Mã kênh cấp quyền không khớp.');
    await startAuthorization(channel,input.email,input.expected ?? null,{includeUpload:action==='authorize-upload' || input.includeUpload===true});return youtubeStatus(channel);
  }
  if(action==='cancel-authorization' || action==='retry-authorization') {
    const attempt=consents.get(channel);
    if(!attempt || attempt.id!==input.attemptId || attempt.controller.signal.aborted)
      reject('Lượt cấp quyền đã thay đổi. Kiểm tra trạng thái hiện tại.',409);
    attempt.controller.abort();
    await attempt.finished;
    if(action==='retry-authorization')await startAuthorization(channel,attempt.email,attempt.expected,{includeUpload:attempt.includeUpload});
    return youtubeStatus(channel);
  }
  if(action==='sync-profiles')return syncYoutubeProfiles(input.channels ?? (input.channel ? [input.channel] : null));
  if(!profiles().some(c=>c.id===channel))reject('Kênh này chưa có trong danh sách kết nối.');
  if(busy || consents.has(channel) || (action==='configure' && consents.size))reject('Đang cập nhật dữ liệu YouTube.',409);
  notices.delete(channel);
  if(action==='sync'){startSync([channel]);return youtubeStatus(channel);}
  busy=action;message='';
  const account=(cmd,doc)=>python('youtube_account.py',[cmd],doc);
  try {
    if(action==='configure') {
      await account(action,input.client);
      message='Đã lưu cấu hình dùng chung. Bạn có thể thêm kênh bằng tài khoản Google.';
    } else if(action==='disconnect') {
      await python('vidiq_mcp.py',['remove'],{channel});
      await account(action,{channel});
      message='Đã ngắt kết nối kênh này trên PC.';
    } else if(action==='vidiq-enable' || action==='vidiq-remove') {
      await python('vidiq_mcp.py',[action==='vidiq-enable'?'configure':'remove'],{channel,key:input.key},{timeoutMs:45_000});
      message=action==='vidiq-enable'?'Đã bật thống kê vidIQ cho kênh.':'Đã tắt thống kê vidIQ cho kênh.';
    } else reject('Thao tác không hợp lệ.');
  } finally {busy='';startSync([]);}
  return youtubeStatus(channel);
}
