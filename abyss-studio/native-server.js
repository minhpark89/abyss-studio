/* Native production board runs independently of the sealed legacy pilot store. */
import http from 'node:http';
import {channelMonitor,monitorWorkspaces,refreshChannel,linkMonitorChannel,saveChannelWorkplan} from './lib/channel-monitor.js';
import {chromeSettings,saveChrome,openChrome,savePcProxy,preparePcExtension,pcNetwork,studioLaunchStatus} from './lib/channel-chrome.js';
import {authorizeProfile,reportProfile} from './lib/profile-proxy.js';
import {dailyReport, youtubeAction, youtubeStatus} from './lib/youtube-dashboard.js';
import {renderFile} from './lib/render-file.js';
import {pathToFileURL} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import {root,data} from './lib/config.js';
import {publishedMedia} from './lib/published-media.js';
import {nativeSnapshot,linkProfile,selectProfile,openNativeProfile,prepareExtension} from './lib/native-profiles.js';
import {prepareNativeAttempt,runNativeBatch,reconcileNativeJob,startNativeWorker,openRecordedThread} from './lib/native-jobs.js';
import {studioSnapshot,events,backendReport,jobDetail,uploadPackage,exportJobsCSV,researchMarkdown} from './lib/studio-api.js';
import {gatewayStatus} from './lib/muse-gateway.js';
import {museJobs,proxyMedia} from './lib/muse-api-jobs.js';
import {apiJSON} from './lib/muse-api-client.js';
import {addMuseAccount,manageMuseAccount,setVideoRouting} from './lib/muse-accounts.js';
import {channelBoard} from './lib/channel-board.js';
import {fieldnotes, recordMetrics, updateFeed} from './lib/fieldnotes.js';
import {productionIndex} from './lib/production-index.js';
import {runtimeSnapshot} from './lib/runtime-monitor.js';

const mime={'.svg':'image/svg+xml','.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.wav':'audio/wav','.mp4':'video/mp4','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.srt':'text/plain; charset=utf-8','.vtt':'text/vtt; charset=utf-8'};
const json=(res,value,code=200)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
function file(req,res,target){
 if(!fs.existsSync(target))return json(res,{error:'Tệp chưa có.'},404);
 const stat=fs.statSync(target),headers={'Content-Type':mime[path.extname(target)]||'application/octet-stream','Cache-Control':'no-cache','Accept-Ranges':'bytes'};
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
 const playable=['hook_preview','full_episode'].includes(review?.kind)&&build?.review_page&&fs.existsSync(path.join(root,build.review_page));
 return {...board,workspaces:monitorWorkspaces(),review:playable?{kind:review.kind,title:ep.id+' · '+ep.title,url:'/'+build.review_page,poster:'/'+review.thumbnail}:null};
}
const factoryDashboard=()=>import(pathToFileURL(path.resolve(root,'../codex-video-factory/core/dashboard_4320/route.mjs')).href);
const server=http.createServer(async(req,res)=>{
 try{
  const host=req.headers.host||'';if(!/^(127\.0\.0\.1|localhost):\d+$/.test(host))return json(res,{error:'Chỉ truy cập cục bộ.'},403);
  const route=new URL(req.url,'http://'+host).pathname;
  const companion=host==='127.0.0.1:4321' && ['http://127.0.0.1:4320','http://localhost:4320'].includes(req.headers.origin) &&
    ['/channel-chrome.js','/api/studio/channel-chrome','/api/studio/channel-chrome/open','/api/studio/channel-chrome/profile','/api/studio/channel-chrome/extension','/api/studio/youtube','/api/studio/youtube/report'].includes(route);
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
   if(req.headers['x-abyss-client']!=='1'||(req.headers.origin&&req.headers.origin!=='http://'+host&&!companion))return json(res,{error:'Yêu cầu không hợp lệ.'},403);
   let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>(route==='/api/studio/muse/drafts'?12*1024*1024:20000))throw Error('Nội dung quá dài.');}
   let input;
   try{input=JSON.parse(raw||'{}');}catch{return json(res,{error:'Nội dung JSON không hợp lệ.'},400);}
   if(route==='/api/studio/control-room/workplan')return json(res,saveChannelWorkplan(input));
   if(route==='/api/studio/channel-chrome')return json(res,saveChrome(input));
   if(route==='/api/studio/channel-chrome/profile')return json(res,savePcProxy(input));
   if(route==='/api/studio/channel-chrome/extension')return json(res,preparePcExtension(input.profile,server.address().port));
   if(route==='/api/studio/channel-chrome/open')return json(res,await openChrome(input,server.address().port));
   if(route==='/api/studio/control-room/published-media')return json(res,await publishedMedia(input));
   if(route==='/api/studio/control-room/link')return json(res,linkMonitorChannel(input.channel,input.youtube,input.expected));
   if(route==='/api/studio/control-room/sync')return json(res,await refreshChannel(input.channel));
   if(route==='/api/studio/youtube')return json(res,await youtubeAction(input.action,input));
   if(route==='/api/studio/render-file')return json(res,await renderFile(input));
   if(route==='/api/studio/fieldnotes/metrics')return json(res,recordMetrics(input));
   if(route==='/api/studio/fieldnotes/feed'){await updateFeed(true);return json(res,fieldnotes());}
   if(route==='/api/registry/update'){
    const {updateRegistry}=await factoryDashboard();
    return json(res,updateRegistry(input));
   }
   if(route==='/api/studio/channels')return json(res,boardView(channelBoard.mutate(input.action,input)));
   if(route==='/api/studio/muse/accounts')return json(res,await addMuseAccount(input),201);
   if(/^\/api\/studio\/muse\/account-(session|rename|delete|check)$/.test(route))return json(res,await manageMuseAccount(route.split('/').at(-1),input));
   if(route==='/api/studio/muse/video-routing')return json(res,await setVideoRouting(input));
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
   return file(req,res,path.join(root,'outputs/fieldnotes-operations/Abyss-Fieldnotes.xlsx'));
  }
  if(route==='/api/studio/youtube' || route==='/api/studio/youtube/report'){
   const params=new URL(req.url,'http://'+host).searchParams,channel=params.get('channel') ?? undefined;
   return json(res,route.endsWith('/report')?dailyReport(params.get('day') || 'latest',channel):youtubeStatus(channel));
  }
  if(route==='/api/studio/control-room'){
   const params=new URL(req.url,'http://'+host).searchParams;
   return json(res,await channelMonitor(params.get('channel'),params.get('day')));
  }
  if(route==='/api/studio/channel-chrome')return json(res,chromeSettings(new URL(req.url,'http://'+host).searchParams.get('channel')));
  if(route==='/api/studio/channel-chrome/launch-status')return json(res,studioLaunchStatus(new URL(req.url,'http://'+host).searchParams));
  if(route==='/chrome-studio'){
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
    return file(req,res,path.join(root,'public/chrome-studio.html'));
  }
  if(route==='/chrome-studio.js')return file(req,res,path.join(root,'public/chrome-studio.js'));
  if(route==='/channel-chrome.js')return file(req,res,path.join(root,'public/channel-chrome.js'));
  if(/^\/production\/channels\/[a-z0-9-]+\/day-count\/season-\d{2}\/episode-\d{2}\/proposal\.html$/.test(route))
    return file(req,res,path.join(root,route.slice(1)));
  if(['/control-room','/control-room/'].includes(route))return file(req,res,path.join(root,'public/control-room.html'));
  if(['/control-room.css','/control-room.js','/daily-plan.js','/published-media-ui.js','/app-controls.css','/ui-icons.svg'].includes(route))return file(req,res,path.join(root,'public',route.slice(1)));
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
  if(route==='/api/studio/runtime')return json(res,await runtimeSnapshot());
  if(route==='/api/studio/backends')return json(res,backendReport());
  if(route==='/api/studio/gateway')return json(res,await gatewayStatus());
  if(route==='/api/studio/muse/account-session'||route==='/api/studio/muse/account-management')return json(res,{available:true});
  if(route==='/api/studio/muse')return json(res,await museJobs.snapshot());
  if(/^\/api\/studio\/muse\/receipts\/[0-9a-f-]{36}$/.test(route))return json(res,museJobs.receipt(route.split('/').at(-1)));
  if(/^\/api\/studio\/muse\/media\/task_[a-f0-9]+$/.test(route))return await proxyMedia(req,res,route.split('/').at(-1));
  if(route==='/api/studio/research'){res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});return res.end(researchMarkdown());}
  if(route==='/api/studio/visual-research'){res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});return res.end(fs.readFileSync(path.join(root,'production/FACEBOOK_2D_ANALYSIS_20261116.md'),'utf8'));}
  if(route==='/api/studio/jobs.csv'){res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="abyss-jobs.csv"'});return res.end(exportJobsCSV());}
  if(/^\/api\/studio\/jobs\/[a-f0-9]{24}$/.test(route)){const detail=jobDetail(route.split('/').at(-1));return json(res,detail||{error:'Không tìm thấy cảnh.'},detail?200:404);}
  if(/^\/api\/studio\/upload\/(?:D\d{3}|S\d{2}E\d{2})$/.test(route)){const pack=uploadPackage(route.split('/').at(-1));return json(res,pack||{error:'Tập này chưa có bộ nội dung đăng.'},pack?200:404);}
  if(route==='/pilot'){res.writeHead(302,{Location:'http://127.0.0.1:4318/'});return res.end();}
  if(['/runtime.js','/runtime.css','/channels.js','/channels.css','/competitors.js'].includes(route))return file(req,res,path.join(root,'public',route.slice(1)));
  if(['/', '/native','/native.js','/native.css','/studio.js','/studio.css','/muse.js','/muse-accounts.js','/muse.css','/lab.js'].includes(route))return file(req,res,path.join(root,'public',['/','/native'].includes(route)?'native.html':route.slice(1)));
  if(/^\/production\/backend-preflight\/api-20261116-v[12]\/preflight\.mp4$/.test(route))return file(req,res,path.join(root,route.slice(1)));
  if(route.startsWith('/production/visual-lab/')){
   const target=path.resolve(root,decodeURIComponent(route.slice(1))),relative=path.relative(path.join(root,'production/visual-lab'),target);
   if(relative.startsWith('..')||path.isAbsolute(relative)||!['.mp4','.png','.jpg','.html','.js','.css','.json','.wav'].includes(path.extname(target)))return json(res,{error:'Tệp mẫu không hợp lệ.'},403);
   return file(req,res,target);
  }
  // Explicit authoring preview assets. Do not expose arbitrary episode JSON or scripts.
  if(/^\/production\/episodes\/D\d{3}\/(?:[\w-]+\/)+delivery\/(?:description-en\.txt|title-en\.txt|chapters\.txt|YOUTUBE_UPLOAD\.md|rights-and-sources\.json)$/.test(route))return file(req,res,path.join(root,route.slice(1)));
  if(/^\/production\/episodes\/(?:D003\/hybrid-full-v4|D004\/(?:full-v1|full-v3\/upload-ab))\/delivery\/(?:description-en\.txt|title-en\.txt|chapters\.txt|YOUTUBE_UPLOAD\.md|rights-and-sources\.json|manifest\.json|metadata\.json)$/.test(route))return file(req,res,path.join(root,route.slice(1)));
  if(/^\/production\/episodes\/D003\/hybrid-full-v4\/(?:state|draw|whale|world|creatures|cameras|mechanism|matrix|diagrams|ui|broll|main)\.js$/.test(route)||/^\/production\/episodes\/D003\/hybrid-full-v4\/(?:timing|muse\/catalog)\.json$/.test(route))return file(req,res,path.join(root,route.slice(1)));
  if(/^\/production\/episodes\/D003\/hybrid-proof-v3\/(?:state|cameras|world|osedax|environment|ui|broll|main)\.js$/.test(route)||route==='/production/episodes/D003/hybrid-proof-v3/captions.json')return file(req,res,path.join(root,route.slice(1)));
  if(/^\/production\/episodes\/D003\/reel-v1\/(?:state|draw|whale|world|creatures|cameras|mechanism|diagrams|ui|main)\.js$/.test(route)||route==='/production/episodes/D003/reel-v1/timing.json'||/^\/production\/episodes\/D003\/audio\/reel-v[12]\/mix\.wav$/.test(route))return file(req,res,path.join(root,route.slice(1)));
  if(/^\/production\/episodes\/D003\/hybrid-proof-v2\/(?:state|cameras|world|osedax|captions|ui|broll|main)\.js$/.test(route)||route==='/production/episodes/D003/hybrid-proof-v2/captions.json')return file(req,res,path.join(root,route.slice(1)));
  if(route.startsWith('/production/episodes/')){
   const target=path.resolve(root,decodeURIComponent(route.slice(1))),relative=path.relative(path.join(root,'production/episodes'),target);
   if(relative.startsWith('..')||path.isAbsolute(relative)||!['.mp4','.png','.jpg','.jpeg','.srt','.html','.vtt'].includes(path.extname(target)))return json(res,{error:'Tệp xem không hợp lệ.'},403);
   return file(req,res,target);
  }
  return json(res,{error:'Không tìm thấy.'},404);
 }catch(error){if(!res.headersSent)json(res,{error:error.message},error.status||400);else res.destroy();}
});
server.listen(Number(process.env.NATIVE_STUDIO_PORT||4320),'127.0.0.1',()=>{
 const url='http://127.0.0.1:'+server.address().port;
 if(server.address().port===4320)fs.writeFileSync(path.join(data,'native-app-runtime.json'),JSON.stringify({pid:process.pid,url,at:new Date().toISOString()}));
 console.log('Abyss native production: '+url);
});
