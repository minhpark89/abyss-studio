import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {root,dataRoot,data,production} from './config.js';
import {fieldnotesSeries, readProductionJSON as read} from './production-index.js';
import {dailyReport,youtubeStatus} from './youtube-dashboard.js';
import {channelBoard} from './channel-board.js';
import {channelManager} from './channel-manager.js';
import {fieldnotesPlan} from './fieldnotes-plan.js';
import {episodeProjects,videoResults,workplans} from './channel-workplan.js';
import {publicLibrary} from './published-media.js';

const run=promisify(execFile);
const primary='UC0HHGW2X_MPmuB8CQ_HzV_Q';
const pending=new Map(), attempts=new Map();
let schedulerAt=0;
const local=file=>typeof file==='string' && /^production\/(?:episodes|visual-lab)\/[\w/-]+\.(html|jpg|png|jpeg)$/.test(file) && fs.existsSync(path.join(dataRoot,file)) ? '/'+file:null;

const linkFile=path.join(data,'channel-links.json');
function profiles({includeArchived=false}={}){
  const resolved=channelManager.resolveAllChannels({includeArchived});
  return includeArchived?resolved.list:resolved.active;
}
function select(id){
  const resolved=channelManager.resolveAllChannels({includeArchived:true});
  const active=resolved.active;
  const wanted=id || (active.find(c=>c.id==='abyss-fieldnotes')?.id || active[0]?.id || 'abyss-fieldnotes');
  const selected=active.find(c=>c.id===wanted) || resolved.archived.find(c=>c.id===wanted);
  if(!selected)throw Object.assign(Error('Không tìm thấy kênh.'),{status:404});
  return {list:active,archived:resolved.archived,unboundYoutube:resolved.unboundYoutube,selected};
}
export function monitorWorkspaces({includeArchived=false}={}){
  return profiles({includeArchived}).map(c=>({
    id:c.id,
    slug:c.slug,
    title:c.title,
    localName:c.localName,
    youtubeTitle:c.youtubeTitle,
    youtubeHandle:c.youtubeHandle,
    nameSource:c.nameSource,
    yt:c.yt || null,
    authorized:c.authorized,
    boardId:c.boardId || null,
    assignedNode:c.assignedNode,
    color:c.color,
    niche:c.niche,
    archived:c.archived,
    archivedAt:c.archivedAt,
    schedule:c.schedule,
    scheduleSummary:c.scheduleSummary,
    readiness:c.readiness,
    studioUrl:c.studioUrl,
    checkpoint:c.cp ? {episode:c.cp.episode,title:c.cp.title,next:c.cp.next,status:c.cp.status} : null,
  }));
}
export function monitorIdentities(){
  return profiles().map(c=>({id:c.id,slug:c.slug,title:c.title,localName:c.localName,yt:c.yt || null}));
}
export function linkMonitorChannel(id,yt,expected){
  const {list,selected}=select(id);
  if(!selected.boardId && !selected.cp || selected.fixed || selected.id===selected.yt)throw Object.assign(Error('Kênh đã có liên kết cố định.'),{status:409});
  if(expected!==undefined && (selected.yt||null)!==expected && selected.yt!==yt)
    throw Object.assign(Error('Liên kết YouTube của kênh vừa thay đổi. Tải lại để xem tài khoản hiện tại.'),{status:409});
  const ytChannels=youtubeStatus().channels;
  if(yt && (!ytChannels.some(c=>c.id===yt && c.authorized) || list.some(c=>c.id!==id && c.id!==yt && c.yt===yt)))throw Object.assign(Error('Tài khoản chưa cấp quyền hoặc đã gắn với kênh khác.'),{status:409});
  const links={...read(linkFile,{})};
  if(yt)links[id]=yt;else delete links[id];
  const tmp=linkFile+'.'+randomUUID()+'.tmp';
  try{fs.writeFileSync(tmp,JSON.stringify(links,null,2),{flag:'wx'});fs.renameSync(tmp,linkFile);}finally{fs.rmSync(tmp,{force:true});}
  // Persist synced YouTube title/handle in Channel Manager v2 registry & board immediately
  try{
    channelManager.updateChannel(id,{youtubeId:yt || ''});
  }catch{}
  return {ok:true};
}
let schedulerCache = {rows: [], at: null, loading: true};
let schedulerInFlight = null;
function refreshSchedulerAsync(){
  if(schedulerInFlight)return schedulerInFlight;
  schedulerAt=Date.now();
  const script="$rows=foreach($n in @('Abyss Channel Monitor','Abyss Fieldnotes Daily Analytics')){ $task=Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue; if($task){ $i=$task|Get-ScheduledTaskInfo; [PSCustomObject]@{name=$n;state=$task.State.ToString();next=if($i.NextRunTime.Year -gt 2000){$i.NextRunTime.ToUniversalTime().ToString('o')};last=if($i.LastRunTime.Year -gt 2000){$i.LastRunTime.ToUniversalTime().ToString('o')};result=$i.LastTaskResult} } }; ConvertTo-Json -InputObject @($rows) -Compress";
  schedulerInFlight=run('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:12000})
    .then(({stdout})=>{
      const parsed = stdout.trim() ? JSON.parse(stdout.trim()) : [];
      schedulerCache={rows:Array.isArray(parsed)?parsed:[parsed],at:new Date().toISOString()};
      return schedulerCache;
    },()=>{
      schedulerCache={rows:schedulerCache.rows||[],at:schedulerCache.at,error:'Chưa đọc được Windows Task Scheduler.'};
      return schedulerCache;
    })
    .finally(()=>{schedulerInFlight=null;});
  return schedulerInFlight;
}
function scheduler(){
  if(!schedulerAt || Date.now()-schedulerAt>60000){
    refreshSchedulerAsync().catch(()=>{});
  }
  return schedulerCache;
}
export async function refreshChannel(id){
  const {selected:c}=select(id);
  if(!c.yt)throw Object.assign(Error('Kênh chưa liên kết YouTube.'),{status:409});
  if(pending.has(c.yt))return pending.get(c.yt);
  if(Date.now()-(attempts.get(c.yt)||0)<60000)throw Object.assign(Error('Vừa đồng bộ kênh. Vui lòng thử sau một phút.'),{status:429});
  attempts.set(c.yt,Date.now());
  const p=run('python',['-X','utf8',path.join(root,'scripts/channel_observer.py'),c.yt],{windowsHide:true,timeout:180000})
    .then(()=>({ok:true}),()=>{throw Error('Lần đồng bộ gặp lỗi. Kiểm tra nguồn và mốc đọc gần nhất.');}).finally(()=>pending.delete(c.yt));
  pending.set(c.yt,p);return p;
}
function observed(c){
  if(!c.yt)return {};
  const obs=read(path.join(data,'channel-observations',c.yt+'.json'),{});
  if(obs.channel===c.yt && (obs.source!=='api' || c.authorized))return obs;
  return {};
}
function referenceId(ep){
  const p=ep.publication || {};
  return p.video_id || /^https:\/\/(?:www\.)?youtube\.com\/watch\?v=([\w-]{11})(?:&|$)/.exec(p.url || '')?.[1];
}
function combine(episodes,obs){
  const rows=(obs.videos||[]).map(v=>({...v,source:v.publicPage?'watch':obs.source,at:v.seen||obs.at}));
  const byId=new Map(rows.map(v=>[v.id,v]));
  const idOwners=new Set(episodes.map(referenceId).filter(Boolean));
  const normalize=t=>String(t||'').normalize('NFKC').trim().toLowerCase();
  const remaining=episodes.filter(ep=>!referenceId(ep));
  for(const ep of episodes){
    const key=referenceId(ep) || Object.keys(obs.tracking||{}).find(k=>obs.tracking[k].episode===ep.id),title=normalize(ep.title);
    let v=key && byId.get(key);
    if(!key && remaining.filter(e=>normalize(e.title)===title).length===1){
      const candidates=rows.filter(r=>!idOwners.has(r.id) && normalize(r.title)===title);
      if(candidates.length===1)v=candidates[0];
    }
    const build=ep.active_build || {},thumb=build.thumbnails?.[0];
    const manifest=build.delivery_manifest?.path;
    const releaseTitle=typeof manifest==='string' && /^production\/episodes\/[\w/-]+\/manifest\.json$/.test(manifest)?read(path.join(dataRoot,manifest))?.title:null;
    if(!v){
      if(!build.version && !ep.publication?.url && ep.publication?.status!=='owner_reported_scheduled')continue;
      v={title:releaseTitle || ep.title,status:ep.publication?.status==='owner_reported_scheduled'?'ownerScheduled':'local',
        at:ep.publication?.reported_at || ep.preparedAt,source:'checkpoint',views:null};
      rows.push(v);
    }
    v.episode=ep.id;v.review=local(build.review_page);
    if(ep.label)v.label=ep.label;
    if(build.upload_package)v.posting='/fieldnotes?episode='+encodeURIComponent(ep.id);
    v.art=local(typeof thumb==='string'?thumb:thumb?.path) || local(ep.review_edit?.thumbnail);
  }
  return rows;
}
export function saveChannelWorkplan(input){
  if(typeof input.channel!=='string' || !input.channel)throw Object.assign(Error('Chọn kênh trước khi lưu kế hoạch.'),{status:400});
  const {selected}=select(input.channel);
  const episodes=selected.id==='abyss-fieldnotes'?[...read(path.join(production,'state.json')).episodes,...fieldnotesSeries()]:[];
  return workplans.save(selected.id,episodeProjects(selected.cp,episodes),input);
}
export async function channelMonitor(id,planDay){
  const {list,archived,unboundYoutube,selected:c}=select(id),cp=c.cp;
  const report=c.yt?dailyReport('latest',c.yt):null;
  const primaryChannel=c.yt===primary;
  const state=primaryChannel?read(path.join(production,'state.json')):null;
  const obs=publicLibrary(c,observed(c));
  const episodes=state?[...state.episodes,...fieldnotesSeries()]:[];
  const current=episodes.find(ep=>ep.id===cp?.episode);
  const rows=combine(episodes,obs);
  if(cp && !state && cp.master){
    const matches=rows.filter(v=>v.title===cp.title && v.status==='public');
    if(matches.length===1)matches[0].episode=cp.episode;
    else if(!rows.some(v=>v.episode===cp.episode))rows.push({episode:cp.episode,title:cp.title,status:'local',source:'checkpoint',views:null,review:local(Object.values(cp.links||{}).find(p=>p.startsWith('production/episodes/'+cp.episode+'/') && p.endsWith('/review.html')))});
  }
  const board=channelBoard.read(), boardId=c.boardId;
  const tasks=board.tasks.filter(t=>t.channelId===boardId).map(({title,stage,updatedAt})=>({title,stage,updatedAt})).sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const build=current?.active_build,links=Object.values(cp?.links||{}).filter(p=>p.startsWith('production/episodes/'+cp.episode+'/'));
  const currentVideo=rows.find(v=>v.episode===cp?.episode);
  const latest=c.authorized && report?.channelId===c.yt?report?.analytics:null;
  const ytAccounts=youtubeStatus().channels;
  return {
    now:new Date().toISOString(),
    channels:list.map(item=>({
      id:item.id,
      slug:item.slug,
      title:item.title,
      localName:item.localName,
      youtubeTitle:item.youtubeTitle,
      youtubeHandle:item.youtubeHandle,
      nameSource:item.nameSource,
      yt:item.yt || null,
      authorized:item.authorized,
      boardId:item.boardId || null,
      assignedNode:item.assignedNode,
      scheduleSummary:item.scheduleSummary,
      readiness:item.readiness,
    })),
    archivedCount:archived.length,
    unboundYoutube,
    channel:{
      id:c.id,
      slug:c.slug,
      title:c.title,
      localName:c.localName,
      youtubeTitle:c.youtubeTitle,
      youtubeHandle:c.youtubeHandle,
      youtubeThumbnail:c.youtubeThumbnail,
      youtubeSyncedAt:c.youtubeSyncedAt,
      nameSource:c.nameSource,
      niche:c.niche || board.channels.find(b=>b.id===boardId)?.niche || '',
      color:c.color,
      assignedNode:c.assignedNode,
      schedule:c.schedule,
      scheduleSummary:c.scheduleSummary,
      readiness:c.readiness,
      archived:c.archived,
      archivedAt:c.archivedAt,
      archivedReason:c.archivedReason,
      yt:c.yt || null,
      authorized:c.authorized,
      fixed:c.fixed,
      canLink:c.canLink,
      studioUrl:c.studioUrl,
      studioUploadUrl:c.studioUploadUrl,
      accounts:ytAccounts.filter(p=>p.authorized && !list.some(other=>other.id!==c.id && other.id!==p.id && other.yt===p.id)).map(({id,title,handle})=>({id,title,handle})),
    },
    observation:{at:obs.at,attempt:obs.attempt,source:obs.source,error:obs.error,reading:pending.has(c.yt)},rows,
    planning:c.id==='abyss-fieldnotes' && c.authorized?fieldnotesPlan(rows,cp,obs,report):null,
    workplan:{...workplans.view(c.id,episodeProjects(cp,c.id==='abyss-fieldnotes'?episodes:[]),planDay),
      results:videoResults(c.authorized && report?.channelId===c.yt?report:null)},
    events:(obs.changes||[]).filter(e=>c.authorized || ['public','archived'].includes(e.status)).slice(-20).reverse().map(e=>({...e,title:rows.find(v=>v.id===e.video)?.title||e.video})),
    milestones:rows.filter(v=>v.id && v.status==='public').map(v=>({id:v.id,title:v.title,episode:v.episode,publishedAt:v.publishedAt,points:obs.tracking?.[v.id]?.milestones||{}})),
    statistics:obs.statistics||{},analytics:latest?{days:latest.days||[],end:latest.end,at:report.analyticsAt}:null,
    checkpoint:cp?{episode:cp.episode,title:currentVideo?.title||cp.title,status:cp.status,publication:cp.publication,date:cp.date,
      release:currentVideo?.status,art:currentVideo?.art,review:local(build?.review_page)||local(links.find(p=>p.endsWith('/review.html'))),
      next:cp.next,queue:cp.queue||[],jobs:cp.jobs||[],checks:Object.entries(current?.checks||{}).map(([key,v])=>({key,status:v.status})),tasks}:null,boardTasks:tasks,
    scheduler:await scheduler(),cadenceResearch:read(path.join(root,'research/niche-cadence-20261124/shortlist.json')),crossResearch:read(path.join(root,'research/niche-cross-category-20261124/shortlist.json')),research:read(path.join(root,'research/niche-radar-20261124/shortlist.json'))
  };
}
