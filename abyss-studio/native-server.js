/* Native production board runs independently of the sealed legacy pilot store. */
import http from 'node:http';
import {channelMonitor,monitorWorkspaces,refreshChannel,linkMonitorChannel,saveChannelWorkplan} from './lib/channel-monitor.js';
import {chromeSettingsWithLive,liveChromeStatus,saveChrome,openChrome,closeChromeProfile,savePcProxy,preparePcExtension,pcNetwork,studioLaunchStatus,createDedicatedProfile,updateInventoryProfile,deleteDedicatedProfile,checkProfileProxy,channelBridgeStats,closeAllChannelBridges} from './lib/channel-chrome.js';
import {authorizeProfile,reportProfile,closeAllProfileRelays,profileRelayStats,syncInstalledProxyWorkers} from './lib/profile-proxy.js';
import {activeChannelProfiles,inspectAbyssBrowsers,reapAbyssBrowsers,startBrowserReaper} from './lib/browser-reaper.js';
import {dailyReport, youtubeAction, youtubeStatus} from './lib/youtube-dashboard.js';
import {renderFile} from './lib/render-file.js';
import {pathToFileURL} from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {root,dataRoot,data,production,outputs,role} from './lib/config.js';
import {atomicWriteJSON} from './lib/atomic-fs.js';
import {authorizeFleetRequest,isAllowedHost,isLoopbackHost,verifyBearerToken,verifyRawToken,verifySessionCookie,buildSessionSetCookieHeader,buildPairingUrl,getOrCreateFleetToken} from './lib/fleet-auth.js';
import {studioBus} from './lib/event-bus.js';
import {createFleetHub} from './lib/fleet-hub.js';
import {casStore} from './lib/cas-store.js';
import {createTelegramHITL} from './lib/telegram-hitl.js';
import {listChannelWorkflows} from './lib/workflow-spec.js';
import {checklistStore} from './lib/episode-checklist.js';
import {sessionTrees} from './lib/session-tree.js';
import {createSymphonyDaemon} from './lib/symphony-daemon.js';
import {sceneDagEngine} from './lib/scene-dag.js';
import {runQaFunnel} from './lib/qa-funnel.js';
import {telemetry} from './lib/telemetry-tracer.js';
import {compileChannelGrowth,recordPackagingBandit,listGrowthPlans} from './lib/growth-compiler.js';
import {consolidateChannelMemory,recallChannelHistory,runRepoGcScan} from './lib/autodream.js';
import {autoresearchStatus} from './lib/autoresearch.js';
import {planLocalization,runRobloxHeadlessCI} from './lib/content-multiplier.js';
import {createNicheRadar} from './lib/niche-radar.js';
import {createChannelAutopilot} from './lib/channel-autopilot.js';
import {createScheduleRunner} from './lib/schedule-runner.js';
import {listReviewAssets,getWaveformPeaks,getContactSheet,resolveSheetImage,getReviewContext,readSubtitleAsVtt,discoverChannelSceneDag} from './lib/review-media.js';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {publishedMedia} from './lib/published-media.js';
import {nativeSnapshot,linkProfile,selectProfile,openNativeProfile,prepareExtension} from './lib/native-profiles.js';
import {prepareNativeAttempt,runNativeBatch,reconcileNativeJob,startNativeWorker,openRecordedThread} from './lib/native-jobs.js';
import {studioSnapshot,events,backendReport,jobDetail,uploadPackage,exportJobsCSV,researchMarkdown} from './lib/studio-api.js';
import {gatewayStatus} from './lib/muse-gateway.js';
import {museJobs,proxyMedia} from './lib/muse-api-jobs.js';
import {apiJSON} from './lib/muse-api-client.js';
import {addMuseAccount,manageMuseAccount,setVideoRouting,bulkImportMuseAccounts,bulkSetVideoRouting,autoPauseHighQuotaAccounts,bulkCheckMuseAccounts,bulkRefreshMuseQuotas} from './lib/muse-accounts.js';
import {syncPostingShelf,syncAllPostingShelves,getPostingStatus,startPrivateDraftUpload} from './lib/posting-shelf.js';
import {handlePublishRoute} from './lib/publishing/publish-routes.js';
import {getMuseProxyStatus,saveMuseProxy,testMuseProxy} from './lib/muse-proxy.js';
import {channelBoard} from './lib/channel-board.js';
import {channelManager} from './lib/channel-manager.js';
import {fieldnotes, recordMetrics, updateFeed} from './lib/fieldnotes.js';
import {productionIndex} from './lib/production-index.js';
import {runtimeSnapshot} from './lib/runtime-monitor.js';

const mime={'.svg':'image/svg+xml','.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.json':'application/json; charset=utf-8','.map':'application/json; charset=utf-8','.wav':'audio/wav','.mp4':'video/mp4','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.srt':'text/plain; charset=utf-8','.vtt':'text/vtt; charset=utf-8'};
const json=(res,value,code=200)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
function file(req,res,target){
 if(!fs.existsSync(target))return json(res,{error:'Tệp chưa có.'},404);
 const ext=path.extname(target).toLowerCase();
 const stat=fs.statSync(target),headers={'Content-Type':mime[ext]||'application/octet-stream','Cache-Control':ext==='.woff2'?'public, max-age=31536000, immutable':'no-cache','Accept-Ranges':'bytes'};
 if(!stat.isFile())return json(res,{error:'Tệp không hợp lệ.'},404);
 if(req.method==='HEAD'){res.writeHead(200,{...headers,'Content-Length':stat.size});return res.end();}
 const stream=options=>{const source=fs.createReadStream(target,options);res.once('close',()=>source.destroy());source.once('error',()=>res.destroy());source.pipe(res);};
 const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||'');
 if(range){const start=Number(range[1]),end=Math.min(range[2]?Number(range[2]):stat.size-1,stat.size-1);if(start>end||start>=stat.size){res.writeHead(416,{'Content-Range':'bytes */'+stat.size});return res.end();}res.writeHead(206,{...headers,'Content-Range':`bytes ${start}-${end}/${stat.size}`,'Content-Length':end-start+1});stream({start,end});}
 else{res.writeHead(200,{...headers,'Content-Length':stat.size});stream();}
}
function boardView(board){
 const ep=productionIndex.snapshot().episode;
 const review=ep?.review,build=ep?.build;
 const playable=['hook_preview','full_episode'].includes(review?.kind)&&build?.review_page&&fs.existsSync(path.join(dataRoot,build.review_page));
 const snap=channelManager.getCatalogSnapshot();
 return {
  ...board,
  workspaces:monitorWorkspaces(),
  archivedWorkspaces:snap.archived.map(c=>({
   id:c.id,slug:c.slug,title:c.title,localName:c.localName,boardId:c.boardId,yt:c.yt,
   archivedAt:c.archivedAt,archivedReason:c.archivedReason,
   checkpoint:c.cp?{episode:c.cp.episode,title:c.cp.title,next:c.cp.next}:null,
  })),
  unboundYoutube:snap.unboundYoutube,
  templates:snap.templates,
  calendar7d:snap.calendar7d,
  review:playable?{kind:review.kind,title:ep.id+' · '+ep.title,url:'/'+build.review_page,poster:'/'+review.thumbnail}:null,
 };
}
const factoryDashboard=()=>import(pathToFileURL(path.resolve(root,'../codex-video-factory/core/dashboard_4320/route.mjs')).href);
let telegramHITL;
const fleetHub=createFleetHub({
  onAlert:async(kind,message,detail)=>{
    if(!telegramHITL)return;
    if(kind==='approval_pending'&&detail?.approval_id){await telegramHITL.sendApprovalRequest({...detail,title:message});}
    else{await telegramHITL.sendAlert(kind,message);}
  }
});
telegramHITL=createTelegramHITL({
  onDecision:input=>fleetHub.decideApproval(input),
  onStatusQuery:async cmd=>{
    const snap=await fleetHub.overview({refreshSelf:false});
    if(cmd==='nodes')return snap.nodes.map(n=>`${n.online?'🟢':'⚪'} ${n.node_id} (${n.role}) · GPU ${n.gpu?.temp_c??'—'}°C · Trống ${n.disk_free_gb??'—'} GB`).join('\n')||'Chưa có node nào.';
    if(cmd==='pending'){const p=snap.approvals.filter(a=>a.status==='pending');return p.length?p.map(a=>`• [${a.channel_slug} ${a.episode}] ${a.gate_kind}: ${a.title}`).join('\n'):'Không có mục nào chờ duyệt.';}
    return `Abyss Hub (${snap.self.node_id} · ${snap.self.role})\nNodes online: ${snap.nodes.filter(n=>n.online).length}/${snap.nodes.length}\nChờ duyệt: ${snap.approvals.filter(a=>a.status==='pending').length}`;
  }
});
if(telegramHITL.status().enabled&&role!=='worker')telegramHITL.startPolling();
const symphonyDaemon=createSymphonyDaemon({fleetHub});
const nicheRadar=createNicheRadar({fleetHub});
const channelAutopilot=createChannelAutopilot({radar:nicheRadar,fleetHub,symphonyDaemon});
const scheduleRunner=createScheduleRunner({fleetHub,autopilot:channelAutopilot,symphonyDaemon,channelManager});
const execFileAsync=promisify(execFile);
const VOICE_QA_EXTS=['.wav','.mp4','.m4a','.mp3','.flac','.ogg','.mkv','.mov'];
function resolveWorkspaceSafePath(rawInput,{allowedExts=null,expectDir=false,allowRootFallback=true}={}){
 let decoded;
 try{decoded=decodeURIComponent(String(rawInput||'')).trim();}catch{throw Object.assign(new Error('Đường dẫn mã hóa không hợp lệ.'),{status:400});}
 if(!decoded||/[\0\r\n]/.test(decoded))throw Object.assign(new Error('Thiếu đường dẫn hoặc chứa ký tự điều khiển.'),{status:400});
 const normalized=decoded.replace(/\\/g,'/');
 if(normalized.includes('..')||/^[a-zA-Z]:/.test(normalized)||normalized.startsWith('//')){
  throw Object.assign(new Error('Đường dẫn bị từ chối: chỉ cho phép đường dẫn tương đối trong workspace.'),{status:403});
 }
 const rel=normalized.replace(/^\/+/,'');
 if(!rel||!/^[a-zA-Z0-9_./ -]+$/.test(rel)){
  throw Object.assign(new Error('Đường dẫn chứa ký tự không hợp lệ.'),{status:403});
 }
 const bases=allowRootFallback&&path.resolve(root).toLowerCase()!==path.resolve(dataRoot).toLowerCase()
  ?[path.resolve(dataRoot),path.resolve(root)]
  :[path.resolve(dataRoot)];
 let chosenAbs=null,chosenBase=null;
 for(const base of bases){
  const candidate=path.resolve(base,rel);
  const baseLow=base.toLowerCase(),candLow=candidate.toLowerCase();
  if(candLow!==baseLow&&!candLow.startsWith(baseLow+path.sep)){
   throw Object.assign(new Error('Đường dẫn vượt ngoài phạm vi workspace.'),{status:403});
  }
  if(fs.existsSync(candidate)){
   const realBase=fs.realpathSync(base).toLowerCase();
   const realCand=fs.realpathSync(candidate).toLowerCase();
   if(realCand!==realBase&&!realCand.startsWith(realBase+path.sep)){
    throw Object.assign(new Error('Đường dẫn thực tế vượt ngoài phạm vi workspace.'),{status:403});
   }
   chosenAbs=candidate;chosenBase=base;break;
  }
 }
 if(!chosenAbs)throw Object.assign(new Error('Không tìm thấy tệp hoặc thư mục trong workspace.'),{status:404});
 const stat=fs.statSync(chosenAbs);
 if(expectDir){
  if(!stat.isDirectory())throw Object.assign(new Error('Đường dẫn yêu cầu phải là thư mục.'),{status:400});
 }else{
  if(!stat.isFile())throw Object.assign(new Error('Đường dẫn yêu cầu phải là tệp.'),{status:400});
  if(allowedExts&&!allowedExts.includes(path.extname(chosenAbs).toLowerCase())){
   throw Object.assign(new Error('Định dạng tệp không được hỗ trợ.'),{status:403});
  }
 }
 return {rel:path.relative(chosenBase,chosenAbs).replace(/\\/g,'/'),abs:chosenAbs,stat};
}
function readJsonSafe(fp){
 try{return JSON.parse(fs.readFileSync(fp,'utf8').replace(/^\uFEFF/,''));}catch{return null;}
}
function autoDetectCoversDir(baseDir){
 for(const cand of [path.join(baseDir,'covers'),path.join(baseDir,'delivery','covers'),path.join(baseDir,'delivery'),baseDir]){
  if(!fs.existsSync(cand))continue;
  try{
   const hasJpg=fs.readdirSync(cand).some(n=>/\.(?:jpg|jpeg)$/i.test(n)&&!/^(?:encoded|joins|final-cues)/i.test(n));
   if(hasJpg)return cand;
  }catch{}
 }
 return null;
}
function findEpisodePackagingFiles(channel,episode){
 const epDirs=[];
 const epRoot=path.join(production,'episodes',episode);
 if(fs.existsSync(epRoot)&&fs.statSync(epRoot).isDirectory()){
  epDirs.push(epRoot);
  try{
   const subs=fs.readdirSync(epRoot,{withFileTypes:true})
    .filter(d=>d.isDirectory())
    .map(d=>({dir:path.join(epRoot,d.name),mtime:fs.statSync(path.join(epRoot,d.name)).mtimeMs}))
    .sort((a,b)=>b.mtime-a.mtime);
   for(const s of subs)epDirs.push(s.dir);
  }catch{}
 }
 const labRoot=path.join(production,'visual-lab','af-engine-test');
 for(const name of [episode,episode.toLowerCase(),`verified-${episode.toLowerCase()}`]){
  const d=path.join(labRoot,name);
  if(fs.existsSync(d)&&fs.statSync(d).isDirectory())epDirs.push(d);
 }
 const exDir=path.join(root,'production','channels',channel,'engine-fieldnotes','examples',episode.toLowerCase());
 if(fs.existsSync(exDir)&&fs.statSync(exDir).isDirectory())epDirs.push(exDir);
 let reportAbs=null,episodeAbs=null;
 for(const d of epDirs){
  if(!reportAbs){
   for(const rel of ['qa/packaging-gate0.json','delivery/packaging-gate0.json','packaging-gate0.json']){
    const fp=path.join(d,rel);
    if(fs.existsSync(fp)&&fs.statSync(fp).isFile()){reportAbs=fp;break;}
   }
  }
  if(!episodeAbs){
   const epFile=path.join(d,'episode.json');
   if(fs.existsSync(epFile)&&fs.statSync(epFile).isFile())episodeAbs=epFile;
  }
 }
 const toRel=abs=>abs?path.relative(abs.toLowerCase().startsWith(path.resolve(dataRoot).toLowerCase()+path.sep)?dataRoot:root,abs).replace(/\\/g,'/'):null;
 return {
  reportAbs,
  reportRel:toRel(reportAbs),
  episodeAbs,
  episodeRel:toRel(episodeAbs),
  coversDirAbs:episodeAbs?autoDetectCoversDir(path.dirname(episodeAbs)):null,
 };
}
async function runPackagingLabCli(channel,episodeAbs,coversDirAbs){
 const chScript=path.join(root,'production','channels',channel,'engine-fieldnotes','packaging_lab.py');
 const fallbackScript=path.join(root,'production','channels','abyss-fieldnotes','engine-fieldnotes','packaging_lab.py');
 const scriptPath=fs.existsSync(chScript)?chScript:(fs.existsSync(fallbackScript)?fallbackScript:null);
 if(!scriptPath)throw Object.assign(new Error('Chưa cài đặt engine-fieldnotes/packaging_lab.py.'),{status:503});
 const tmpDir=fs.mkdtempSync(path.join(os.tmpdir(),'abyss-pkg-audit-'));
 const outFile=path.join(tmpDir,'packaging-gate0.json');
 const args=['-X','utf8',scriptPath,episodeAbs];
 if(coversDirAbs)args.push('--covers-dir',coversDirAbs);
 args.push('--out',outFile);
 try{
  let stdout='';
  try{
   ({stdout}=await execFileAsync('python',args,{windowsHide:true,timeout:60000,maxBuffer:16*1024*1024}));
  }catch(err){
   if(fs.existsSync(outFile)){
    const parsed=readJsonSafe(outFile);
    if(parsed)return parsed;
   }
   try{return JSON.parse(String(err.stdout||'').trim());}catch{}
   throw Object.assign(new Error(`packaging_lab.py thất bại: ${String(err.stderr||err.message).trim().slice(0,400)}`),{status:500});
  }
  if(fs.existsSync(outFile)){
   const parsed=readJsonSafe(outFile);
   if(parsed)return parsed;
  }
  return JSON.parse(String(stdout||'{}').trim());
 }finally{
  try{fs.rmSync(tmpDir,{recursive:true,force:true});}catch{}
 }
}
async function handlePackagingAudit(input){
 const channel=String(input.channel||'abyss-fieldnotes').trim();
 if(!/^[a-z0-9-]+$/.test(channel))throw Object.assign(new Error('Mã kênh không hợp lệ.'),{status:400});
 const refresh=input.refresh===true||input.refresh==='1'||input.refresh==='true';
 const rawCovers=input.covers_dir?String(input.covers_dir).trim():'';
 const coversResolved=rawCovers?resolveWorkspaceSafePath(rawCovers,{expectDir:true}):null;
 if(input.path){
  const resolved=resolveWorkspaceSafePath(input.path,{allowedExts:['.json']});
  const isManifest=path.basename(resolved.abs).toLowerCase()==='episode.json';
  if(!isManifest&&!refresh){
   const cached=readJsonSafe(resolved.abs);
   if(!cached)throw Object.assign(new Error('Tệp JSON báo cáo packaging không hợp lệ.'),{status:400});
   return {ok:true,source:'cached',channel,path:resolved.rel,...cached};
  }
  const epAbs=isManifest?resolved.abs:(() => {
   for(const cand of [path.join(path.dirname(resolved.abs),'episode.json'),path.join(path.dirname(path.dirname(resolved.abs)),'episode.json')]){
    if(fs.existsSync(cand)&&fs.statSync(cand).isFile())return cand;
   }
   return null;
  })();
  if(!epAbs){
   const cached=readJsonSafe(resolved.abs);
   if(cached)return {ok:true,source:'cached',channel,path:resolved.rel,...cached};
   throw Object.assign(new Error('Không tìm thấy episode.json để chạy lại packaging_lab.py.'),{status:404});
  }
  const coversAbs=coversResolved?.abs||autoDetectCoversDir(path.dirname(epAbs));
  const audit=await runPackagingLabCli(channel,epAbs,coversAbs);
  return {ok:true,source:'live',channel,path:resolved.rel,...audit};
 }
 let episode=String(input.episode||'').trim();
 if(!episode){
  const cp=readJsonSafe(path.join(production,'channels',channel,'checkpoint.json'));
  episode=String(cp?.episode||'').trim();
 }
 if(!episode||!/^[A-Z0-9_-]{2,48}$/i.test(episode))throw Object.assign(new Error('Mã tập không hợp lệ.'),{status:400});
 const found=findEpisodePackagingFiles(channel,episode);
 if(!refresh&&found.reportAbs){
  const cached=readJsonSafe(found.reportAbs);
  if(cached)return {ok:true,source:'cached',channel,episode,path:found.reportRel,...cached};
 }
 if(found.episodeAbs){
  const audit=await runPackagingLabCli(channel,found.episodeAbs,coversResolved?.abs||found.coversDirAbs);
  return {ok:true,source:'live',channel,episode,path:found.episodeRel,...audit};
 }
 return {ok:false,exists:false,channel,episode,message:'Chưa tìm thấy packaging-gate0.json hoặc episode.json cho tập này.'};
}
async function handleVoiceQa(input){
 const rawMedia=input.path||input.media||'';
 if(!rawMedia)throw Object.assign(new Error('Thiếu đường dẫn tệp âm thanh/video (path).'),{status:400});
 const media=resolveWorkspaceSafePath(rawMedia,{allowedExts:VOICE_QA_EXTS});
 const refresh=input.refresh===true||input.refresh==='1'||input.refresh==='true';
 let timing=null;
 if(input.timing){
  timing=resolveWorkspaceSafePath(input.timing,{allowedExts:['.json']});
 }else{
  const dir=path.dirname(media.abs);
  for(const cand of ['timing.json','voice-timing.json','voice_timing.json']){
   const fp=path.join(dir,cand);
   if(fs.existsSync(fp)&&fs.statSync(fp).isFile()){
    const doc=readJsonSafe(fp);
    if(doc&&Array.isArray(doc.beats)){timing={abs:fp,stat:fs.statSync(fp)};break;}
   }
  }
 }
 const cacheKey=createHash('sha256')
  .update(`${media.rel}:${media.stat.size}:${Math.round(media.stat.mtimeMs)}:${timing?timing.abs+':'+Math.round(timing.stat.mtimeMs):''}`)
  .digest('hex').slice(0,16);
 const cacheFile=path.join(data,'review-cache',`${cacheKey}.voice-qa.json`);
 if(!refresh&&fs.existsSync(cacheFile)){
  const cached=readJsonSafe(cacheFile);
  if(cached)return {...cached,cached:true};
 }
 const scriptPath=path.join(root,'scripts','voice_qa.py');
 if(!fs.existsSync(scriptPath))throw Object.assign(new Error('Thiếu scripts/voice_qa.py.'),{status:503});
 const args=['-X','utf8',scriptPath,media.abs];
 if(timing)args.push('--timing',timing.abs);
 let parsed;
 try{
  const {stdout}=await execFileAsync('python',args,{windowsHide:true,timeout:60000,maxBuffer:16*1024*1024});
  parsed=JSON.parse(String(stdout||'{}').trim());
 }catch(err){
  try{parsed=JSON.parse(String(err.stdout||'').trim());}
  catch{throw Object.assign(new Error(`voice_qa.py thất bại: ${String(err.stderr||err.message).trim().slice(0,400)}`),{status:500});}
 }
 const out={...parsed,workspace_path:media.rel,cached:false,audited_at:new Date().toISOString()};
 try{atomicWriteJSON(cacheFile,out);}catch{}
 return out;
}
const server=http.createServer(async(req,res)=>{
 try{
  const host=req.headers.host||'';if(!isAllowedHost(host,role))return json(res,{error:'Chỉ truy cập cục bộ hoặc mạng Tailscale đã cấp quyền.'},403);
  const route=new URL(req.url,'http://'+host).pathname;
  if(route==='/api/cas/has-batch'){
    authorizeFleetRequest(req,{activeRole:role});
    if(req.method!=='POST')return json(res,{error:'Phương thức CAS không hợp lệ.'},405);
    let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>256*1024)throw Error('Nội dung quá dài.');}
    let input;try{input=JSON.parse(raw||'{}');}catch{return json(res,{error:'Nội dung JSON không hợp lệ.'},400);}
    return json(res,await casStore.hasBatch(input.shas||[]));
  }
  if(/^\/api\/cas\/[a-f0-9]{64}$/.test(route)){
    authorizeFleetRequest(req,{activeRole:role});
    const sha=route.split('/').at(-1);
    if(req.method==='PUT'){
      const result=await casStore.putStream(sha,req);
      return json(res,result,result.deduplicated?200:201);
    }
    if(req.method==='GET'||req.method==='HEAD')return await casStore.serve(req,res,sha);
    return json(res,{error:'Phương thức CAS không hợp lệ.'},405);
  }
  if(route.startsWith('/api/fleet/stream/')){
    authorizeFleetRequest(req,{activeRole:role});
    if(req.method!=='GET'&&req.method!=='HEAD')return json(res,{error:'Yêu cầu không hợp lệ.'},405);
    const rest=route.slice('/api/fleet/stream/'.length),slash=rest.indexOf('/');
    if(slash<=0)return json(res,{error:'Thiếu đường dẫn media node.'},400);
    return await fleetHub.streamNodeMedia(req,res,rest.slice(0,slash),rest.slice(slash+1));
  }
  if(route==='/api/events'){
    if(!isLoopbackHost(host))authorizeFleetRequest(req,{activeRole:role});
    return studioBus.handleSSE(req,res);
  }
  if(route==='/api/fleet/pair'){
    if(req.method==='GET'){
      const params=new URL(req.url,'http://'+host).searchParams;
      const supplied=params.get('token')||'';
      const nextRaw=params.get('next')||'/control-room#fleet';
      const safeNext=/^\/[a-z0-9/_#?&=%.-]*$/i.test(nextRaw)&&!nextRaw.startsWith('//')?nextRaw:'/control-room#fleet';
      if(!verifyRawToken(supplied,getOrCreateFleetToken())){
        return json(res,{error:'Mã ghép nối không hợp lệ.'},401);
      }
      res.writeHead(302,{Location:safeNext,'Set-Cookie':buildSessionSetCookieHeader(getOrCreateFleetToken()),'Cache-Control':'no-store'});
      return res.end();
    }
    if(req.method==='POST'){
      let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>4096)throw Error('Nội dung quá dài.');}
      let input;try{input=JSON.parse(raw||'{}');}catch{return json(res,{error:'Nội dung JSON không hợp lệ.'},400);}
      if(!verifyRawToken(input.token,getOrCreateFleetToken())){
        return json(res,{error:'Mã ghép nối không hợp lệ.'},401);
      }
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Set-Cookie':buildSessionSetCookieHeader(getOrCreateFleetToken())});
      return res.end(JSON.stringify({ok:true,paired:true}));
    }
    return json(res,{error:'Phương thức không hợp lệ.'},405);
  }
  if(route.startsWith('/api/fleet/')){
    authorizeFleetRequest(req,{activeRole:role});
    if(req.method==='GET'){
      if(route==='/api/fleet/pairing-link'){
        const base='http://'+host;
        return json(res,{url:buildPairingUrl(base,getOrCreateFleetToken()),role});
      }
      if(route==='/api/fleet/telemetry-history')return json(res,{history:fleetHub.getTelemetryHistory()});
      if(route==='/api/fleet/jobs'){
        const limit=Number(new URL(req.url,'http://'+host).searchParams.get('limit')||40);
        return json(res,await fleetHub.listJobs({limit}));
      }
      if(route==='/api/fleet/accelerators'){
        const {stdout}=await execFileAsync('python',['-X','utf8',path.join(root,'scripts/media_accel_probe.py')],{windowsHide:true,timeout:10000});
        return json(res,JSON.parse(stdout));
      }
      if(route==='/api/fleet/hardware-profile'){
        const fp=path.join(data,'hardware-profile.json');
        if(!fs.existsSync(fp))return json(res,{ok:false,exists:false,message:'Chưa chạy tự đo NVENC VMAF.'});
        return json(res,{exists:true,...JSON.parse(fs.readFileSync(fp,'utf8'))});
      }
      if(route==='/api/fleet/overview'){
        const [ov,cas]=await Promise.all([fleetHub.overview({port:server.address()?.port}),casStore.stats()]);
        return json(res,{...ov,cas,telegram:telegramHITL.status(),sse:studioBus.stats()});
      }
      if(/^\/api\/fleet\/bundles\/[a-zA-Z0-9_-]{4,96}$/.test(route)){
        const bundle=await fleetHub.getBundle(route.split('/').at(-1));
        return json(res,bundle||{error:'Không tìm thấy gói bàn giao.'},bundle?200:404);
      }
      return json(res,{error:'Không tìm thấy thao tác Fleet.'},404);
    }
    if(req.method==='POST'){
      let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>2*1024*1024)throw Error('Nội dung quá dài.');}
      let input;try{input=JSON.parse(raw||'{}');}catch{return json(res,{error:'Nội dung JSON không hợp lệ.'},400);}
      if(route==='/api/fleet/heartbeat')return json(res,await fleetHub.ingestHeartbeat(input));
      if(route==='/api/fleet/transfer-owner')return json(res,await fleetHub.transferOwner(input));
      if(route==='/api/fleet/update')return json(res,await fleetHub.requestUpdate(input));
      if(route==='/api/fleet/drain')return json(res,await fleetHub.setDrain(input));
      if(route==='/api/fleet/approvals')return json(res,await fleetHub.createApproval(input),201);
      if(route==='/api/fleet/approvals/decide')return json(res,await fleetHub.decideApproval(input));
      if(route==='/api/fleet/bundles')return json(res,await fleetHub.registerBundle(input),201);
      if(route==='/api/fleet/jobs/enqueue')return json(res,await fleetHub.enqueueJob(input),201);
      if(route==='/api/fleet/jobs/claim')return json(res,await fleetHub.claimJob(input));
      if(route==='/api/fleet/jobs/renew')return json(res,await fleetHub.renewLease(input));
      if(route==='/api/fleet/jobs/complete')return json(res,await fleetHub.completeJob(input));
      if(route==='/api/fleet/worker/run-once'){
        const {claimAndExecuteOnce}=await import('./scripts/fleet-worker.mjs');
        const out=await claimAndExecuteOnce({leaseSeconds:Number(input.lease_seconds||45)});
        studioBus.emit('fleet.changed',{kind:'worker_run_once',job_id:out.job_id||null,status:out.status||null});
        return json(res,out);
      }
      if(route==='/api/fleet/telegram/test'){
        if(!telegramHITL.status().enabled)return json(res,{sent:false,message:'Chưa cấu hình Telegram Bot. Tạo tệp '+telegramHITL.status().config_path+' chứa {"bot_token":"...","owner_id":"..."}.'});
        return json(res,await telegramHITL.sendAlert('test','Kết nối Telegram HITL từ Abyss Studio thành công.'));
      }
      return json(res,{error:'Không có thao tác Fleet này.'},404);
    }
    return json(res,{error:'Phương thức không hợp lệ.'},405);
  }
  if(route.startsWith('/api/review/')){
    authorizeFleetRequest(req,{activeRole:role});
    if(req.method!=='GET'&&req.method!=='HEAD')return json(res,{error:'Phương thức Review không hợp lệ.'},405);
    const params=new URL(req.url,'http://'+host).searchParams;
    if(route==='/api/review/assets')return json(res,listReviewAssets(params.get('channel')||''));
    if(route==='/api/review/context')return json(res,getReviewContext(params.get('path')||''));
    if(route==='/api/review/subtitle'){
      const vtt=readSubtitleAsVtt(params.get('path')||'');
      res.writeHead(200,{'Content-Type':'text/vtt; charset=utf-8','Cache-Control':'no-store'});
      return res.end(req.method==='HEAD'?'':vtt);
    }
    if(route==='/api/review/peaks')return json(res,await getWaveformPeaks(params.get('path')||''));
    if(route==='/api/review/contact-sheet')return json(res,await getContactSheet(params.get('path')||''));
    if(route.startsWith('/api/review/sheet-image/'))return file(req,res,resolveSheetImage(route.split('/').at(-1)));
    return json(res,{error:'Không tìm thấy thao tác Review.'},404);
  }
  if(route.startsWith('/api/daemon/')){
    authorizeFleetRequest(req,{activeRole:role});
    if(req.method==='GET'){
      if(route==='/api/daemon/overview'){
        return json(res,{
          workflows:listChannelWorkflows(),
          checklists:checklistStore.list(),
          scene_dag:sceneDagEngine.stats(),
          telemetry:telemetry.summary(),
          thread_pool:symphonyDaemon.threadPoolStats(),
        });
      }
      if(route==='/api/daemon/failure-taxonomy'){
        const {stdout}=await execFileAsync('python',['-X','utf8',path.join(root,'scripts/failure_scanner.py'),'--data-root',dataRoot],{windowsHide:true,timeout:15000});
        return json(res,JSON.parse(stdout));
      }
      if(route==='/api/daemon/scene-dag/channel'){
        const ch=new URL(req.url,'http://'+host).searchParams.get('channel')||'abyss-fieldnotes';
        const discovered=discoverChannelSceneDag(ch);
        const planned=await sceneDagEngine.plan(discovered);
        return json(res,{...planned,title:discovered.title});
      }
      return json(res,{error:'Không tìm thấy thao tác Daemon.'},404);
    }
    if(req.method==='POST'){
      let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>2*1024*1024)throw Error('Nội dung quá dài.');}
      let input;try{input=JSON.parse(raw||'{}');}catch{return json(res,{error:'Nội dung JSON không hợp lệ.'},400);}
      if(route==='/api/daemon/checklists/init'){const out=checklistStore.init(input);studioBus.emit('daemon.changed',{kind:'checklist_init',channel:input.channel,episode:input.episode});return json(res,out,201);}
      if(route==='/api/daemon/step'){const out=await symphonyDaemon.stepEpisode({...input,dryRun:input.execute!==true});studioBus.emit('daemon.step',{channel:input.channel,episode:input.episode,status:out.status});return json(res,out);}
      if(route==='/api/daemon/steering'){const out=sessionTrees.enqueueSteering(input.channel,input.episode,input);studioBus.emit('daemon.steering',{channel:input.channel,episode:input.episode});return json(res,out,201);}
      if(route==='/api/daemon/gates/resolve'){const out=symphonyDaemon.resolveGate(input);studioBus.emit('daemon.changed',{kind:'gate_resolved',channel:input.channel,episode:input.episode});return json(res,out);}
      if(route==='/api/daemon/scene-dag/plan'){const out=await sceneDagEngine.plan(input);studioBus.emit('daemon.changed',{kind:'scene_dag'});return json(res,out);}
      if(route==='/api/daemon/qa/run'){const out=await runQaFunnel(input);studioBus.emit('daemon.changed',{kind:'qa_run'});return json(res,out);}
      return json(res,{error:'Không có thao tác Daemon này.'},404);
    }
    return json(res,{error:'Phương thức không hợp lệ.'},405);
  }
  if(route.startsWith('/api/radar/')){
    authorizeFleetRequest(req,{activeRole:role});
    if(req.method==='GET'){
      const params=new URL(req.url,'http://'+host).searchParams;
      if(route==='/api/radar/latest'){
        return json(res,nicheRadar.getLatest(params.get('channel')||'all'));
      }
      if(route==='/api/radar/evidence'){
        return json(res,await nicheRadar.getEvidence({
          keyword:params.get('keyword')||'',
          channel:params.get('channel')||'abyss-fieldnotes',
          refresh:params.get('refresh')==='1',
          offline:params.get('offline')==='1',
        }));
      }
      if(route==='/api/radar/proposal'){
        const prop=nicheRadar.getProposal({channel:params.get('channel')||'',episode:params.get('episode')||''});
        return json(res,prop||{exists:false},200);
      }
      return json(res,{error:'Không tìm thấy thao tác Radar.'},404);
    }
    if(req.method==='POST'){
      let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>256*1024)throw Error('Nội dung quá dài.');}
      let input;try{input=JSON.parse(raw||'{}');}catch{return json(res,{error:'Nội dung JSON không hợp lệ.'},400);}
      if(route==='/api/radar/scan')return json(res,await nicheRadar.scan({channel:input.channel||null,offline:input.offline===true}));
      if(route==='/api/radar/seeds')return json(res,nicheRadar.saveChannelSeeds(input.channel,input.seeds,input.rss_channels));
      if(route==='/api/radar/launch')return json(res,await nicheRadar.launchEpisodeFromKey(input),201);
      return json(res,{error:'Không có thao tác Radar này.'},404);
    }
    return json(res,{error:'Phương thức không hợp lệ.'},405);
  }
  if(route.startsWith('/api/autopilot/')){
    authorizeFleetRequest(req,{activeRole:role});
    if(req.method==='GET'){
      if(route==='/api/autopilot/portfolio')return json(res,await channelAutopilot.buildPortfolioSnapshot());
      if(route==='/api/autopilot/workflow'){
        const params=new URL(req.url,'http://'+host).searchParams;
        return json(res,channelAutopilot.getWorkflowDocument(params.get('channel')||'abyss-fieldnotes'));
      }
      return json(res,{error:'Không tìm thấy thao tác Autopilot.'},404);
    }
    if(req.method==='POST'){
      let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>256*1024)throw Error('Nội dung quá dài.');}
      let input;try{input=JSON.parse(raw||'{}');}catch{return json(res,{error:'Nội dung JSON không hợp lệ.'},400);}
      if(route==='/api/autopilot/config')return json(res,channelAutopilot.saveChannelConfig(input.channel,input));
      if(route==='/api/autopilot/workflow')return json(res,channelAutopilot.saveWorkflowDocument(input.channel,input.content));
      if(route==='/api/autopilot/optimize')return json(res,await channelAutopilot.synthesizeOptimizations(input.channel));
      if(route==='/api/autopilot/optimize/apply')return json(res,await channelAutopilot.applyOptimization(input.channel,input.opt_id));
      if(route==='/api/autopilot/cycle')return json(res,await channelAutopilot.runAutopilotCycle({channels:input.channels||null,offline:input.offline===true,executeApproved:input.execute_approved===true}));
      return json(res,{error:'Không có thao tác Autopilot này.'},404);
    }
    return json(res,{error:'Phương thức không hợp lệ.'},405);
  }
  if(route.startsWith('/api/scheduler/')){
    authorizeFleetRequest(req,{activeRole:role});
    if(req.method==='GET'){
      if(route==='/api/scheduler/status'){
        const params=new URL(req.url,'http://'+host).searchParams;
        return json(res,await scheduleRunner.getStatus({
          node:params.get('node')||null,
          profile:params.get('profile')||null,
          forceTasks:params.get('refresh')==='1',
        }));
      }
      return json(res,{error:'Không tìm thấy thao tác Lập lịch.'},404);
    }
    if(req.method==='POST'){
      let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>256*1024)throw Error('Nội dung quá dài.');}
      let input;try{input=JSON.parse(raw||'{}');}catch{return json(res,{error:'Nội dung JSON không hợp lệ.'},400);}
      if(route==='/api/scheduler/check'){
        return json(res,await scheduleRunner.evaluateSchedulePlan({
          node:input.node||null,
          profile:input.profile||null,
          channels:Array.isArray(input.channels)?input.channels:(input.channel?[input.channel]:null),
          force:input.force===true,
          includeMuse:true,
          includeTelemetry:true,
        }));
      }
      if(route==='/api/scheduler/run'){
        const out=await scheduleRunner.dispatchRun({
          channel:input.channel||null,
          channels:Array.isArray(input.channels)?input.channels:null,
          targetNode:input.targetNode||input.target_node||input.node||null,
          profile:input.profile||null,
          mode:input.mode||'prepare',
          episode:input.episode||null,
          execute:input.execute===undefined?null:Boolean(input.execute),
          dryRun:input.dryRun===true||input.dry_run===true,
          offline:input.offline===true,
          wakeMuse:input.wakeMuse===undefined?null:Boolean(input.wakeMuse),
          syncYoutube:input.syncYoutube===undefined?null:Boolean(input.syncYoutube),
          force:input.force===true,
          hubUrl:input.hubUrl||input.hub_url||null,
        });
        return json(res,out,out.busy?409:200);
      }
      return json(res,{error:'Không có thao tác Lập lịch này.'},404);
    }
    return json(res,{error:'Phương thức không hợp lệ.'},405);
  }
  if(route.startsWith('/api/growth/')){
    authorizeFleetRequest(req,{activeRole:role});
    if(req.method==='GET'){
      if(route==='/api/growth/overview')return json(res,{plans:listGrowthPlans(),autoresearch:autoresearchStatus()});
      if(route==='/api/growth/gc-scan')return json(res,await runRepoGcScan());
      if(route==='/api/growth/roblox-ci')return json(res,await runRobloxHeadlessCI());
      if(route==='/api/growth/recall'){
        const params=new URL(req.url,'http://'+host).searchParams;
        return json(res,await recallChannelHistory(params.get('channel')||'',params.get('q')||''));
      }
      return json(res,{error:'Không tìm thấy thao tác Growth.'},404);
    }
    if(req.method==='POST'){
      let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>1024*1024)throw Error('Nội dung quá dài.');}
      let input;try{input=JSON.parse(raw||'{}');}catch{return json(res,{error:'Nội dung JSON không hợp lệ.'},400);}
      if(route==='/api/growth/compile'){const out=await compileChannelGrowth(input.channel);studioBus.emit('growth.changed',{channel:input.channel});return json(res,out);}
      if(route==='/api/growth/bandit'){const out=await recordPackagingBandit(input);studioBus.emit('growth.changed',{channel:input.channel});return json(res,out);}
      if(route==='/api/growth/autodream'){const out=await consolidateChannelMemory(input.channel);studioBus.emit('growth.changed',{channel:input.channel,memory:true});return json(res,out);}
      if(route==='/api/growth/localize-plan')return json(res,await planLocalization(input));
      return json(res,{error:'Không có thao tác Growth này.'},404);
    }
    return json(res,{error:'Phương thức không hợp lệ.'},405);
  }
  if(route.startsWith('/api/publish/')){
    return await handlePublishRoute(req,res,route,{json,file,server});
  }
  if(route==='/api/packaging/audit'||route==='/api/voice/qa'){
    authorizeFleetRequest(req,{activeRole:role});
    let input={};
    if(req.method==='GET'){
      const params=new URL(req.url,'http://'+host).searchParams;
      for(const [k,v] of params.entries())input[k]=v;
    }else if(req.method==='POST'){
      let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>256*1024)throw Error('Nội dung quá dài.');}
      try{input=JSON.parse(raw||'{}');}catch{return json(res,{error:'Nội dung JSON không hợp lệ.'},400);}
    }else{
      return json(res,{error:'Phương thức không hợp lệ.'},405);
    }
    if(route==='/api/packaging/audit')return json(res,await handlePackagingAudit(input));
    return json(res,await handleVoiceQa(input));
  }
  const companion=host==='127.0.0.1:4321' && ['http://127.0.0.1:4320','http://localhost:4320'].includes(req.headers.origin) &&
    (route.startsWith('/api/studio/channel-chrome') || ['/channel-chrome.js','/api/studio/youtube','/api/studio/youtube/report'].includes(route));
  if(companion){
    res.setHeader('Access-Control-Allow-Origin',req.headers.origin);
    res.setHeader('Vary','Origin');
    if(req.method==='OPTIONS'){
      res.writeHead(204,{'Access-Control-Allow-Methods':'GET, POST','Access-Control-Allow-Headers':'Content-Type, X-Abyss-Client'});return res.end();
    }
  }
  if(route==='/api/studio/profile-proxy/sync'){
    const key=new URL(req.url,'http://'+host).searchParams.get('profile');
    authorizeProfile(key,req.headers);
    if(req.method==='GET')return json(res,await pcNetwork(key));
    if(req.method!=='POST')return json(res,{error:'Yêu cầu không hợp lệ.'},405);
    let body='';for await(const chunk of req){body+=chunk;if(body.length>256)throw Error('Nội dung quá dài.');}
    const {revision,ok}=JSON.parse(body);
    if(typeof revision!=='string' || typeof ok!=='boolean')throw Error('Trạng thái không hợp lệ.');
    reportProfile(key,revision,ok);return json(res,{received:true});
  }
  if(req.method==='POST'){
   const fleetToken=getOrCreateFleetToken();
   const bearerOk=!isLoopbackHost(host)&&verifyBearerToken(req.headers.authorization,fleetToken);
   const pairedCookieOk=!isLoopbackHost(host)&&req.headers['x-abyss-client']==='1'&&verifySessionCookie(req.headers.cookie,fleetToken);
   if(!bearerOk&&!pairedCookieOk&&(req.headers['x-abyss-client']!=='1'||(!isLoopbackHost(host)&&!companion)||(req.headers.origin&&req.headers.origin!=='http://'+host&&!companion)))return json(res,{error:'Yêu cầu không hợp lệ.'},403);
   const maxBody=route==='/api/studio/muse/drafts'?12*1024*1024:route==='/api/studio/muse/accounts-bulk-import'?2*1024*1024:route.startsWith('/api/studio/muse/accounts-')?65536:20000;
   let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>maxBody)throw Error('Nội dung quá dài.');}
   let input;
   try{input=JSON.parse(raw||'{}');}catch{return json(res,{error:'Nội dung JSON không hợp lệ.'},400);}
   if(route==='/api/studio/control-room/workplan'){const out=saveChannelWorkplan(input);studioBus.emit('monitor.changed',{channel:input.channel,reason:'workplan'});return json(res,out);}
   if(route==='/api/studio/channel-chrome'){const out=saveChrome(input);studioBus.emit('monitor.changed',{channel:input.channel,reason:'chrome'});return json(res,await chromeSettingsWithLive(out.channel.id));}
   if(route==='/api/studio/channel-chrome/profile'){const out=savePcProxy(input);studioBus.emit('monitor.changed',{reason:'proxy'});return json(res,await chromeSettingsWithLive(out.channel.id));}
   if(route==='/api/studio/channel-chrome/extension')return json(res,preparePcExtension(input.profile,server.address().port));
   if(route==='/api/studio/channel-chrome/open'){const out=await openChrome(input,server.address().port);studioBus.emit('monitor.changed',{channel:out.channel,reason:'chrome-open'});return json(res,out);}
   if(route==='/api/studio/channel-chrome/close'){const out=await closeChromeProfile(input);studioBus.emit('monitor.changed',{profileId:out.profileId,reason:'chrome-close'});return json(res,out);}
   if(route==='/api/studio/channel-chrome/profiles/create'){const out=await createDedicatedProfile(input);studioBus.emit('monitor.changed',{channel:input.channelId||input.channel||null,reason:'chrome-create'});return json(res,out,201);}
   if(route==='/api/studio/channel-chrome/profiles/update'){const out=await updateInventoryProfile(input);studioBus.emit('monitor.changed',{channel:input.channelId||input.channel||null,reason:'chrome-update'});return json(res,out);}
   if(route==='/api/studio/channel-chrome/profiles/delete'){const out=await deleteDedicatedProfile(input);studioBus.emit('monitor.changed',{channel:input.channel||null,reason:'chrome-delete'});return json(res,out);}
   if(route==='/api/studio/channel-chrome/proxy-check'){return json(res,await checkProfileProxy({proxy:input.proxy,profileId:input.profileId,profileIds:input.profileIds,saveResult:input.saveResult,timeoutMs:input.timeoutMs,channel:input.channel}));}
   if(route==='/api/studio/browsers/cleanup'){
    const forceAll=input.forceAll!==false;
    let museClosed=false;
    if(forceAll){try{const m=await import('./lib/muse.js');museClosed=await m.closeMuseBrowser();}catch{}}
    const reaped=await reapAbyssBrowsers({forceAll,includeStale:true,activeProfiles:activeChannelProfiles});
    const closedRelays=forceAll?(await closeAllProfileRelays())+(await closeAllChannelBridges()):0;
    const after=await inspectAbyssBrowsers({activeProfiles:activeChannelProfiles});
    return json(res,{ok:true,museClosed,closedRelays,...reaped,remaining:after});
   }
   if(route==='/api/studio/control-room/published-media'){const out=await publishedMedia(input);studioBus.emit('monitor.changed',{channel:input.channel,reason:'published-media'});return json(res,out);}
   if(route==='/api/studio/control-room/link'){const out=linkMonitorChannel(input.channel,input.youtube,input.expected);studioBus.emit('monitor.changed',{channel:input.channel,reason:'link'});return json(res,out);}
   if(route==='/api/studio/control-room/sync'){const out=await refreshChannel(input.channel);studioBus.emit('monitor.changed',{channel:input.channel,reason:'sync'});return json(res,out);}
   if(route==='/api/studio/posting/sync'){
    const out=input.channel?syncPostingShelf(input.channel):syncAllPostingShelves();
    studioBus.emit('monitor.changed',{channel:input.channel||'*',reason:'posting-sync'});
    return json(res,out);
   }
   if(route==='/api/studio/posting/upload-draft'){
    const out=startPrivateDraftUpload(input,{onProgress:st=>studioBus.emit('monitor.changed',{channel:st.channel,episode:st.episode,reason:'posting-draft',stage:st.stage,pct:st.pct})});
    return json(res,out,202);
   }
   if(route==='/api/studio/youtube'){const out=await youtubeAction(input.action,input);studioBus.emit('youtube.changed',{action:input.action});return json(res,out);}
   if(route==='/api/studio/render-file')return json(res,await renderFile(input));
   if(route==='/api/studio/fieldnotes/metrics'){const out=recordMetrics(input);studioBus.emit('fieldnotes.changed',{reason:'metrics'});return json(res,out);}
   if(route==='/api/studio/fieldnotes/feed'){await updateFeed(true);studioBus.emit('fieldnotes.changed',{reason:'feed'});return json(res,fieldnotes());}
   if(route==='/api/registry/update'){
    const {updateRegistry}=await factoryDashboard();
    return json(res,updateRegistry(input));
   }
   if(route==='/api/studio/channels'){
    if(input.action==='channel.archive'){channelManager.archiveChannel(input.id||input.slug,{reason:input.reason});return json(res,boardView(channelBoard.read()));}
    if(input.action==='channel.restore'){channelManager.restoreChannel(input.id||input.slug);return json(res,boardView(channelBoard.read()));}
    if(input.action==='channel.delete'){channelManager.deleteChannelFromApp(input.id||input.slug,{reason:input.reason});return json(res,boardView(channelBoard.read()));}
    const out=boardView(channelBoard.mutate(input.action,input));studioBus.emit('channels.changed',{action:input.action});return json(res,out);
   }
   if(route==='/api/studio/channels/create'){return json(res,channelManager.createChannel(input),201);}
   if(route==='/api/studio/channels/update'){return json(res,channelManager.updateChannel(input.id||input.channel||input.slug,input));}
   if(route==='/api/studio/channels/archive'){return json(res,channelManager.archiveChannel(input.id||input.channel||input.slug,input));}
   if(route==='/api/studio/channels/restore'){return json(res,channelManager.restoreChannel(input.id||input.channel||input.slug));}
   if(route==='/api/studio/channels/delete'){return json(res,channelManager.deleteChannelFromApp(input.id||input.channel||input.slug,input));}
   if(route==='/api/studio/channels/sync-youtube'){return json(res,await channelManager.syncYoutubeNames({channel:input.channel||null,liveApi:input.liveApi!==false}));}
   if(route==='/api/studio/muse/accounts'){const out=await addMuseAccount(input);studioBus.emit('muse.changed',{reason:'account-add'});return json(res,out,201);}
   if(route==='/api/studio/muse/accounts-bulk-import'){const out=await bulkImportMuseAccounts(input);studioBus.emit('muse.changed',{reason:'bulk-import',added:out.added.length});return json(res,out,201);}
   if(route==='/api/studio/muse/accounts-bulk-routing'){const out=await bulkSetVideoRouting(input);studioBus.emit('muse.changed',{reason:'bulk-routing',updated:out.updated.length});return json(res,out);}
   if(route==='/api/studio/muse/accounts-auto-pause'){const out=await autoPauseHighQuotaAccounts(input);studioBus.emit('muse.changed',{reason:'auto-pause',paused:out.paused.length});return json(res,out);}
   if(route==='/api/studio/muse/accounts-bulk-check'){const out=await bulkCheckMuseAccounts(input);studioBus.emit('muse.changed',{reason:'bulk-check',checked:out.checked});return json(res,out);}
   if(route==='/api/studio/muse/accounts-bulk-quota'){const out=await bulkRefreshMuseQuotas(input);studioBus.emit('muse.changed',{reason:'bulk-quota',refreshed:out.refreshed});return json(res,out);}
   if(/^\/api\/studio\/muse\/account-(session|rename|delete|check)$/.test(route)){const out=await manageMuseAccount(route.split('/').at(-1),input);studioBus.emit('muse.changed',{reason:route.split('/').at(-1)});return json(res,out);}
   if(route==='/api/studio/muse/video-routing'){const out=await setVideoRouting(input);studioBus.emit('muse.changed',{reason:'video-routing'});return json(res,out);}
   if(route==='/api/studio/muse/proxy'){
    const action=String(input.action||'save');
    if(action==='test')return json(res,await testMuseProxy(input.proxy||''));
    if(action==='clear'){const out=await saveMuseProxy('',{restart:input.restart!==false});studioBus.emit('muse.changed',{reason:'proxy-clear'});return json(res,out);}
    if(action==='save'){const out=await saveMuseProxy(input.proxy||'',{restart:input.restart!==false});studioBus.emit('muse.changed',{reason:'proxy-save'});return json(res,out);}
    return json(res,{error:'Thao tác proxy Muse không hợp lệ.'},400);
   }
   if(route==='/api/studio/muse/drafts')return json(res,museJobs.draft(input),201);
   if(route==='/api/studio/muse/submit')return json(res,await museJobs.submit(input.id),202);
   if(route==='/api/studio/muse/reconcile')return json(res,await museJobs.reconcile(input.id));
   if(route==='/api/studio/muse/cancel')return json(res,await museJobs.cancel(input.id));
   if(route==='/api/studio/muse/account-refresh'){
    if(!/^[a-f0-9]{12}$/.test(input.id||''))throw Error('Mã tài khoản không hợp lệ.');
    const before=(await gatewayStatus()).accounts?.find(a=>a.id===input.id)?.quota?.checked_at||0;
    try{await apiJSON('/admin/accounts/'+input.id+'/quota',{admin:true,method:'POST',timeout:25000,headers:{'Content-Type':'application/json'},body:'{}'});}catch{}
    const gateway=await gatewayStatus(),after=gateway.accounts?.find(a=>a.id===input.id)?.quota?.checked_at||0;
    return json(res,{gateway,refreshed:after>before});
   }
   if(route==='/api/native/link')return json(res,linkProfile(input));
   if(route==='/api/native/select')return json(res,selectProfile(input.key));
   if(route==='/api/native/open')return json(res,await openNativeProfile(input.key,input.target));
   if(route==='/api/native/extension')return json(res,prepareExtension(input.key));
   if(route==='/api/native/prepare')return json(res,await prepareNativeAttempt(input));
   if(route==='/api/native/run')return json(res,await runNativeBatch(input));
   if(route==='/api/native/reconcile')return json(res,await reconcileNativeJob(input));
   if(route==='/api/native/worker')return json(res,await startNativeWorker(input));
   if(route==='/api/native/thread')return json(res,await openRecordedThread(input));
  }
  if(req.method!=='GET'&&req.method!=='HEAD')return json(res,{error:'Không có thao tác này.'},404);
  if(route==='/api/studio/fieldnotes/operations.xlsx'){
   if(!youtubeStatus('UC0HHGW2X_MPmuB8CQ_HzV_Q').authorized)return json(res,{error:'Kênh chưa kết nối.'},403);
   res.setHeader('Content-Disposition','attachment; filename="Abyss-Fieldnotes.xlsx"');
   return file(req,res,path.join(outputs,'fieldnotes-operations/Abyss-Fieldnotes.xlsx'));
  }
  if(route==='/api/studio/youtube' || route==='/api/studio/youtube/report'){
   const params=new URL(req.url,'http://'+host).searchParams,channel=params.get('channel') ?? undefined;
   return json(res,route.endsWith('/report')?dailyReport(params.get('day') || 'latest',channel):youtubeStatus(channel));
  }
  if(route==='/api/studio/posting/status'){
   const params=new URL(req.url,'http://'+host).searchParams;
   return json(res,getPostingStatus(params.get('channel')||'abyss-fieldnotes',{autoSync:params.get('sync')==='1'}));
  }
  if(route==='/api/studio/control-room'){
   const params=new URL(req.url,'http://'+host).searchParams;
   return json(res,await channelMonitor(params.get('channel'),params.get('day')));
  }
  if(route==='/api/studio/channel-chrome'){
   const params=new URL(req.url,'http://'+host).searchParams;
   return json(res,await chromeSettingsWithLive(params.get('channel'),{fresh:params.get('fresh')==='1'}));
  }
  if(route==='/api/studio/channel-chrome/live'){
   const params=new URL(req.url,'http://'+host).searchParams;
   return json(res,await liveChromeStatus({fresh:params.get('fresh')==='1'}));
  }
  if(route==='/api/studio/channel-chrome/launch-status')return json(res,studioLaunchStatus(new URL(req.url,'http://'+host).searchParams));
  if(route==='/api/studio/browsers/background'){
   const browsers=await inspectAbyssBrowsers({activeProfiles:activeChannelProfiles});
   return json(res,{...browsers,relays:profileRelayStats(),bridges:channelBridgeStats()});
  }
  if(route==='/chrome-studio'){
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
    return file(req,res,path.join(root,'public/chrome-studio.html'));
  }
  if(route==='/chrome-studio.js')return file(req,res,path.join(root,'public/chrome-studio.js'));
  if(route==='/channel-chrome.js')return file(req,res,path.join(root,'public/channel-chrome.js'));
  if(/^\/production\/channels\/[a-z0-9-]+\/day-count\/season-\d{2}\/episode-\d{2}\/proposal\.html$/.test(route))
    return file(req,res,path.join(dataRoot,route.slice(1)));
  if(['/control-room','/control-room/'].includes(route))return file(req,res,path.join(root,'public/control-room.html'));
  if(['/control-room.css','/control-room.js','/channel-manager-ui.js','/daily-plan.js','/fleet-panel.js','/radar-autopilot.js','/command-palette.js','/inbox-review.js','/observability.js','/published-media-ui.js','/posting-hub.js','/posting-hub.css','/app-controls.css','/tokens.css','/sse-client.js','/ui-icons.svg','/favicon.svg','/channel-covers.svg'].includes(route))return file(req,res,path.join(root,'public',route.slice(1)));
  if(route.startsWith('/vendor/')){
   const target=path.resolve(root,'public',decodeURIComponent(route.slice(1))),relative=path.relative(path.join(root,'public/vendor'),target);
   if(relative.startsWith('..')||path.isAbsolute(relative)||!['.js','.mjs','.css','.map','.woff2'].includes(path.extname(target).toLowerCase()))return json(res,{error:'Tệp vendor không hợp lệ.'},403);
   return file(req,res,target);
  }
  if(route==='/api/studio/fieldnotes'){updateFeed();return json(res,fieldnotes());}
  if(['/fieldnotes','/fieldnotes/'].includes(route))return file(req,res,path.join(root,'public/fieldnotes.html'));
  if(['/fieldnotes.js','/fieldnotes.css','/render-file.js','/youtube-panel.js'].includes(route))return file(req,res,path.join(root,'public',route.slice(1)));
  if(['/dashboard','/dashboard/','/dashboard.html'].includes(route))return file(req,res,path.join(root,'public/native.html'));
  if(route.startsWith('/dashboard/')||route.startsWith('/factory/')||route==='/api/registry'||route==='/api/registry/episodes'){
   const {routeFactory}=await factoryDashboard();
   return await routeFactory(route,req,res,file,json,root);
  }
  if(route==='/api/native'||route==='/api/studio')return json(res,await studioSnapshot());
  if(route==='/api/studio/events')return events(req,res);
  if(route==='/api/studio/channels')return json(res,boardView(channelBoard.read()));
  if(route==='/api/studio/channels/catalog')return json(res,channelManager.getCatalogSnapshot());
  if(route==='/api/studio/runtime')return json(res,await runtimeSnapshot());
  if(route==='/api/studio/backends')return json(res,backendReport());
  if(route==='/api/studio/gateway')return json(res,await gatewayStatus());
  if(route==='/api/studio/muse/account-session'||route==='/api/studio/muse/account-management')return json(res,{available:true,version:2,bulk:true});
  if(route==='/api/studio/muse/proxy')return json(res,getMuseProxyStatus());
  if(route==='/api/studio/muse')return json(res,await museJobs.snapshot());
  if(/^\/api\/studio\/muse\/receipts\/[0-9a-f-]{36}$/.test(route))return json(res,museJobs.receipt(route.split('/').at(-1)));
  if(/^\/api\/studio\/muse\/media\/task_[a-f0-9]+$/.test(route))return await proxyMedia(req,res,route.split('/').at(-1));
  if(route==='/api/studio/research'){res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});return res.end(researchMarkdown());}
  if(route==='/api/studio/visual-research'){res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});return res.end(fs.readFileSync(path.join(production,'FACEBOOK_2D_ANALYSIS_20261116.md'),'utf8'));}
  if(route==='/api/studio/jobs.csv'){res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="abyss-jobs.csv"'});return res.end(exportJobsCSV());}
  if(/^\/api\/studio\/jobs\/[a-f0-9]{24}$/.test(route)){const detail=jobDetail(route.split('/').at(-1));return json(res,detail||{error:'Không tìm thấy cảnh.'},detail?200:404);}
  if(/^\/api\/studio\/upload\/(?:D\d{3}|S\d{2}E\d{2})$/.test(route)){const pack=uploadPackage(route.split('/').at(-1));return json(res,pack||{error:'Tập này chưa có bộ nội dung đăng.'},pack?200:404);}
  if(route==='/pilot'){res.writeHead(302,{Location:'http://127.0.0.1:4318/'});return res.end();}
  if(['/runtime.js','/runtime.css','/channels.js','/channels.css','/competitors.js'].includes(route))return file(req,res,path.join(root,'public',route.slice(1)));
  if(['/', '/native','/native.js','/native.css','/studio.js','/studio.css','/muse.js','/muse-accounts.js','/muse.css','/lab.js'].includes(route))return file(req,res,path.join(root,'public',['/','/native'].includes(route)?'native.html':route.slice(1)));
  if(/^\/production\/backend-preflight\/api-20261116-v[12]\/preflight\.mp4$/.test(route))return file(req,res,path.join(dataRoot,route.slice(1)));
  if(route.startsWith('/production/visual-lab/')){
   const target=path.resolve(dataRoot,decodeURIComponent(route.slice(1))),relative=path.relative(path.join(production,'visual-lab'),target);
   if(relative.startsWith('..')||path.isAbsolute(relative)||!['.mp4','.png','.jpg','.jpeg','.html','.js','.css','.json','.wav','.srt','.vtt'].includes(path.extname(target).toLowerCase()))return json(res,{error:'Tệp mẫu không hợp lệ.'},403);
   return file(req,res,target);
  }
  // Explicit authoring preview assets. Do not expose arbitrary episode JSON or scripts.
  if(/^\/production\/episodes\/D\d{3}\/(?:[\w-]+\/)+delivery\/(?:description-en\.txt|title-en\.txt|chapters\.txt|YOUTUBE_UPLOAD\.md|rights-and-sources\.json)$/.test(route))return file(req,res,path.join(dataRoot,route.slice(1)));
  if(/^\/production\/episodes\/(?:D003\/hybrid-full-v4|D004\/(?:full-v1|full-v3\/upload-ab))\/delivery\/(?:description-en\.txt|title-en\.txt|chapters\.txt|YOUTUBE_UPLOAD\.md|rights-and-sources\.json|manifest\.json|metadata\.json)$/.test(route))return file(req,res,path.join(dataRoot,route.slice(1)));
  if(/^\/production\/episodes\/D003\/hybrid-full-v4\/(?:state|draw|whale|world|creatures|cameras|mechanism|matrix|diagrams|ui|broll|main)\.js$/.test(route)||/^\/production\/episodes\/D003\/hybrid-full-v4\/(?:timing|muse\/catalog)\.json$/.test(route))return file(req,res,path.join(dataRoot,route.slice(1)));
  if(/^\/production\/episodes\/D003\/hybrid-proof-v3\/(?:state|cameras|world|osedax|environment|ui|broll|main)\.js$/.test(route)||route==='/production/episodes/D003/hybrid-proof-v3/captions.json')return file(req,res,path.join(dataRoot,route.slice(1)));
  if(/^\/production\/episodes\/D003\/reel-v1\/(?:state|draw|whale|world|creatures|cameras|mechanism|diagrams|ui|main)\.js$/.test(route)||route==='/production/episodes/D003/reel-v1/timing.json'||/^\/production\/episodes\/D003\/audio\/reel-v[12]\/mix\.wav$/.test(route))return file(req,res,path.join(dataRoot,route.slice(1)));
  if(/^\/production\/episodes\/D003\/hybrid-proof-v2\/(?:state|cameras|world|osedax|captions|ui|broll|main)\.js$/.test(route)||route==='/production/episodes/D003/hybrid-proof-v2/captions.json')return file(req,res,path.join(dataRoot,route.slice(1)));
  if(route.startsWith('/production/episodes/')){
   const target=path.resolve(dataRoot,decodeURIComponent(route.slice(1))),relative=path.relative(path.join(production,'episodes'),target);
   if(relative.startsWith('..')||path.isAbsolute(relative)||!['.mp4','.png','.jpg','.jpeg','.srt','.html','.vtt'].includes(path.extname(target)))return json(res,{error:'Tệp xem không hợp lệ.'},403);
   return file(req,res,target);
  }
  return json(res,{error:'Không tìm thấy.'},404);
 }catch(error){if(!res.headersSent)json(res,{error:error.message},error.status||400);else res.destroy();}
});
const bindHost=process.env.ABYSS_BIND_HOST||(role==='standalone'?'127.0.0.1':'0.0.0.0');
const browserReaper=startBrowserReaper({getActiveProfiles:()=>activeChannelProfiles,logger:msg=>console.log(msg)});
try{const refreshed=syncInstalledProxyWorkers();if(refreshed)console.log(`[profile-proxy] Updated ${refreshed} installed proxy worker(s) to adaptive sleep mode.`);}catch{}
async function gracefulBrowserCleanup(){
 browserReaper.stop();
 await Promise.allSettled([
  closeAllProfileRelays(),
  closeAllChannelBridges(),
  reapAbyssBrowsers({forceAll:false,includeStale:true,activeProfiles:activeChannelProfiles}),
 ]);
}
for(const sig of ['SIGINT','SIGTERM']){
 process.once(sig,()=>{gracefulBrowserCleanup().finally(()=>process.exit(0));});
}
server.listen(Number(process.env.NATIVE_STUDIO_PORT||4320),bindHost,()=>{
 const url='http://127.0.0.1:'+server.address().port;
 studioBus.startWatchers();
 if(server.address().port===4320){
  let releaseVersion='';try{releaseVersion=JSON.parse(fs.readFileSync(path.join(root,'desktop/release.json'),'utf8')).version||'';}catch{}
  let serverMtimeMs=0;try{serverMtimeMs=Math.round(fs.statSync(path.join(root,'native-server.js')).mtimeMs);}catch{}
  fs.mkdirSync(data,{recursive:true});
  fs.writeFileSync(path.join(data,'native-app-runtime.json'),JSON.stringify({pid:process.pid,url,role,bind:bindHost,version:releaseVersion,serverMtimeMs,at:new Date().toISOString()}));
 }
 console.log(`Abyss native production (${role}): ${url} [bind=${bindHost}]`);
});
