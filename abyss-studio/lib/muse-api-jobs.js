/* First-party production receipts; the remote API is never called twice for an
 * uncertain submit. GET reconciliation matches the persisted idempotency hash.
 * Sprint 1: inline base64 reference images are externalized into refs/<sha256>.bin
 * and job metadata is kept in an incremental in-memory cache so /api/studio/muse
 * runs in <5ms instead of blocking the event loop on 112MB of JSON. */
import {acceptsNewVideo} from './video-eligibility.js';
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import {data} from './config.js';
import {atomicWriteJSON} from './atomic-fs.js';
import {apiJSON,apiRequest,GatewayError} from './muse-api-client.js';
import {productionIndex} from './production-index.js';
import {studioBus} from './event-bus.js';

const UUID_JSON = /^[0-9a-f-]{36}\.json$/;
const DATA_URI_RE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/;

export function createJobService({directory=path.join(data,'studio-api-jobs'),request=apiJSON,readState=()=>productionIndex.snapshot()}={}){
 fs.mkdirSync(directory,{recursive:true});
 const refsDir=path.join(directory,'refs');
 const indexFile=path.join(directory,'index.json');
 const inflight=new Map();
 const jobCache=new Map(); // id -> {job, mtimeMs}
 let loadedDir=false,dirWatcher=null,migrating=null;
 let lastTasks=[],lastChecked=null,cacheAt=0,refreshing=null,lastMerged=null,mergedVersion=0,localVersion=0;

 const hash=v=>createHash('sha256').update(v).digest('hex');
 const filename=id=>{if(!/^[0-9a-f-]{36}$/.test(id))throw new GatewayError('Mã biên nhận không hợp lệ.',400);return path.join(directory,id+'.json');};

 function externalizeRef(job){
  const raw=job?.payload?.reference_image;
  if(typeof raw!=='string'||!raw)return false;
  const m=DATA_URI_RE.exec(raw);
  const sha=hash(raw);
  fs.mkdirSync(refsDir,{recursive:true});
  const refPath=path.join(refsDir,sha+'.bin');
  if(!fs.existsSync(refPath)){
   const buf=m?Buffer.from(m[2],'base64'):Buffer.from(raw,'utf8');
   const tmp=refPath+'.'+randomUUID()+'.tmp';
   fs.writeFileSync(tmp,buf);
   try{fs.renameSync(tmp,refPath);}catch{try{fs.rmSync(tmp,{force:true});}catch{}}
  }
  job.payload={...job.payload,reference_ref:{sha256:sha,mime:m?m[1]:'raw'}};
  delete job.payload.reference_image;
  return true;
 }

 function hydratePayload(job){
  const p={...(job.payload||{})};
  if(p.reference_ref&&!p.reference_image){
   const refPath=path.join(refsDir,p.reference_ref.sha256+'.bin');
   if(fs.existsSync(refPath)){
    const buf=fs.readFileSync(refPath);
    p.reference_image=p.reference_ref.mime==='raw'?buf.toString('utf8'):`data:${p.reference_ref.mime};base64,${buf.toString('base64')}`;
   }
  }
  delete p.reference_ref;
  return p;
 }

 function refShaOf(job){
  if(job?.payload?.reference_ref?.sha256)return job.payload.reference_ref.sha256;
  if(job?.payload?.reference_image)return hash(job.payload.reference_image);
  return null;
 }

 function writeLightIndex(){
  try{
   const ambiguous=[];
   for(const {job} of jobCache.values()){
    if(job.status==='unknown'||job.status==='sending'){
     ambiguous.push({id:job.id,episode:job.episode,status:job.status,updated_at:job.updated_at});
    }
   }
   atomicWriteJSON(indexFile,{updated_at:new Date().toISOString(),total:jobCache.size,ambiguous},{trailingNewline:false});
  }catch{}
 }

 function loadOne(id){
  const fp=filename(id);
  let stat;
  try{stat=fs.statSync(fp);}catch{jobCache.delete(id);throw new GatewayError('Chưa có bản nháp này.',404);}
  const cached=jobCache.get(id);
  if(cached&&cached.mtimeMs===stat.mtimeMs)return cached.job;
  let parsed;
  try{parsed=JSON.parse(fs.readFileSync(fp,'utf8'));}
  catch(error){if(error instanceof GatewayError)throw error;throw new GatewayError('Chưa có bản nháp này.',404);}
  // Keep lightweight object in memory; strip inline base64 right away without blocking if huge
  if(parsed?.payload?.reference_image){
   externalizeRef(parsed);
   try{atomicWriteJSON(fp,parsed,{trailingNewline:false});stat=fs.statSync(fp);}catch{}
  }
  jobCache.set(id,{job:parsed,mtimeMs:stat.mtimeMs});
  return parsed;
 }

 function ensureLoaded(){
  if(loadedDir)return;
  loadedDir=true;
  let entries=[];
  try{entries=fs.readdirSync(directory);}catch{entries=[];}
  for(const x of entries){
   if(!UUID_JSON.test(x))continue;
   const id=x.slice(0,-5);
   try{loadOne(id);}catch{}
  }
  writeLightIndex();
  try{
   dirWatcher=fs.watch(directory,{persistent:false},(_ev,fname)=>{
    if(!fname||!UUID_JSON.test(String(fname)))return;
    const id=String(fname).slice(0,-5);
    const fp=path.join(directory,String(fname));
    if(!fs.existsSync(fp)){jobCache.delete(id);}else{try{loadOne(id);}catch{}}
    localVersion++;lastMerged=null;
   });
   dirWatcher.on('error',()=>{});
  }catch{}
 }

 const read=id=>{ensureLoaded();return loadOne(id);};
 const save=job=>{
  externalizeRef(job);
  const fp=filename(job.id);
  atomicWriteJSON(fp,job,{trailingNewline:false});
  let mtimeMs=Date.now();
  try{mtimeMs=fs.statSync(fp).mtimeMs;}catch{}
  jobCache.set(job.id,{job,mtimeMs});
  localVersion++;lastMerged=null;
  writeLightIndex();
  try{studioBus.emit('muse.changed',{id:job.id,status:job.status,episode:job.episode});}catch{}
  return job;
 };
 const all=()=>{ensureLoaded();return [...jobCache.values()].map(v=>v.job);};
 const event=(job,status,detail)=>{job.status=status;job.updated_at=new Date().toISOString();job.events.push({at:job.updated_at,status,detail});return job;};
 const options=()=>{
  const state=readState();const episodes=Array.isArray(state.episodes)?state.episodes:Object.values(state.episodes||{});
  return [{id:'lab',title:'Mẫu kiểm hình · không gắn vào tập'},...episodes.filter(e=>!/^accepted/.test(e.build?.owner_acceptance||'')&&['C1_facts','C2_script','C3_storyboard'].every(k=>e.gates?.[k]?.status==='passed')).map(e=>({id:e.id,title:e.id+' · '+e.title}))];
 };
 function draft(input){
  const id=input.request_id||randomUUID();filename(id);
  const prompt=String(input.prompt||'').trim();if(prompt.length<10||prompt.length>12000)throw new GatewayError('Prompt cần từ 10 đến 12.000 ký tự.',400);
  const episode=input.episode||'lab';if(!options().some(e=>e.id===episode))throw new GatewayError('Tập chưa qua kiểm nguồn, kịch bản và storyboard; hoặc đã chốt bản hiện tại.',409);
  const aspect=input.aspect_ratio||'16:9';if(!['21:9','16:9','4:3','1:1','3:4','9:16'].includes(aspect))throw new GatewayError('Tỷ lệ khung không hợp lệ.',400);
  const rawDuration=Number(input.duration??10);const duration=Number.isFinite(rawDuration)&&rawDuration>=4&&rawDuration<=30?Math.round(rawDuration):10;
  const reference=input.reference_image||'';if(reference&&(!DATA_URI_RE.test(reference)||reference.length>8*1024*1024))throw new GatewayError('Ảnh cần là PNG, JPEG hoặc WebP dưới 6 MB.',400);
  const payload={prompt,model:'muse-video',duration,aspect_ratio:aspect,resolution:'720p',...(reference?{reference_image:reference}:{})};
  const title=String(input.title||'Mẫu kiểm hình').trim().slice(0,100),digest=hash(JSON.stringify({episode,title,payload}));
  if(fs.existsSync(filename(id))){const existing=read(id);if(existing.request_hash!==digest)throw new GatewayError('Biên nhận này đã thuộc một nội dung khác.',409);return presentLocal(existing);}
  const refSha=reference?hash(reference):null;
  const uncertain=all().find(j=>['sending','unknown','queued','processing'].includes(j.status)&&j.episode===episode&&j.payload.prompt===prompt&&j.payload.aspect_ratio===aspect&&refShaOf(j)===refSha);
  if(uncertain)throw new GatewayError('Cảnh này đã có biên nhận đang xử lý hoặc cần đối chiếu. Mở cảnh đó để đồng bộ, không gửi lại.',409);
  const at=new Date().toISOString();const job={id,title,episode,payload,request_hash:digest,idempotency_key:'abyss-'+id,created_at:at,updated_at:at,status:'draft',events:[]};
  save(event(job,'draft','Đã lưu nội dung và ảnh tham chiếu.'));return presentLocal(job);
 }
 const remoteStatus=s=>({running:'processing',succeeded:'completed'}[s]||s);
 function failureMessage(raw){
  if(!raw)return null;
  if(/gateway dial:.*bad handshake.*\b502\b/i.test(raw))return 'Muse trả HTTP 502 khi mở kết nối tạo media. Đã giữ biên nhận của cảnh.';
  if(/did not assign a VM|status=unavailable/i.test(raw))return 'Muse chặn vùng IP (ví dụ IP Châu Âu EU). Hãy đổi sang proxy HTTP Mỹ (US) trong mục Proxy Muse.';
  if(/session|expired|会话|失效|401|Authentication required/i.test(raw))return 'Phiên Muse hết hạn. Cần thay cookie cho đúng tài khoản.';
  if(/国家\/地区不提供视频生成|所在国家\/地区不提供|地区限制|所在地区不可用|country or region|not available in your/i.test(raw))return 'Muse báo chặn khu vực tạo video (IP Việt Nam hoặc vùng chưa hỗ trợ). Hãy gắn proxy HTTP Mỹ (US) vào mục Proxy Muse.';
  if(/过去\s*24\s*小时|24[- ]hour limit|quota|limit|额度|上限|限额/i.test(raw))return 'Tài khoản Muse đã chạm hạn mức 24h hoặc hạn mức tuần. Hãy đổi sang tài khoản khác hoặc chờ reset.';
  if(/模型未生成媒体|仅返回文本/i.test(raw))return 'Muse chỉ trả lời chữ (chưa có tệp MP4 sau thời gian chờ). Mở lịch sử chat trên muse.ai để kiểm tra phản hồi gốc.';
  return 'Muse chưa hoàn tất tác vụ. Giữ biên nhận để đối chiếu.';
 }
 function safeTask(t,local){
  const status=remoteStatus(t.status),url=typeof t.url==='string'?t.url:typeof t.result?.url==='string'?t.result.url:'';
  const name=url.split('/').at(-1);const media=status==='completed'&&/^[\w.-]+\.mp4$/.test(name||'')?'/api/studio/muse/media/'+encodeURIComponent(t.id):null;
  const error=failureMessage(t.error);
  return {id:t.id,receipt_id:local?.id||null,title:local?.title||'Video kiểm API',episode:local?.episode||'lab',prompt:t.prompt||local?.payload?.prompt||'',status,progress:status==='completed'?100:null,created_at:t.created_at?new Date(t.created_at*1000).toISOString():local?.created_at,started_at:t.started_at?new Date(t.started_at*1000).toISOString():null,completed_at:t.completed_at?new Date(t.completed_at*1000).toISOString():null,elapsed_seconds:t.elapsed||null,account_id:t.account||null,aspect_ratio:t.aspect_ratio||'16:9',resolution:t.resolution||'720p',duration:t.duration||10,error,media,events:local?.events||[],has_reference:Boolean(local?.payload?.reference_image||local?.payload?.reference_ref),can_cancel:status==='queued',can_reconcile:status==='unknown'||status==='sending',legacy:!local};
 }
 function presentLocal(job){return {id:job.task_id||job.id,receipt_id:job.id,title:job.title,episode:job.episode,prompt:job.payload.prompt,status:job.status,created_at:job.created_at,updated_at:job.updated_at,events:job.events,has_reference:Boolean(job.payload.reference_image||job.payload.reference_ref),aspect_ratio:job.payload.aspect_ratio,resolution:job.payload.resolution,duration:10,can_reconcile:['sending','unknown'].includes(job.status),error:job.error||null,media:null};}
 function merge(tasks){
  const locals=all();
  const byTaskId=new Map();
  const byReqKey=new Map();
  for(const j of locals){
   if(j.task_id)byTaskId.set(j.task_id,j);
   byReqKey.set(hash('video:'+j.idempotency_key),j);
  }
  const claimed=new Set();
  const output=tasks.filter(t=>t.kind==='video').map(t=>{
   const job=byTaskId.get(t.id)||byReqKey.get(t.image_request_key);
   if(job){
    claimed.add(job.id);
    const status=remoteStatus(t.status),error=failureMessage(t.error);
    if(job.task_id!==t.id||job.status!==status||(job.error||null)!==error){
     job.task_id=t.id;
     if(error)job.error=error;else delete job.error;
     save(event(job,status,error||'Đồng bộ trạng thái từ Muse API.'));
    }
   }
   return safeTask(t,job);
  });
  output.push(...locals.filter(j=>!claimed.has(j.id)).map(presentLocal));
  output.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)));
  lastMerged=output;mergedVersion=localVersion;
  return output;
 }
 async function snapshot(force=false){
  if(!force&&Date.now()-cacheAt<1800&&lastMerged&&mergedVersion===localVersion){
   return {online:true,checked_at:lastChecked,tasks:lastMerged,options:options()};
  }
  if(refreshing)return refreshing;
  refreshing=(async()=>{try{const result=await request('/admin/tasks?limit=10000',{admin:true});lastTasks=result.tasks||[];lastChecked=new Date().toISOString();cacheAt=Date.now();return {online:true,checked_at:lastChecked,tasks:merge(lastTasks),options:options()};}catch(error){cacheAt=0;return {online:false,checked_at:lastChecked,error:error.message,tasks:merge(lastTasks),options:options()};}})();
  try{return await refreshing;}finally{refreshing=null;}
 }
 async function submit(id){
  if(inflight.has(id))return inflight.get(id);
  const promise=(async()=>{
   const job=read(id);if(job.status!=='draft')return presentLocal(job);
   if(!options().some(e=>e.id===job.episode))throw new GatewayError('Tập đã đổi trạng thái; kiểm lại kế hoạch trước khi gửi.',409);
   const overview=await request('/admin/status',{admin:true});
   if(!(overview.accounts||[]).some(a=>acceptsNewVideo(a)))throw new GatewayError('Chưa có tài khoản nhận job video. Kiểm tra phiên, hạn mức và chế độ luân phiên.',409);
   save(event(job,'sending','Đã ghi biên nhận trước khi gửi tới Muse.'));
   try{
    const wirePayload=hydratePayload(job);
    const result=await request('/v1/videos',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':job.idempotency_key},body:JSON.stringify(wirePayload),timeout:30000});
    if(!/^task_[a-f0-9]+$/.test(result.id||result.task_id||''))throw Error('Chưa nhận được mã tác vụ.');
    job.task_id=result.id||result.task_id;save(event(job,remoteStatus(result.status)||'queued','Muse API đã nhận tác vụ.'));
   }catch{job.error='Chưa xác nhận được lần gửi. Bấm Đồng bộ biên nhận để tìm lại; không tạo lại yêu cầu này.';save(event(job,'unknown',job.error));}
   cacheAt=0;lastMerged=null;return presentLocal(job);
  })();inflight.set(id,promise);try{return await promise;}finally{inflight.delete(id);}
 }
 async function reconcile(id){const job=read(id);const result=await snapshot(true);const found=result.tasks.find(t=>t.receipt_id===job.id);return found||presentLocal(job);}
 async function cancel(id){
  if(!/^task_[a-f0-9]+$/.test(id))throw new GatewayError('Mã tác vụ không hợp lệ.',400);
  const task=await request('/v1/videos/'+id);if(task.status!=='queued')throw new GatewayError('Chỉ có thể bỏ cảnh còn đang chờ; cảnh đang tạo phải giữ để đối chiếu.',409);
  await request('/admin/tasks/'+id+'/cancel',{admin:true,method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});cacheAt=0;lastMerged=null;
  try{studioBus.emit('muse.changed',{id,status:'canceled'});}catch{}
  return {ok:true,message:'Đã yêu cầu hủy. Nếu Muse vừa bắt đầu tạo, yêu cầu này không bảo đảm dừng phía Muse.'};
 }
 function receipt(id){const job=read(id);const {payload,idempotency_key,...safe}=job;return {...safe,prompt:payload.prompt,aspect_ratio:payload.aspect_ratio,resolution:payload.resolution,reference_sha256:refShaOf(job)};}
 function migrateInlineReferences(){
  if(migrating)return migrating;
  migrating=(async()=>{
   let migrated=0,total=0,bytesSaved=0;
   const files=fs.readdirSync(directory).filter(x=>UUID_JSON.test(x));
   for(const f of files){
    total++;
    const fp=path.join(directory,f);
    try{
     const before=fs.statSync(fp).size;
     if(before<4096)continue;
     const doc=JSON.parse(fs.readFileSync(fp,'utf8'));
     if(externalizeRef(doc)){
      atomicWriteJSON(fp,doc,{trailingNewline:false});
      const after=fs.statSync(fp).size;
      migrated++;bytesSaved+=Math.max(0,before-after);
      jobCache.set(doc.id,{job:doc,mtimeMs:fs.statSync(fp).mtimeMs});
     }
    }catch{}
   }
   loadedDir=true;
   writeLightIndex();
   return {total,migrated,bytesSaved};
  })();
  return migrating.finally(()=>{migrating=null;});
 }
 function close(){if(dirWatcher){try{dirWatcher.close();}catch{}dirWatcher=null;}}
 return {draft,submit,snapshot,reconcile,cancel,receipt,migrateInlineReferences,close};
}
export const museJobs=createJobService();
export async function proxyMedia(req,res,id){
 if(!/^task_[a-f0-9]+$/.test(id))throw new GatewayError('Mã video không hợp lệ.',400);
 const task=await apiJSON('/v1/videos/'+id);const candidate=task.url||task.result?.url||'',name=String(candidate).split('/').at(-1);
 if(task.status!=='completed'||!/^\w[\w.-]*\.mp4$/.test(name||''))throw new GatewayError('Video chưa sẵn sàng.',404);
 const upstream=await apiRequest('/v1/media/'+encodeURIComponent(name),{method:req.method,headers:req.headers.range?{Range:req.headers.range}:{},timeout:90000});
 const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};for(const key of ['content-type','content-length','content-range','accept-ranges'])if(upstream.headers.has(key))headers[key]=upstream.headers.get(key);
 if(new URL(req.url,'http://localhost').searchParams.has('download'))headers['Content-Disposition']='attachment; filename="Abyss-'+id+'.mp4"';
 res.writeHead(upstream.status,headers);if(req.method==='HEAD')return res.end();
 const stream=Readable.fromWeb(upstream.body);res.on('close',()=>stream.destroy());stream.on('error',()=>res.destroy());stream.pipe(res);
}
