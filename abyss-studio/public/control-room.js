import {mountDailyPlan} from './daily-plan.js';
import {packagedSeries,renderActions,reviewPath,reviewRoomHref} from './render-file.js';
const $=id=>document.getElementById(id);
// An older desktop service can stay online while its channel manager serves the updated module.
async function chromeModule(){
  if(location.port==='4320'){
    const response=await fetch('/api/studio/youtube',{cache:'no-store'});
    if(response.ok && !(await response.json()).linkConsent){
      try{return await import('http://127.0.0.1:4321/channel-chrome.js');}catch{/* The companion can start after the board. */}
    }
  }
  return import('./channel-chrome.js');
}
const {chromeManager,consentLinks,chromeOrigin,getChromeSettings,launchChannelChrome,syncYoutubeAnalytics}=await chromeModule().catch(()=>{
  const unavailable=root=>()=>{const feedback=root.querySelector('[data-consent-status]') || $('chrome-message');
    if(feedback)feedback.textContent='Chưa kết nối được dịch vụ hồ sơ Chrome. Mở lại app để nạp bản mới.';};
  return {chromeManager:unavailable,consentLinks:unavailable,chromeOrigin:location.origin,syncYoutubeAnalytics:async()=>{throw Error('Chưa kết nối được dịch vụ YouTube.');}};
});
const manageChrome=chromeManager($('chrome'));
const {mountFleetPanel}=await import('./fleet-panel.js').catch(()=>({
  mountFleetPanel:root=>({refresh:()=>{const el=root?.querySelector('#fleet-feedback');if(el)el.textContent='Dịch vụ nền đang chạy bản trước. Khởi động lại Abyss Studio để nạp bảng Đội máy (Fleet).';}})
}));
const {mountRadarAutopilot}=await import('./radar-autopilot.js').catch(()=>({
  mountRadarAutopilot:()=>({refreshPortfolio:()=>{},refreshDailyRadar:()=>{},refreshWorkflowStudio:()=>{},refreshAnalyticsGrowth:()=>{}})
}));
const {mountChannelManagerUI}=await import('./channel-manager-ui.js').catch(()=>({
  mountChannelManagerUI:()=>({
    openCreateModal:()=>{},openEditModal:()=>{},openRetireModal:()=>{},
    syncYoutubeNames:async()=>{},restoreChannel:async()=>{},bindYoutubeToWorkspace:async()=>{}
  })
}));
const {mountCommandPalette}=await import('./command-palette.js').catch(()=>({mountCommandPalette:()=>({open:()=>{}})}));
const {mountInboxAndReview}=await import('./inbox-review.js').catch(()=>({mountInboxAndReview:()=>({refreshInbox:()=>{},refreshReview:()=>{}})}));
const {mountObservability}=await import('./observability.js').catch(()=>({mountObservability:()=>({refreshFleetObservability:()=>{},refreshSceneDag:()=>{},refreshDrawer:()=>{},toggleDrawer:()=>{}})}));
const {mountPostingHub}=await import('./posting-hub.js').catch(()=>({mountPostingHub:null}));
const {onStudioEvent,getSseStatus,morphOptions}=await import('./sse-client.js').catch(()=>({
  onStudioEvent:()=>()=>{},
  getSseStatus:()=>({online:false}),
  morphOptions:(el,items,val)=>{el.innerHTML=items.map(c=>'<option value="'+esc(c.value)+'">'+esc(c.label)+'</option>').join('');el.value=val;},
}));
const googleRecovery=mountGoogleRecovery($('google-recovery'));
const analyticsConsent=consentLinks($('analytics-consent'));
const expiredGrant=error=>/hết hạn|thu hồi|invalid_grant/i.test(error||'');
const canReadAnalytics=d=>!!d?.channel.yt && d.channel.authorized && !expiredGrant(d.observation.error);
const youtubeIdPattern=/^UC[\w-]{22}$/;
const draftKey=slug=>'abyss:analytics:target:'+slug;
const bindingRequests=new Set(),bindingErrors=new Map(),syncRequests=new Set(),syncMessages=new Map();
const checkingTargets=new Set();
const labels={public:'Công khai',scheduled:'YouTube đã lên lịch',ownerScheduled:'Chủ kênh đã lên lịch',private:'Riêng tư',unlisted:'Không công khai',archived:'Đã thấy trên feed',local:'Trong xưởng'};
const steps={C0_brief:'Brief',C1_facts:'Dữ kiện',C2_script:'Kịch bản',C3_storyboard:'Storyboard',C4_preflight:'Kiểm đầu vào',C5_assets:'Tư liệu',C6_edit:'Dựng',C7_qc:'Kiểm phim',C8_delivery:'Bàn giao'};
const pages={chrome:'Chrome & Proxy',fleet:'Đội máy 2 PC',portfolio:'Quản lý đa kênh & Lịch đăng',inbox:'Hộp thư duyệt',review:'Phòng duyệt video',analytics:'Phân tích YouTube',overview:'Tổng quan kênh',library:'Kho video',posting:'Đăng đa nền tảng',pipeline:'Quy trình & Tự động',radar:'Radar chủ đề',plan:'Kế hoạch hằng ngày'};
const globalViews=new Set(['portfolio','fleet','inbox','chrome']);
const systemViews=new Set(['pipeline','radar','plan','chrome','fleet']);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>n===null||n===undefined?'—':new Intl.NumberFormat('vi-VN').format(n);
const date=(t,clock=true)=>t && Number.isFinite(Date.parse(t))?new Intl.DateTimeFormat('vi-VN',{day:'2-digit',month:'2-digit',year:'numeric',...(clock?{hour:'2-digit',minute:'2-digit'}:{})}).format(new Date(t)):'Chưa xác định';
const status=s=>'<span class="badge b-'+esc(s)+'">'+esc(labels[s]||s)+'</span>';
const empty=t=>'<p class="empty">'+esc(t)+'</p>';
const url=v=>v.id && /^[\w-]{11}$/.test(v.id)?'https://www.youtube.com/watch?v='+v.id:v.review || v.posting;
function a(href,title,cls=''){
  if(/^#posting\/(?:[A-Z]+\d+|S\d{2}E\d{2})$/.test(href))return '<a class="'+cls+'" href="'+href+'">'+esc(title)+'</a>';
  if(!href || !(/^(?:https:\/\/www\.youtube\.com\/|\/production\/(?:episodes|visual-lab)\/)/.test(href) || /^\/fieldnotes\?episode=(?:D\d{3}|S\d{2}E\d{2})$/.test(href)))return esc(title);
  return '<a class="'+cls+'" href="'+esc(reviewRoomHref(href,channel))+'"'+(href.startsWith('https:')?' target="_blank" rel="noopener noreferrer"':'')+'>'+esc(title)+'</a>';
}
const thumb=(src,alt='')=>src?'<img class="art" loading="lazy" alt="'+esc(alt)+'" src="'+esc(src)+'">':'<span class="art" aria-hidden="true"><svg class="ui-icon"><use href="/ui-icons.svg#film"></use></svg></span>';
const meta=t=>'<small class="meta">'+esc(t)+'</small>';
let doc=null,version='',requestId=0,channel=new URLSearchParams(location.search).get('channel')||sessionStorage.getItem('abyss:monitor:channel')||'abyss-fieldnotes';
const fleetPanel=mountFleetPanel($('fleet'));
let radarAutopilot;
const channelMgrUI=mountChannelManagerUI({
  onChanged:async(nextActiveChannel=null,retiredId=null)=>{
    if(retiredId && channel===retiredId && nextActiveChannel){
      channel=nextActiveChannel;
      history.replaceState(null,'','?channel='+encodeURIComponent(channel)+location.hash);
    }
    await load(true);
    if(page==='portfolio')radarAutopilot?.refreshPortfolio();
  },
  onSwitchChannel:slug=>{
    if(slug && slug!==channel){
      channel=slug;
      history.replaceState(null,'','?channel='+encodeURIComponent(channel)+location.hash);
      load(true);
    }
  },
  onNotify:(msg,isErr=false)=>{
    const pf=$('portfolio-feedback');
    if(pf && page==='portfolio'){pf.textContent=msg||'';pf.classList.toggle('is-error',Boolean(isErr&&msg));}
    else notice(msg||'');
  },
});
radarAutopilot=mountRadarAutopilot({
  getChannel:()=>channel,
  getActiveChannels:()=>doc?.channels||[],
  channelManagerUI:channelMgrUI,
  switchChannel:(slug,viewHash='overview')=>{
    if(slug && slug!==channel){
      if([...$('channel').options].some(o=>o.value===slug)){
        $('channel').value=slug;
        $('channel').dispatchEvent(new Event('change'));
      }else{
        channel=slug;
        history.replaceState(null,'','?channel='+encodeURIComponent(channel)+'#'+viewHash);
        load(true);
      }
    }
    location.hash=viewHash;
  },
});
const observability=mountObservability({getChannel:()=>channel});
const inboxReview=mountInboxAndReview({
  getChannel:()=>channel,
  onNavigate:view=>{location.hash=view;},
  onSelectChannel:slug=>{
    if(slug && slug!==channel){$('channel').value=slug;$('channel').dispatchEvent(new Event('change'));}
  },
});
mountCommandPalette({
  getChannels:()=>doc?.channels||[],
  onSelectChannel:slug=>{
    if(slug && slug!==channel){$('channel').value=slug;$('channel').dispatchEvent(new Event('change'));}
  },
  onNavigate:view=>{location.hash=view;},
  onToggleDrawer:()=>observability.toggleDrawer(),
});
for(const link of document.querySelectorAll('[data-board-link]'))link.href='/?workspace='+encodeURIComponent(channel)+'#channels';
const planDownload='/api/studio/fieldnotes/operations.xlsx';
let planFileUrl=planDownload,compatibilityReport=null;
let page=Object.hasOwn(pages,location.hash.slice(1))?location.hash.slice(1):'overview';
let planDay='';
const workplan=mountDailyPlan({
  reload:()=>load(true),
  changeDay:async day=>{
    planDay=day;
    const currentChannel=channel;
    $('workplan').inert=true;
    try{await load(true);}finally{if(channel===currentChannel)$('workplan').inert=false;}
  }
});
const statusRank={public:0,scheduled:1,ownerScheduled:1,unlisted:2,local:3,archived:4,private:5};
const getRows=()=>[...doc.rows].sort((a,b)=>{
  const rank=(statusRank[a.status]??4)-(statusRank[b.status]??4);
  if(rank)return rank;
  return String(b.scheduledAt||b.publishedAt||b.at||'').localeCompare(String(a.scheduledAt||a.publishedAt||a.at||''));
});
function list(rows){
  return rows.map(v=>{
    const href=url(v),publicArt=v.status==='public' && /^[\w-]{11}$/.test(v.id||'')?'https://i.ytimg.com/vi/'+v.id+'/mqdefault.jpg':null;
    const img=publicArt || v.art;
    const stamp=v.publishedAt||v.scheduledAt||v.at;
    const detail=[v.label || v.episode, v.scheduledAt?'Lịch YouTube '+date(v.scheduledAt):stamp?date(stamp,false):null,
      v.publicPage?'Lượt xem trên YouTube · '+date(v.at):null,v.localArchived?'Đã dọn MP4 · '+date(v.localArchived):null].filter(Boolean).join(' · ');
    const studio=/^[\w-]{11}$/.test(v.id||'')?'<a class="text-link" target="_blank" rel="noopener" href="https://studio.youtube.com/video/'+v.id+'/analytics/tab-overview/period-default">YouTube Studio ↗</a>':'';
    const storage=page==='library' && v.status==='public' && v.episode && !v.localArchived?'<button type="button" data-preview="'+esc(v.id)+'">Xem dung lượng MP4</button>':'';
    const cover=publicArt && v.art?thumb(img).replace('class="art"','class="art" data-fallback="'+esc(v.art)+'"'):thumb(img);
    let packageLink='';
    if(v.localArchived && doc.postingShelf?.[v.episode]){
      packageLink=a('#posting/'+v.episode,'Xem tư liệu đăng','text-link');
    }else if(v.posting && !v.localArchived){
      packageLink=a(v.posting,'Lấy tệp đăng','text-link');
    }
    return '<div class="listrow">'+cover+'<div><strong>'+a(href,v.title)+'</strong><small>'+esc(detail)+'</small>'+(packageLink?packageLink+' · ':'')+studio+' '+storage+'</div><div class="state">'+status(v.status)+'</div><div class="count">'+fmt(v.views)+'<small>lượt xem</small></div></div>';
  }).join('')||empty('Chưa có video khớp.');
}
function library(){
  const fold=value=>value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replaceAll('đ','d').replace(/(\d),(?=\d)/g,'$1');
  const q=fold($('search').value.trim()),f=$('status').value;
  const rows=getRows().filter(v=>(!f||f===v.status||(f==='scheduled' && v.status==='ownerScheduled')) && fold([v.title,v.episode,v.label].join(' ')).includes(q));
  $('row-count').textContent=rows.length+' video';$('videos').innerHTML=list(rows);
}

function postingItems(){
  const items=new Map(Object.entries(doc.postingShelf || {}));
  const archived=new Map();
  for(const row of getRows()){
    if(row.localArchived){
      const pack=items.get(row.episode);
      if(pack){
        archived.set(row.episode,{...pack,archivedAt:row.localArchived,videoId:row.id});
        items.delete(row.episode);
      }
      continue;
    }
    if(row.posting==='/fieldnotes?episode='+row.episode && !items.has(row.episode)){
      items.set(row.episode,{title:row.title,existing:row.posting});
    }
  }
  // Keep full packages first. A cleanup receipt retires the MP4, not the other files.
  return new Map([...items,...archived]);
}
async function olderFieldnotesPackage(episode){
  const [catalogue,pack,aliases]=await Promise.all([
    fetch('/api/studio/fieldnotes').then(r=>r.ok?r.json():null),
    fetch('/api/studio/upload/'+encodeURIComponent(episode)).then(r=>r.ok?r.json():null),
    fetch('/production/visual-lab/fieldnotes-upload-files.json',{cache:'no-cache'}).then(r=>r.ok?r.json():{})
  ]);
  const record=catalogue?.episodes.find(item=>item.id===episode);
  const indexed=aliases[episode];
  const video=record?.localMaster || record?.master;
  if(!video || !pack || indexed?.archivedVideo)return null;
  return {title:pack.title,description:pack.description || '',tags:pack.tags,video,
    covers:(pack.thumbnails || []).map(t=>indexed?.thumbnails?.[t.path] || t.path),
    captions:indexed?.captions?[indexed.captions]:[]};
}
const postingHub=mountPostingHub?mountPostingHub({
  getDoc:()=>doc,
  getChannel:()=>channel,
  reloadMonitor:force=>load(force),
  renderActions,
  olderFieldnotesPackage,
  dateFmt:date,
  onNavigate:view=>{location.hash=view;},
}):null;
let postingVersion='';
async function posting(){
  if(postingHub){await postingHub.render(doc);return;}
  if(!$('op-stale-banner')){
    const banner=document.createElement('div');
    banner.id='op-stale-banner';
    banner.setAttribute('role','alert');
    banner.style.cssText='display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:10px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.45);color:#fde68a;font-size:13px;line-height:1.45;margin-bottom:10px;';
    banner.innerHTML='<strong>Cần khởi động lại Abyss Studio:</strong><span>Máy chủ nền đang chạy phiên bản trước nên chưa nạp giao diện Đăng đa nền tảng v1.6. Hãy đóng app/server cũ rồi mở lại để bật đầy đủ nút kết nối &amp; đồng bộ đa kênh.</span>';
    $('posting')?.querySelector('.op-shell')?.prepend(banner);
  }
  const items=postingItems(), select=$('post-episode');
  const fromLink=location.hash.split('/')[1];
  const preferred=doc.channel.id==='abyss-fieldnotes'?doc.checkpoint?.episode:null;
  const current=items.has(fromLink) ? fromLink :
    [select.value,preferred].find(id=>items.has(id) && !items.get(id).archivedAt) || items.keys().next().value;
  const signature=JSON.stringify([doc.channel.id,current,[...items],doc.postingError]);
  if(signature===postingVersion)return;
  postingVersion=signature;
  $('post-preview').replaceChildren();
  const historyGroup=document.createElement('optgroup');
  historyGroup.label='Tư liệu sau khi dọn MP4';
  select.replaceChildren();
  for(const [id,pack] of items){
    const target=pack.archivedAt ? historyGroup : select;
    target.append(new Option(id+' · '+pack.title,id));
  }
  if(historyGroup.childElementCount)select.append(historyGroup);
  select.disabled=!items.size;
  $('post-empty').textContent=doc.postingError || (items.size?'':'Kênh này chưa có gói đăng tay.');
  $('post-feedback').textContent='';
  $('post-content').hidden=!current;
  if(!current)return;
  select.value=current;
  let pack=items.get(current);
  if(pack.archivedAt && !doc.postingError){
    $('post-empty').textContent='Đã dọn MP4 trên máy ngày '+date(pack.archivedAt,false)+'.';
  }
  $('post-existing').hidden=!pack.existing;
  $('post-package').hidden=!!pack.existing;
  if(pack.existing){
    $('post-existing').href=pack.existing;
    try{
      pack=await olderFieldnotesPackage(current);
      if(postingVersion!==signature || !pack)return;
      $('post-package').hidden=false;
    }catch{
      if(postingVersion===signature)$('post-feedback').textContent='Có thể mở gói của tập bằng liên kết bên trên.';
      return;
    }
  }
  $('post-title').value=pack.title;
  $('post-description').value=pack.description;
  $('post-tags-row').hidden=!pack.tags;
  $('post-tags').value=pack.tags || '';
  function download(label,file){
    const link=document.createElement('a');
    link.className='text-link';link.href='/'+file.split('/').map(encodeURIComponent).join('/');
    link.download=file.split('/').at(-1);link.textContent=label;
    return link;
  }
  const files=$('post-files');
  files.replaceChildren();
  if(pack.archivedAt){
    if(/^[\w-]{11}$/.test(pack.videoId || '')){
      const watch=document.createElement('a');
      watch.className='text-link';
      watch.href='https://www.youtube.com/watch?v='+pack.videoId;
      watch.target='_blank';
      watch.rel='noopener noreferrer';
      watch.textContent='Xem trên YouTube ↗';
      files.append(watch);
    }
  }else{
    const mp4=download('Tải MP4',pack.video);
    files.append(mp4,renderActions(mp4.getAttribute('href'),message=>{
      if(postingVersion===signature)$('post-feedback').textContent=message;
    }));
    if(pack.format==='short'){
      const player=document.createElement('video');
      player.controls=true;player.loop=true;player.playsInline=true;player.preload='none';
      player.src=mp4.href;
      if(pack.covers?.[0])player.poster='/'+pack.covers[0];
      player.setAttribute('aria-label',pack.title);
      $('post-preview').append(player);
    }
  }
  files.append(...pack.captions.map(file=>download('Tải phụ đề · '+file.split('/').at(-1),file)));
  const gallery=$('post-covers'),fieldnotes=doc.channel.id==='abyss-fieldnotes';
  (fieldnotes ? $('post-title') : $('post-preview')).after(gallery);
  gallery.replaceChildren(...pack.covers.map((file,i)=>{
    const label=fieldnotes?(i===0?'Tải bìa chính':'Tải bìa so sánh'):'Tải thumbnail';
    const link=download(label+' · '+file.split('/').at(-1),file);
    const img=document.createElement('img');img.src=link.href;img.alt='Thumbnail '+current+' · '+link.download;
    link.prepend(img);return link;
  }));
  refreshPostingHybridStatus(doc.channel.id, current, pack);
}
let postingStatusTimer=null, lastPostingHybrid=null;
function renderPostingHybridState(status, episode, pack){
  lastPostingHybrid={status,episode,pack};
  const badge=$('post-draft-badge'), note=$('post-draft-note'), btnUpload=$('post-upload-draft'), btnGrant=$('post-grant-upload'), linkDraft=$('post-open-draft-link'), prog=$('post-upload-progress');
  if(!badge || !btnUpload)return;
  const archived=Boolean(pack?.archivedAt);
  const receipt=status?.drafts?.[episode] || null;
  const active=status?.activeUploads?.[episode] || null;
  const uploading=Boolean(active && !active.done);

  if(uploading){
    badge.className='badge b-scheduled';
    badge.textContent='Đang tải Nháp · '+Math.round(active.pct || 0)+'%';
    note.textContent=active.stage==='thumbnail'?'Đang gắn bìa mặc định…':active.stage==='captions'?'Đang tải phụ đề .srt…':'Đang tải MP4 lên YouTube ở chế độ Riêng tư (private)…';
    prog.hidden=false;
    $('post-upload-progress-text').textContent=note.textContent+' ('+Math.round(active.pct||0)+'%)';
    $('post-upload-progress-fill').style.width=Math.min(100,Math.max(2,active.pct||0))+'%';
  }else{
    prog.hidden=true;
    if(active?.error){
      badge.className='badge b-private';
      badge.textContent='Lỗi đẩy Nháp';
      note.textContent=active.error;
    }else if(receipt?.videoId){
      badge.className='badge b-public';
      badge.textContent='Đã có Nháp Riêng tư · '+receipt.videoId;
      note.textContent='Đã đẩy Riêng tư'+(receipt.thumbnailSet?' · đã gắn bìa A1':'')+(receipt.captionsUploaded?' · đã gắn phụ đề':'')+'. Vào Studio thả thêm bìa Test & Compare + tick AI rồi hẹn lịch.';
    }else if(archived){
      badge.className='badge';
      badge.textContent='Đã dọn MP4 sau khi đăng';
      note.textContent='Tệp MP4 đã lưu trữ, giữ lại tư liệu đối chiếu.';
    }else if(!status?.youtubeChannelId || !status?.authorized){
      badge.className='badge';
      badge.textContent='Chưa kết nối OAuth';
      note.textContent='Dùng đăng tay / Chrome kênh, hoặc kết nối YouTube ở mục Phân tích để bật Đẩy Nháp API.';
    }else if(!status?.uploadAuthorized){
      badge.className='badge b-local';
      badge.textContent='Cần cấp quyền Đẩy Nháp (1 lần)';
      note.textContent='API chỉ đẩy bản Riêng tư (private), không bao giờ tự công khai. Hoặc dùng Mở Studio (Chrome kênh).';
    }else{
      badge.className='badge b-local';
      badge.textContent='Sẵn sàng Đẩy Nháp API';
      note.textContent='Đẩy ngầm MP4 + tiêu đề + mô tả + tags + bìa + .srt lên YouTube ở chế độ Riêng tư (private).';
    }
  }

  linkDraft.hidden=!receipt?.studioUrl;
  if(receipt?.studioUrl)linkDraft.href=receipt.studioUrl;
  const needGrant=Boolean(!archived && status?.youtubeChannelId && status?.authorized && !status?.uploadAuthorized);
  btnGrant.hidden=!needGrant;
  btnUpload.hidden=archived || needGrant;
  btnUpload.disabled=uploading || archived || !status?.authorized;
  btnUpload.textContent=uploading?'Đang đẩy Nháp…':receipt?.videoId?'Đẩy lại bản Nháp mới (Riêng tư)':'Đẩy Nháp YouTube (API · Riêng tư)';
  $('post-open-chrome-studio').disabled=false;

  if(uploading && !postingStatusTimer){
    postingStatusTimer=setTimeout(()=>{
      postingStatusTimer=null;
      if(doc?.channel?.id && $('post-episode')?.value===episode)refreshPostingHybridStatus(doc.channel.id, episode, pack);
    },1800);
  }
}
async function refreshPostingHybridStatus(channelId, episode, pack){
  if(postingStatusTimer){clearTimeout(postingStatusTimer);postingStatusTimer=null;}
  try{
    const r=await fetch('/api/studio/posting/status?channel='+encodeURIComponent(channelId),{cache:'no-store'});
    if(!r.ok)return;
    const status=await r.json();
    if(doc?.channel?.id===channelId && $('post-episode')?.value===episode){
      renderPostingHybridState(status, episode, pack);
    }
  }catch{}
}
if(!postingHub){
$('post-auto-sync')?.addEventListener('click',async()=>{
  const chId=doc?.channel?.id || channel || $('channel')?.value;
  if(!chId)return;
  const btn=$('post-auto-sync');
  btn.disabled=true;btn.textContent='Đang quét tập mới…';
  $('post-feedback').textContent='Đang đồng bộ danh mục Gói đăng từ production/episodes/…';
  try{
    const res=await fetch('/api/studio/posting/sync',{method:'POST',headers:{'Content-Type':'application/json','X-Abyss-Client':'1'},body:JSON.stringify({channel:chId})});
    const out=await res.json();
    if(!res.ok)throw Error(out.error || 'Chưa đồng bộ được Gói đăng.');
    postingVersion='';
    await load(false);
    $('post-feedback').textContent=`Đã đồng bộ Gói đăng (${out.total} tập): thêm mới ${out.added.length}${out.added.length?' ('+out.added.join(', ')+')':''}, cập nhật ${out.updated.length}.`;
  }catch(e){
    $('post-feedback').textContent=e.message;
  }finally{
    btn.disabled=false;btn.textContent='Đồng bộ gói đăng';
  }
});
$('post-upload-draft')?.addEventListener('click',async()=>{
  const episode=$('post-episode')?.value;
  if(!doc?.channel?.id || !episode)return;
  const btn=$('post-upload-draft');
  btn.disabled=true;
  $('post-feedback').textContent='Đang khởi chạy tải Nháp Riêng tư (private) lên YouTube API…';
  try{
    const res=await fetch('/api/studio/posting/upload-draft',{method:'POST',headers:{'Content-Type':'application/json','X-Abyss-Client':'1'},body:JSON.stringify({channel:doc.channel.id,episode,privacyStatus:'private'})});
    const out=await res.json();
    if(!res.ok)throw Error(out.error || 'Chưa bắt đầu được lượt tải Nháp.');
    $('post-feedback').textContent='Đang tải MP4 lên YouTube ở chế độ Riêng tư (private). Bạn vẫn có thể tiếp tục làm việc trong App.';
    await refreshPostingHybridStatus(doc.channel.id, episode, lastPostingHybrid?.pack);
  }catch(e){
    $('post-feedback').textContent=e.message;
    btn.disabled=false;
  }
});
$('post-grant-upload')?.addEventListener('click',async()=>{
  const ytId=lastPostingHybrid?.status?.youtubeChannelId || doc?.channel?.yt;
  if(!ytId)return;
  const btn=$('post-grant-upload');
  btn.disabled=true;
  $('post-feedback').textContent='Đang tạo liên kết cấp quyền Đẩy Nháp (youtube.upload · chỉ Riêng tư)…';
  try{
    const res=await fetch('/api/studio/youtube',{method:'POST',headers:{'Content-Type':'application/json','X-Abyss-Client':'1'},body:JSON.stringify({action:'authorize-upload',channel:ytId,expected:ytId})});
    const out=await res.json();
    if(!res.ok)throw Error(out.error || 'Chưa khởi tạo được liên kết cấp quyền.');
    if(out.authorization?.url){
      try{await navigator.clipboard.writeText(out.authorization.url);}catch{}
      $('post-feedback').textContent='Đã tạo & chép liên kết cấp quyền Đẩy Nháp. Mở trong trình duyệt đã đăng nhập kênh, sau đó dán địa chỉ trả về tại mục Phân tích → Cài đặt YouTube.';
      location.hash='analytics';
    }
  }catch(e){
    $('post-feedback').textContent=e.message;
  }finally{
    btn.disabled=false;
  }
});
$('post-open-chrome-studio')?.addEventListener('click',async()=>{
  if(!doc?.channel?.id)return;
  const receipt=lastPostingHybrid?.status?.drafts?.[$('post-episode')?.value];
  const fallbackUrl=receipt?.studioUrl || lastPostingHybrid?.status?.studioUploadUrl || 'https://studio.youtube.com/';
  const btn=$('post-open-chrome-studio');
  btn.disabled=true;
  try{
    const res=await fetch('/api/studio/channel-chrome/open',{method:'POST',headers:{'Content-Type':'application/json','X-Abyss-Client':'1'},body:JSON.stringify({channel:doc.channel.id,target:'studio'})});
    const out=await res.json();
    if(!res.ok)throw Error(out.error || '');
    $('post-feedback').textContent='Đã mở YouTube Studio bằng Chrome riêng của kênh.'+(receipt?.studioUrl?' Mở bản nháp: '+receipt.studioUrl:'');
  }catch{
    window.open(fallbackUrl,'_blank','noopener,noreferrer');
    $('post-feedback').textContent='Đã mở liên kết YouTube Studio trong tab mới (chưa gắn Chrome riêng cho kênh này).';
  }finally{
    btn.disabled=false;
  }
});
$('post-episode').addEventListener('change',()=>{location.hash='posting/'+$('post-episode').value;});
$('post-package').addEventListener('click',async event=>{
  const id=event.target.closest('[data-copy]')?.dataset.copy;
  if(!id)return;
  const field=$(id),signature=postingVersion;
  try{
    await navigator.clipboard.writeText(field.value);
    if(signature===postingVersion)$('post-feedback').textContent=event.target.closest('[data-copy]').textContent.replace('Chép','Đã chép')+'.';
  }catch{
    if(signature!==postingVersion)return;
    field.focus();field.select();$('post-feedback').textContent='Nhấn Ctrl+C để chép phần đã chọn.';
  }
});
}
function overview(){
  const rows=getRows(), cp=doc.checkpoint, publicRows=rows.filter(v=>v.status==='public'),scheduled=rows.filter(v=>['scheduled','ownerScheduled'].includes(v.status));
  const countViews=publicRows.filter(v=>v.views!=null),api=doc.observation.source==='api',stats=doc.statistics;
  const totals=[['Video công khai',fmt(publicRows.length),api?'Danh mục Data API':'Trong lần đọc feed'],['Đã lên lịch',fmt(scheduled.length),scheduled.some(v=>v.status==='ownerScheduled')?'Gồm xác nhận của chủ kênh':'Theo dữ liệu đã nhận'],
    [stats.viewCount!=null?'Lượt xem toàn kênh':'Lượt xem quan sát',fmt(stats.viewCount??(countViews.length?countViews.reduce((n,v)=>n+v.views,0):null)),stats.viewCount!=null?'YouTube Data API':countViews.length+' video có số liệu'],
    ['Người đăng ký',fmt(stats.hiddenSubscriberCount?null:stats.subscriberCount),stats.hiddenSubscriberCount?'Kênh đã ẩn số liệu':doc.channel.authorized?'YouTube Data API':'Cần quyền đọc YouTube']];
  if(publicRows.some(v=>v.publicPage))totals[0][2]='Danh mục có đối chiếu trang YouTube';
  if(!doc.observation.at && !publicRows.length){totals[0][1]='—';totals[0][2]='Chưa nhận danh mục';if(!scheduled.length)totals[1][1]='—';}
  const metricIcons=['film','schedule','eye','users'];
  $('kpis').innerHTML=totals.map(([label,value,note],index)=>'<div class="kpi"><span><svg class="ui-icon" aria-hidden="true"><use href="/ui-icons.svg#'+metricIcons[index]+'"></use></svg>'+esc(label)+'</span><b>'+esc(value)+'</b><small class="meta">'+esc(note)+'</small></div>').join('');
  const episodeRow=cp && rows.find(row=>row.episode===cp.episode);
  const art=cp?.art || episodeRow?.art;
  const episodeAction=cp?.review?a(cp.review,'Mở phòng xem →','text-link'):
    episodeRow?.posting?a(episodeRow.posting,'Mở gói đăng →','text-link'):'<a class="text-link" href="#plan">Mở kế hoạch →</a>';
  $('feature').innerHTML='<div class="card-head"><h2>Tập đang theo dõi</h2><a href="#pipeline">Checkpoint →</a></div>'+(cp?
    '<div class="hero">'+(art?thumb(art,'Thumbnail '+cp.episode):'')+'<div>'+meta(cp.episode)+(cp.release?status(cp.release):'')+'<h3>'+esc(cp.title)+'</h3>'+episodeAction+'</div></div><p class="featured-meta">'+esc(cp.status)+'</p>':empty('Kênh chưa có checkpoint sản xuất.'));
  if(cp?.publication){
    const note=document.createElement('p');
    note.className='featured-meta';note.textContent=cp.publication;$('feature').append(note);
  }
  const days=(doc.analytics?.days||[])
    .filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d.day) && Number.isFinite(d.views))
    .sort((a,b)=>a.day.localeCompare(b.day)).slice(-28);
  let perf='';
  if(days.length){
    const peak=Math.max(1,...days.map(d=>d.views));
    const range=days.map(d=>d.day.split('-').reverse().slice(0,2).join('/'));
    const readings=days.map((d,i)=>'<tr><td>'+esc(range[i])+'</td><td>'+fmt(d.views)+'</td></tr>').join('');
    perf='<div class="card-head"><h2>Lượt xem theo ngày</h2></div>'+
      '<strong class="chart-total">'+fmt(days.reduce((sum,d)=>sum+d.views,0))+'</strong>'+meta('lượt xem trong '+days.length+' ngày có số liệu')+
      '<div class="plot"><div class="plot-axis"><span>'+fmt(peak)+'</span><span>0</span></div><div class="strip" aria-hidden="true">'+
      days.map((d,i)=>'<span title="'+esc(range[i]+' · '+fmt(d.views)+' lượt xem')+'"><i style="height:'+(100*d.views/peak)+'%"></i></span>').join('')+
      '</div></div><div class="plot-range"><span>'+esc(range[0])+'</span><span>'+esc(range.at(-1))+'</span></div>'+
      '<details class="plot-data"><summary>Số liệu từng ngày</summary><div class="screen-table"><table><thead><tr><th>Ngày</th><th>Lượt xem</th></tr></thead><tbody>'+readings+'</tbody></table></div>'+meta('YouTube Analytics · '+days[0].day+' → '+days.at(-1).day)+'</details>';
  }else{
    const ranked=countViews.sort((a,b)=>b.views-a.views).slice(0,4),peak=Math.max(1,...ranked.map(v=>v.views));
    perf='<h2>Video dẫn đầu</h2>'+meta('Lượt xem tích lũy · '+(api?'YouTube Data API':'video công khai đã đọc'))+ranked.map(v=>'<div class="metric-line"><span>'+a(url(v),v.title)+'</span><b>'+fmt(v.views)+'</b></div><span class="progress metric-progress" aria-hidden="true"><i class="progress-bar" style="width:'+Math.round(100*v.views/peak)+'%"></i></span>').join('');
    if(!ranked.length)perf+=empty('Chưa có số liệu lượt xem.');
  }
  $('performance').innerHTML=perf;$('recent').innerHTML=list(rows.slice(0,4));
}
function pipeline(){
  const cp=doc.checkpoint,checks=cp?.checks||[];
  const current=cp?.queue?.find(q=>q.episode===cp.episode);
  const accountOpen=$('automation').querySelector('details')?.open;
  const accountChoice=$('account')?.value;
  const historyOpen=$('track').querySelector('details')?.open;
  const confirmed=doc.rows.find(v=>v.episode===cp?.episode && v.status==='public');
  $('progress').innerHTML=(cp?
    '<h3>'+esc(cp.episode+' · '+cp.title)+'</h3>'+meta('Ghi ngày '+date(cp.date,false))+'<p>'+esc(cp.status)+'</p>'+
    (checks.length?'<div class="steps">'+checks.map(s=>'<span class="step '+(s.status==='passed'?'ok':'')+'">'+(s.status==='passed'?'✓ ':'')+esc(steps[s.key]||s.key)+'</span>').join('')+'</div>':'')+
    '<b>Bước tiếp theo</b><p>'+esc(cp.next || (confirmed?'Đọc lượt xem và phút xem ở 24 giờ, 48 giờ và 7 ngày.':'Chưa ghi bước tiếp theo.'))+'</p>'+
    (cp.jobs?.length?meta(cp.jobs.length+' biên nhận đang mở'):'')+
    (current?.app_review||cp.review?a(current?.app_review||cp.review,'Xem bản dựng →','text-link'):''):empty('Chưa liên kết hồ sơ sản xuất.'));
  const s=doc.scheduler,allowed=doc.channel.yt;
  $('automation').innerHTML=(!allowed?empty('Chưa gắn mã YouTube cho kênh này.'):s.rows.map(t=>{
    const daily=t.name.includes('Daily');
    const st=({Ready:'Sẵn sàng',Running:'Đang chạy',Disabled:'Đã tắt'})[t.state]||t.state;
    return '<div class="queue-line"><b>'+esc(daily?'Báo cáo ngày · 08:00':'Đọc trạng thái · 15 phút')+'</b>'+meta(st+' · Kỳ kế '+date(t.next))+meta('Lần chạy '+date(t.last)+' · Mã kết quả '+String(t.result))+'</div>';
  }).join('')||empty(s.error||'Chưa tìm thấy tác vụ Windows.'))+
  '<p class="sub">Dữ liệu nguồn được lưu trên máy qua từng lần chạy. Lịch Windows hoạt động khi tài khoản Windows đã đăng nhập.</p>';
  if(doc.channel.canLink){
    const opts=doc.channel.accounts.map(c=>'<option value="'+esc(c.id)+'" '+(c.id===doc.channel.yt?'selected':'')+'>'+esc(c.title)+'</option>').join('');
    $('automation').innerHTML+='<details><summary>Liên kết tài khoản YouTube</summary><p class="sub">Chọn tài khoản đã cấp quyền đọc cho kênh sản xuất này.</p>'+(opts||doc.channel.yt?'<label>Tài khoản <select id="account"><option value="">Chưa liên kết</option>'+opts+'</select></label> <button id="bind">Lưu liên kết</button>':'<a class="text-link" href="#analytics">Kết nối YouTube cho kênh này →</a>')+'</details>';
    if($('bind'))$('bind').onclick=async()=>{
      const target=doc.channel.id;
      const btn=$('bind');btn.disabled=true;
      try{const res=await fetch('/api/studio/control-room/link',{method:'POST',headers:{'Content-Type':'application/json','X-Abyss-Client':'1'},body:JSON.stringify({channel:target,youtube:$('account').value})});
        if(!res.ok)throw Error((await res.json()).error);await load();
      }catch(e){notice(e.message);}finally{btn.disabled=false;}
    };
  }
  const milestones=[...doc.milestones].sort((a,b)=>String(b.publishedAt).localeCompare(String(a.publishedAt)));
  const point=(v,h)=>{
    const p=v.points[String(h)];
    if(p?.state==='captured')return fmt(p.views)+' lượt · '+date(p.checked);
    if(p?.state==='missed')return 'Đã lỡ mốc';
    return v.publishedAt?'Đến hạn '+date(new Date(Date.parse(v.publishedAt)+h*3600000).toISOString()):'Chưa rõ';
  };
  $('track').innerHTML=meta('Ghi một lần ở 24 giờ, 48 giờ và 7 ngày. Cửa sổ lấy số liệu kéo dài một giờ.')+
    (milestones.length?'<div class="screen-table"><table><thead><tr><th>Video</th><th>24 giờ</th><th>48 giờ</th><th>7 ngày</th></tr></thead><tbody>'+milestones.map(v=>'<tr><td>'+esc(v.episode||v.title)+'</td>'+[24,48,168].map(h=>'<td>'+esc(point(v,h))+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>':empty('Chờ video công khai để bắt đầu tính mốc.'))+
    (doc.events.length?'<details><summary>Lịch sử quan sát</summary>'+doc.events.map(e=>'<div class="queue-line">'+esc(e.title)+' '+status(e.status)+meta(date(e.at)+' · '+(e.source==='api'?'YouTube Data API':'Feed YouTube'))+'</div>').join('')+'</details>':'');
  if(accountOpen && $('automation').querySelector('details')){
    $('automation').querySelector('details').open=true;
    if($('account') && [...$('account').options].some(o=>o.value===accountChoice))$('account').value=accountChoice;
  }
  if(historyOpen && $('track').querySelector('details'))$('track').querySelector('details').open=true;
  const remaining=(cp?.queue||[]).filter(q=>q.episode!==cp.episode);
  const line=q=>{
    const file=reviewPath('/'+q.review);
    const link=file?.startsWith('/production/episodes/'+q.episode+'/')?a(file,'Mở bản biên tập →'):'';
    return '<div class="queue-line"><b>'+esc(q.episode+' · '+q.title)+'</b>'+meta(q.status)+link+'</div>';
  };
  $('queue-count').textContent=remaining.length+' tập';
  $('queue').innerHTML=remaining.slice(0,3).map(line).join('')||empty('Chưa có tập tiếp theo trong checkpoint.');
  const more=$('queue-more');
  more.hidden=remaining.length<=3;
  more.querySelector('summary').textContent='Xem thêm '+Math.max(0,remaining.length-3)+' tập';
  more.querySelector('div').innerHTML=remaining.slice(3).map(line).join('');
}
function weeklyCounts(peer,windows){
  const ages=peer.bins.map((n,i)=>{
    const period=windows[i].start+' → '+windows[i].end;
    return '<span class="week-bin'+(n?' observed':'')+'" title="'+esc(period+' · '+n+' video')+'">'+n+'</span>';
  }).join('');
  return '<span class="week-sequence" aria-label="'+esc('Số tập theo tuần từ cũ đến mới: '+peer.bins.join(', '))+'">'+ages+'</span>';
}
let radarChannel='', peerData=null, peerReadAt=0, peerLoading=false;
const peerDay=$('peer-day');
function drawPeerDay(){
  const days=peerData?.days||[];
  const day=days.find(row=>row.day===peerDay.value);
  const target=$('peer-readings'),status=$('peer-status');
  if(!day){target.replaceChildren();status.textContent='Chưa có lần đo cho danh sách đối thủ của kênh.';return;}
  const interval=(Date.parse(day.observedAt)-Date.parse(day.previousAt))/3600000;
  const lag=Date.now()-Date.parse(days[0].observedAt);
  status.textContent=day.peers.length+' kênh · Đo lúc '+date(day.observedAt)+(Number.isFinite(interval)&&interval>0?
    ' · Mốc trước '+date(day.previousAt)+' · Cách nhau '+fmt(Math.round(interval*10)/10)+' giờ.':' · Lần đầu có số liệu.')+
    (day===days[0]&&lag>36*3600000?' Lần đo mới nhất đã quá 36 giờ.':'');
  const movie=(v,change=false)=>{
    if(!v)return change?'Chưa có mức tăng quan sát được.':'—';
    return a(url(v),v.title)+meta(fmt(v.views)+' lượt xem'+(change?' · +'+fmt(v.delta):(v.delta!=null?' · '+(v.delta>=0?'+':'')+fmt(v.delta):'')));
  };
  const rows=day.peers.map(p=>'<tr data-peer><td><b>'+a(p.url,p.name)+'</b>'+meta(p.focus)+
    (p.weatherTitleCount!=null?meta('Kênh đa chủ đề · lọc '+fmt(p.weatherTitleCount)+' phim theo nhan đề thời tiết cho hai cột tăng và mới.'):'')+'</td>'+
    (p.unavailable?'<td colspan="4">Chưa lấy được số liệu cho kênh này.</td>':
    '<td>'+movie(p.example)+'</td><td>'+movie(p.growing,true)+'</td><td>'+movie(p.latest)+'</td><td>'+fmt(p.median)+meta(fmt(p.count)+' phim')+'</td>')+'</tr>').join('');
  target.innerHTML='<div class="screen-table"><table><thead><tr><th>Kênh và điều cần xem</th><th>Phim đối chiếu</th><th>Tăng nhiều nhất trong mẫu</th><th>Phim dài mới nhất</th><th>Trung vị lượt xem</th></tr></thead><tbody>'+rows+'</tbody></table></div>'+
    '<p class="sub">Mỗi ngày lấy tối đa 50 lượt đăng gần nhất mỗi kênh, giữ video công khai từ 8 phút và loại buổi phát trực tiếp. Dấu + là số lượt tăng của cùng video giữa hai lần đọc. Phim đối chiếu có thể cũ hơn mẫu tính trung vị.</p>';
}
async function readPeers(force=false){
  if(channel!=='weather-casebook'||$('peer-watch').hidden||peerLoading||(!force&&Date.now()-peerReadAt<60000))return;
  peerLoading=true;peerReadAt=Date.now();$('peer-refresh').disabled=true;
  if(!peerData)$('peer-status').textContent='Đang đọc các lần quan sát…';
  try{
    const response=await fetch('/production/visual-lab/peer-watch/weather-casebook.json',{cache:'no-store'});
    if(!response.ok)throw Error();
    const data=await response.json();
    if(data.channel!=='weather-casebook'||!Array.isArray(data.days))throw Error();
    if(channel!==data.channel)return;
    const wasLatest=!peerData||peerDay.value===peerData.days[0]?.day,old=peerDay.value;
    peerData=data;peerDay.replaceChildren(...data.days.map(day=>new Option(day.day,day.day)));
    if(!wasLatest&&data.days.some(d=>d.day===old))peerDay.value=old;
    peerDay.disabled=!data.days.length;drawPeerDay();
  }catch{
    if(channel==='weather-casebook')$('peer-status').textContent=(peerData?'Đang hiển thị bản đã đọc. ':'')+'Chưa đọc được báo cáo theo ngày. Có thể thử lại bằng nút Đọc lại số liệu.';
  }finally{peerLoading=false;$('peer-refresh').disabled=false;}
}
peerDay.addEventListener('change',drawPeerDay);
$('peer-refresh').addEventListener('click',()=>readPeers(true));
function radar(){
  const selector=$('radar-scope'),enabled=doc.channel.id==='weather-casebook';
  selector.querySelector('[value="peers"]').hidden=!enabled;
  if(radarChannel!==doc.channel.id){selector.value=enabled?'peers':'cadence';radarChannel=doc.channel.id;}
  const picked=enabled&&selector.value==='peers';
  $('peer-watch').hidden=!picked;$('radar-general').hidden=picked;
  if(picked){readPeers();return;}
  const scope=$('radar-scope').value;
  const weekly=scope==='cadence',cross=scope!=='abyss';
  const r=weekly?doc.cadenceResearch:cross?doc.crossResearch:doc.research;
  if(!r){$('method').textContent='Chưa có khảo sát.';$('picks').replaceChildren();$('evidence').replaceChildren();return;}
  $('method-summary').textContent=r.summary||'Phạm vi khảo sát và tiêu chí chọn kênh';
  $('method').textContent=r.method;
  const opened=new Set([...$('picks').querySelectorAll('article')].filter(n=>n.querySelector('details')?.open).map(n=>n.querySelector('h2').textContent));
  $('picks').innerHTML=r.cards.map(c=>{
    const count=weekly?fmt(c.peer.weeks)+'/8 tuần có tập':fmt(c.peer.recentMillion)+' hit triệu view trong 90 ngày';
    const cadence=cross?'<div class="cadence">'+esc(c.cadence)+(weekly?weeklyCounts(c.peer,r.windows):'')+'</div>':'';
    const examples=c.examples.map(v=>'<li>'+a(v.url,v.title)+' · '+(v.approx?'≈ ':'')+fmt(v.views)+' · '+date(v.published,false)+'</li>').join('');
    return '<article class="pick"><span class="badge">'+esc(c.rank)+'</span><h2>'+esc(c.name)+'</h2><p>'+esc(c.why)+'</p><p><b>'+a(c.peer.url,c.peer.name)+'</b> · '+fmt(c.peer.uploads)+' upload · '+count+'</p>'+cadence+'<details'+(opened.has(c.name)?' open':'')+'><summary>Video đối chiếu & ý tưởng pilot</summary><ul>'+examples+'</ul><b>'+esc(c.pilot)+'</b><p>'+esc(c.hook)+'</p>'+meta(c.keywords)+'</details></article>';
  }).join('');
  const heading=weekly?'Tần suất đăng trong 56 ngày':cross?'Nhịp đăng của các kênh đối chiếu':'Mẫu kênh ít video';
  const columns=weekly?'<th>8 tuần · cũ → mới</th><th>Khoảng nghỉ dài nhất</th><th>Gần nhất</th>':(cross?'<th>Video 30 ngày</th><th>Đăng gần nhất</th>':'')+'<th>Đã kiểm</th><th>Trung vị lượt xem</th><th>≥1 triệu / tập mới 90 ngày</th>';
  const rows=r.cohort.map(c=>{
    const metrics=weekly?'<td>'+weeklyCounts(c,r.windows)+'</td><td>'+fmt(c.maxGap)+' ngày</td><td>'+esc(c.last)+'</td>':
      (cross?'<td>'+fmt(c.last30)+'</td><td>'+esc(c.last)+'</td>':'')+'<td>'+c.sample+'</td><td>'+fmt(c.median)+'</td><td>'+c.recentMillion+' / '+c.recent+'</td>';
    return '<tr><td>'+a(c.url,c.name)+'</td><td>'+c.uploads+'</td>'+metrics+'</tr>';
  }).join('');
  $('evidence').innerHTML='<h2>'+heading+'</h2><div class="screen-table"><table><thead><tr><th>Kênh</th><th>Upload</th>'+columns+'</tr></thead><tbody>'+rows+'</tbody></table></div><p>'+esc(r.velocity)+(weekly?' <a class="text-link" href="https://support.google.com/youtube/answer/141805?hl=en" target="_blank" rel="noopener">YouTube Performance FAQ ↗</a>':'')+'</p>'+meta(r.limits);
}
function plan(){
  const p=doc.planning;
  workplan.show(doc);
  $('plan-report').hidden=!p;
  if(!p){$('plan-content').replaceChildren();return;}
  const table=(headers,rows)=>'<div class="screen-table"><table><thead><tr>'+headers.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(cell=>'<td>'+esc(cell)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
  const card=(heading,body)=>'<article class="card"><h2>'+esc(heading)+'</h2>'+body+'</article>';
  const active=p.videos.find(v=>v.id===p.baseline.video);
  const b=p.baseline;
  const cloudLink=p.sheetId && /^[\w-]+$/.test(p.sheetId)?'<a class="text-link" target="_blank" rel="noopener" href="https://docs.google.com/spreadsheets/d/'+p.sheetId+'/edit">Mở Google Sheets ↗</a>':'Google Sheets · chờ bảng được chia sẻ quyền chỉnh sửa';
  const cloud=cloudLink+(p.sheetSync?.verifiedAt?' · Đã kiểm '+esc(date(p.sheetSync.verifiedAt)):'')+
    (p.sheetSync?.status==='error'?' · '+esc(p.sheetSync.error):'');
  $('plan-content').innerHTML=card('Việc cần quyết định',table(['Tập','Trạng thái','Việc cần làm','Căn cứ quyết định'],p.actions.map(v=>[v.episode,v.status,v.action,v.measure])))+
    card('Mốc Studio của '+(active?.episode||'D010'),'<p>Ảnh chủ kênh cung cấp · lưu '+esc(date(b.recorded))+' · từ khi xuất bản</p>'+
      table(['Hiển thị','CTR chung','Lượt xem','Suggested','Xem trung bình','Tỷ lệ xem TB'],[[b.impressions_displayed,fmt(b.ctr_pct)+'%',fmt(b.views),fmt(b.suggested_views),fmt(b.average_view_seconds)+' giây',fmt(b.average_view_pct)+'%']]))+
    card('Số liệu theo video','<p>Kỳ Analytics '+esc(p.periodStart||'—')+' → '+esc(p.periodEnd||'—')+' (giờ Thái Bình Dương). Dấu — là chưa có số liệu.</p>'+
      table(['Tập','Tiêu đề','Lượt công khai','Lần đọc','Lượt trong kỳ','Giây xem TB trong kỳ'],p.videos.map(v=>[v.episode,v.title,fmt(v.views),date(v.observed||p.observed),fmt(v.periodViews),fmt(v.seconds)])))+
    card('Chữ trên thumbnail',table(['Áp dụng','Kết quả kiểm','Phương án thử'],p.thumbnailReview.map(v=>[v.use,v.observed,v.target])))+
    card('Kỳ đo và kế hoạch sản xuất','<p><a class="text-link" href="#pipeline">Xem mốc 24 giờ, 48 giờ, 7 ngày và hàng đợi →</a></p><p><a class="text-link" href="/fieldnotes?panel=youtube#youtube">Xem các video nguồn Suggested →</a></p>')+
    card('Bảng vận hành',(p.exportedAt?'<p><a class="text-link" href="'+esc(planFileUrl)+'" download="Abyss-Fieldnotes.xlsx">Tải bảng số liệu Excel ↓</a> · '+esc(date(p.exportedAt))+'</p>':'<p>Chờ xuất bảng lần đầu.</p>')+'<p>'+cloud+'</p>');
}
function channelIdFromInput(value){
  const raw=value.trim();
  if(youtubeIdPattern.test(raw))return raw;
  try{
    const url=new URL(raw);
    if(url.protocol==='https:' && ['studio.youtube.com','www.youtube.com','youtube.com'].includes(url.hostname))
      return url.pathname.match(/^\/channel\/(UC[\w-]{22})(?:\/|$)/)?.[1]||'';
  }catch{}
  return '';
}
async function bindAnalytics(workspace,id){
  if(bindingRequests.has(workspace))return;
  bindingRequests.add(workspace);bindingErrors.delete(workspace);
  try{
    const res=await fetch('/api/studio/control-room?channel='+encodeURIComponent(workspace),{cache:'no-store'});
    if(!res.ok)throw Error('Chưa kiểm tra được liên kết của kênh.');
    const live=(await res.json()).channel;
    if(channel!==workspace || sessionStorage.getItem(draftKey(workspace))!==id)return;
    if(live.id!==workspace || (live.yt && live.yt!==id))throw Error('Không gian này đã gắn với một kênh YouTube khác.');
    const r=await fetch('/api/studio/control-room/link',{method:'POST',headers:{'Content-Type':'application/json','X-Abyss-Client':'1'},
      body:JSON.stringify({channel:workspace,youtube:id,expected:null})});
    if(!r.ok)throw Error((await r.json()).error||'Chưa gắn được kênh YouTube.');
    sessionStorage.removeItem(draftKey(workspace));
    if(channel===workspace)await load(true);
  }catch(e){bindingErrors.set(workspace,e.message);}
  finally{bindingRequests.delete(workspace);if(channel===workspace && doc && page==='analytics')analytics();}
}
async function checkAnalyticsTarget(){
  const workspace=channel,id=sessionStorage.getItem(draftKey(workspace));
  if(page!=='analytics' || !id || !doc || doc.channel.yt || checkingTargets.has(workspace) || bindingRequests.has(workspace) || bindingErrors.has(workspace))return;
  checkingTargets.add(workspace);
  try{
    const r=await fetch(new URL('/api/studio/youtube?channel='+encodeURIComponent(id),chromeOrigin),{cache:'no-store'});
    if(!r.ok)return;
    const status=await r.json();
    if(channel===workspace && doc?.channel.id===workspace && !doc.channel.yt && sessionStorage.getItem(draftKey(workspace))===id &&
        status.channel===id && status.authorized)await bindAnalytics(workspace,id);
  }catch{/* The next monitoring refresh retries a local status read. */}
  finally{checkingTargets.delete(workspace);}
}
function analytics(){
  $('analytics').inert=false;
  const c=doc.channel,readable=canReadAnalytics(doc);
  if(c.yt)sessionStorage.removeItem(draftKey(c.id));
  const draft=sessionStorage.getItem(draftKey(c.id)),target=c.yt||draft;
  const account=c.accounts?.find(a=>a.id===draft);
  $('analytics-identify').hidden=!!target || !c.canLink;
  $('analytics-accounts').replaceChildren(...(c.accounts||[]).map(a=>new Option(a.title,a.id)));
  $('analytics-state').textContent=readable?c.title+' · Đã kết nối':c.title+' · Kết nối YouTube';
  $('analytics-hint').textContent=readable?'Đồng bộ để cập nhật báo cáo lượt xem, thời gian xem và người đăng ký.':
    !target?'Mở YouTube Studio của kênh và chép địa chỉ có /channel/UC… vào đây, hoặc chọn một kênh đã cấp quyền.':
    bindingErrors.has(c.id)?'Kiểm tra mã kênh trước khi thử lại.':account?'Đang gắn tài khoản đã cấp quyền vào kênh này.':'Dán liên kết Google vào Chrome đang quản lý kênh rồi xác nhận quyền đọc YouTube và Analytics.';
  $('analytics-consent').hidden=!target || readable || !!account;
  $('analytics-change').hidden=!draft || bindingRequests.has(c.id);
  $('analytics-target').textContent=target?'Mã YouTube · '+target:'';
  analyticsConsent(!readable && target && !account?{id:c.id,title:c.title,yt:target}:null);
  $('analytics-report').hidden=!readable;
  if(readable)$('analytics-report').href='/fieldnotes?'+new URLSearchParams({panel:'youtube',channel:c.yt,workspace:c.id})+'#youtube';
  else $('analytics-report').removeAttribute('href');
  $('analytics-public').hidden=!c.yt||readable;
  $('analytics-public').disabled=syncRequests.has(c.id);
  $('analytics-retry').hidden=!draft || !bindingErrors.has(c.id);
  $('analytics-feedback').textContent=bindingErrors.get(c.id)||syncMessages.get(c.id)||'';
  if(!c.yt && account && !bindingRequests.has(c.id) && !bindingErrors.has(c.id))bindAnalytics(c.id,account.id);
  $('analytics-period').hidden=!readable;
  const days=(doc.analytics?.days||[]).filter(d=>d.day && (!doc.analytics?.end||d.day<=doc.analytics.end)).sort((a,b)=>a.day.localeCompare(b.day)).slice(-28);
  $('analytics-dates').textContent=days.length?days[0].day+' → '+days.at(-1).day+' · '+days.length+' ngày có dữ liệu':'Chưa có báo cáo Analytics cho kênh này.';
  const total=key=>{
    const measured=days.map(d=>d[key]).filter(Number.isFinite);
    return measured.length?fmt(measured.reduce((sum,n)=>sum+n,0)):'—';
  };
  $('analytics-metrics').innerHTML=readable && days.length?[['Lượt xem','views'],['Phút xem','estimatedMinutesWatched'],['Đăng ký mới','subscribersGained'],['Hủy đăng ký','subscribersLost']]
    .map(([label,key])=>'<div class="kpi"><span>'+label+'</span><b>'+total(key)+'</b></div>').join(''):'';
}
$('analytics-identify').onsubmit=e=>{
  e.preventDefault();if(!doc?.channel.canLink || doc.channel.yt)return;
  const input=$('analytics-id'),id=channelIdFromInput(input.value);
  if(!id){input.setCustomValidity('Dán mã kênh bắt đầu bằng UC hoặc liên kết YouTube có /channel/UC…');input.reportValidity();return;}
  sessionStorage.setItem(draftKey(channel),id);bindingErrors.delete(channel);input.value='';analytics();checkAnalyticsTarget();
};
$('analytics-id').oninput=e=>e.target.setCustomValidity('');
$('analytics-change').onclick=()=>{
  sessionStorage.removeItem(draftKey(channel));bindingErrors.delete(channel);analytics();$('analytics-id').focus();
};
$('analytics-retry').onclick=()=>{bindingErrors.delete(channel);analytics();checkAnalyticsTarget();};
function syncButton(){
  const loading=syncRequests.has(channel),button=$('sync');
  button.disabled=!doc || loading;
  button.setAttribute('aria-busy',String(loading));
  button.querySelector('span').textContent=loading?'Đang đồng bộ…':canReadAnalytics(doc)?'Đồng bộ số liệu':'Kết nối YouTube';
}
const monitorMenu=$('monitor-menu');
function toggleMonitorMenu(open){
  $('monitor-nav').classList.toggle('is-open',open);
  monitorMenu.setAttribute('aria-expanded',String(open));
}
monitorMenu.onclick=()=>toggleMonitorMenu(monitorMenu.getAttribute('aria-expanded')!=='true');
$('monitor-nav').addEventListener('click',event=>{if(event.target.closest('a'))toggleMonitorMenu(false);});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape' && monitorMenu.getAttribute('aria-expanded')==='true'){
    toggleMonitorMenu(false);monitorMenu.focus();
  }
});
function navigate(){
  const view=location.hash.slice(1).split('/')[0];
  page=Object.hasOwn(pages,view)?view:'overview';$('heading').textContent=pages[page];
  $('channel-window').href='/control-room?channel='+encodeURIComponent(channel)+'#'+page;
  $('channel-window').hidden=!doc;
  const analyticsLink=$('channel-analytics'),youtubeId=doc?.channel.yt;
  analyticsLink.hidden=!/^UC[\w-]{22}$/.test(youtubeId||'');
  if(analyticsLink.hidden)analyticsLink.removeAttribute('href');
  else analyticsLink.href='https://studio.youtube.com/channel/'+youtubeId+'/analytics/tab-overview/period-default';
  $('sync').hidden=page==='radar' || globalViews.has(page);
  const mainEl=document.querySelector('.shell > main');
  if(mainEl)mainEl.toggleAttribute('data-global-view',globalViews.has(page));
  const sysFold=$('side-system-fold');
  if(sysFold && systemViews.has(page))sysFold.open=true;
  for(const key of Object.keys(pages))$(key).hidden=key!==page;
  for(const n of document.querySelectorAll('[data-view]'))n.setAttribute('aria-current',n.dataset.view===page?'page':'false');
  if(page!=='analytics')analyticsConsent(null);
  if(page!=='posting'){postingHub?.pauseVideo();$('post-preview').querySelector('video')?.pause();}
  if(doc)({overview,portfolio:()=>radarAutopilot.refreshPortfolio(),inbox:()=>inboxReview.refreshInbox(),review:()=>inboxReview.refreshReview(),analytics:()=>{analytics();radarAutopilot.refreshAnalyticsGrowth();},library,posting,pipeline:()=>{pipeline();radarAutopilot.refreshWorkflowStudio(false);observability.refreshSceneDag();},radar:()=>{radar();radarAutopilot.refreshDailyRadar();},plan,fleet:()=>{fleetPanel.refresh();observability.refreshFleetObservability();},chrome:()=>manageChrome(doc.channel,false,expiredGrant(doc.observation.error))})[page]();
}
function mountGoogleRecovery(root) {
  const select=consentLinks(root),guide=root.querySelector('details');
  let previous='';
  root.querySelector('[data-close-guide]').onclick=()=>{guide.open=false;guide.querySelector('summary').focus();};
  return (channel,error='')=>{
    const visible=Boolean(channel?.yt && /hết hạn|thu hồi|invalid_grant/i.test(error));
    select(visible?channel:null);root.hidden=!visible;
    if(!visible || previous!==channel?.id)guide.open=false;
    previous=channel?.id;
    if(visible){
      root.querySelector('[data-account]').textContent=channel.title+' ('+channel.yt+')';
      root.querySelector('[data-settings]').href='/fieldnotes?'+new URLSearchParams({panel:'youtube',channel:channel.yt,workspace:channel.id})+'#yt-setup';
    }
  };
}

function notice(t){$('notice').textContent=t;$('notice').hidden=!t;}
const channelStudio=$('channel-studio');
channelStudio.addEventListener('click',async()=>{
  const target=doc?.channel.id;
  if(!target || channel!==target)return;
  channelStudio.disabled=true;
  try{
    if(!getChromeSettings)throw Error('Chưa kết nối được dịch vụ hồ sơ Chrome.');
    const {settings,profiles,supportsUnlinkedStudio}=await getChromeSettings(target);
    if(channel!==target)return;
    if(settings.mode==='existing' && !profiles.some(profile=>profile.key===settings.profile)){
      location.hash='chrome';notice('Chọn và lưu hồ sơ Chrome cho kênh trước khi mở Studio.');return;
    }
    if(!doc.channel.yt && !supportsUnlinkedStudio){location.hash='analytics';return;}
    const result=await launchChannelChrome({channel:target,revision:settings.revision,target:'studio'});
    if(!result.opened)throw Error('Chưa mở được YouTube Studio của kênh.');
  }catch(error){if(channel===target)notice(error.message);}
  finally{channelStudio.disabled=false;}
});
let pendingLoad=0;
async function load(force=false){
  const seq=++requestId;pendingLoad=seq;
  try{
    const query=new URLSearchParams({channel});
    if(planDay)query.set('day',planDay);
    const res=await fetch('/api/studio/control-room?'+query,{cache:'no-store'});
    if(!res.ok)throw Error('Không đọc được kênh ('+res.status+').');
    const data=await res.json();if(seq!==requestId)return;
    if (channel==='abyss-fieldnotes' && !data.rows.some(row=>row.label)) {
      const series=await packagedSeries();
      if(seq!==requestId)return;
      for(const ep of series){
        const posting='/fieldnotes?episode='+encodeURIComponent(ep.id);
        const row=data.rows.find(row=>row.episode===ep.id || row.title===ep.title);
        const local={episode:ep.id,label:ep.label,art:'/'+ep.pack.thumbnails[0].path,review:'/'+ep.review,posting};
        if(row)Object.assign(row,local);
        else data.rows.push({...local,title:ep.title,at:ep.preparedAt,status:'local',source:'checkpoint',views:null});
        const project=data.workplan?.projects.find(p=>p.id===ep.id);
        if(project)Object.assign(project,{label:ep.label,posting});
      }
    }
    {
      try{
        const response=await fetch('/production/visual-lab/posting/'+encodeURIComponent(channel)+'.json',{cache:'no-store'});
        if(response.ok){
          const shelf=await response.json();
          if(shelf.channel!==data.channel.id)throw Error('Sai kênh trong gói đăng.');
          data.postingShelf=shelf.episodes;
          for(const [episode,pack] of Object.entries(shelf.episodes)){
            const project=data.workplan?.projects?.find(p=>p.id===episode);
            let row=data.rows.find(item=>item.episode===episode);
            if(!row){
              const publicRows=data.rows.filter(item=>!item.episode && item.status==='public');
              if(project?.links?.long)row=publicRows.find(item=>item.id===project.links.long);
              else if(Object.values(shelf.episodes).filter(item=>item.title===pack.title).length===1){
                const matches=publicRows.filter(item=>item.title===pack.title);
                if(matches.length===1)row=matches[0];
              }
              if(row)row.episode=episode;
            }
            const posting='#posting/'+episode;
            if(!row){
              row={episode,title:pack.title,status:'local'};
              data.rows.push(row);
            }
            if(!row.localArchived){
              row.posting=posting;
              if(pack.covers?.[0])row.art ||= '/'+pack.covers[0];
              if(pack.label)row.label ||= pack.label;
            }
            if(project && !row.localArchived)project.posting=posting;
          }
        }else if(response.status!==404)throw Error('Chưa đọc được danh mục gói đăng.');
      }catch(e){data.postingError=e.message;}
      if(seq!==requestId)return;
    }
    // Older running services may return the first archived prototype as the series checkpoint.
    if(channel==='abyss-fieldnotes' && /^S\d{2}E\d{2}$/.test(data.checkpoint?.episode)){
      const release=data.rows.find(row=>row.episode===data.checkpoint.episode && row.label && reviewPath(row.review));
      if(release?.review)data.checkpoint.review=release.review;
    }
    if(channel==='abyss-fieldnotes' && data.channel.authorized && !Object.hasOwn(data,'planning') && location.port==='4320'){
      if(!compatibilityReport || Date.now()-compatibilityReport.checked>60000){
        const response=await fetch('/api/studio/youtube/report?day=latest&channel='+encodeURIComponent(data.channel.yt),{cache:'no-store'});
        const report=response.ok?await response.json():null;
        if(seq!==requestId)return;
        const pack=report?.channelId===data.channel.yt && report.operationsLocal;
        if(pack?.file && compatibilityReport?.stamp!==pack.plan.exportedAt){
          const bytes=Uint8Array.from(atob(pack.file),c=>c.charCodeAt(0));
          if(planFileUrl!==planDownload)URL.revokeObjectURL(planFileUrl);
          planFileUrl=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
        }
        if(pack)compatibilityReport={checked:Date.now(),stamp:pack.plan.exportedAt,plan:pack.plan};
      }
      if(compatibilityReport){
        const snapshot=compatibilityReport.plan;
        const byId=new Map(snapshot.videos.map(v=>[v.id,v]));
        data.planning={...snapshot,observed:data.observation.at,queue:data.checkpoint?.queue||[],
          videos:data.rows.filter(v=>v.status==='public').map(v=>({...byId.get(v.id),id:v.id,episode:v.episode,title:v.title,views:v.views}))};
      }
    }
    else if(compatibilityReport){
      URL.revokeObjectURL(planFileUrl);compatibilityReport=null;planFileUrl=planDownload;
    }
    const selected=data.channels.find(c=>c.id===channel);
    const boardUrl=selected?.boardId?'/?board='+encodeURIComponent(selected.boardId):'/?workspace='+encodeURIComponent(channel);
    for(const link of document.querySelectorAll('[data-board-link]'))link.href=boardUrl+'#channels';
    for(const link of document.querySelectorAll('[data-youtube-settings]'))link.href=data.channel.yt?
      '/fieldnotes?'+new URLSearchParams({panel:'youtube',channel:data.channel.yt,workspace:channel})+'#yt-setup':'#analytics';
    if($('posting-tools'))$('posting-tools').hidden=channel!=='abyss-fieldnotes';
    channelStudio.hidden=false;
    sessionStorage.setItem('abyss:monitor:channel',channel);
    if(!new URLSearchParams(location.search).has('channel'))history.replaceState(null,'','?channel='+encodeURIComponent(channel)+location.hash);
    const sig=JSON.stringify({...data,now:null,scheduler:{...data.scheduler,at:null}});
    const stale=data.observation.at && Date.now()-Date.parse(data.observation.at)>30*60000;
    $('signal').className='signal online';$('signal').textContent='App trực tuyến · '+new Date(data.now).toLocaleTimeString('vi-VN');
    notice(syncMessages.get(channel) || data.observation.error || (stale?'Nguồn YouTube đã quá 30 phút kể từ lần đọc thành công.':''));
    googleRecovery(data.channel,data.observation.error);
    doc=data;
    if(force||sig!==version){version=sig;
      const normName=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,'');
      const optionItems=doc.channels.map(c=>{
        const showSlug=c.slug && normName(c.title)!==normName(c.slug) && normName(c.title.replace(/&/g,'and'))!==normName(c.slug) && (c.nameSource==='youtube_oauth' || c.nameSource==='youtube_observed' || (c.localName && normName(c.localName)!==normName(c.title)));
        return {value:c.id,label:showSlug?`${c.title} (${c.slug})`:c.title};
      });
      if(doc.channel.archived && !optionItems.some(o=>o.value===doc.channel.id)){
        optionItems.push({value:doc.channel.id,label:`${doc.channel.title} (Lưu trữ)`});
      }
      morphOptions($('channel'),optionItems,channel);
      $('channel-name').textContent=doc.channel.title;
      const metaStrip=$('channel-meta-strip');
      if(metaStrip){
        const parts=[];
        if(doc.channel.slug)parts.push(`<code class="cm2-slug-chip">${esc(doc.channel.slug)}</code>`);
        if(doc.channel.youtubeHandle)parts.push(`<span class="cm2-handle-pill">${esc(doc.channel.youtubeHandle)}</span>`);
        if(doc.channel.authorized)parts.push('<span class="badge b-public">YouTube OAuth</span>');
        if(doc.channel.scheduleSummary?.cadenceLabel)parts.push(`<span class="badge">${esc(doc.channel.scheduleSummary.cadenceLabel)}</span>`);
        metaStrip.innerHTML=parts.join(' ');
      }
      const navBadge=$('portfolio-nav-badge');
      if(navBadge){navBadge.textContent=String(doc.channels.length);navBadge.hidden=!doc.channels.length;}
      const archBanner=$('archived-banner');
      if(archBanner)archBanner.hidden=!doc.channel.archived;
      const src=doc.observation.source==='api'?'YouTube Data API':doc.observation.source==='feed'?'Feed YouTube':'Chưa có nguồn YouTube';
      $('fresh').textContent=src+' · Lần đọc thành công '+date(doc.observation.at)+' · Đồng bộ thời gian thực qua SSE (/api/events)'+(doc.analytics?.end?' · Analytics đến '+doc.analytics.end:'');
      navigate();
    }
  if(page==='radar'){readPeers();radarAutopilot.refreshDailyRadar();}
  if(page==='portfolio')radarAutopilot.refreshPortfolio();
  if(page==='inbox')inboxReview.refreshInbox();
  if(page==='review')inboxReview.refreshReview();
  if(page==='pipeline'){radarAutopilot.refreshWorkflowStudio(false);observability.refreshSceneDag();}
  if(page==='chrome')manageChrome.refresh?.();
  if(page==='fleet'){fleetPanel.refresh();observability.refreshFleetObservability();}
    if(page==='analytics'){checkAnalyticsTarget();radarAutopilot.refreshAnalyticsGrowth();}
    syncButton();
  }catch(err){if(seq!==requestId)return;$('signal').className='signal';$('signal').textContent='Mất kết nối';notice(err.message);}
  finally{if(seq===pendingLoad)pendingLoad=0;}
}
$('channel').addEventListener('change',e=>{
  $('peer-watch').hidden=true;peerReadAt=0;radarChannel='';
  googleRecovery(null);manageChrome(null);analyticsConsent(null);
  $('analytics-id').value='';$('analytics-id').setCustomValidity('');
  $('analytics').inert=true;$('analytics-state').textContent='Đang đọc kênh…';$('analytics-hint').textContent='';
  for(const id of ['analytics-identify','analytics-consent','analytics-period','analytics-report','analytics-public','analytics-retry','analytics-change'])$(id).hidden=true;
  $('analytics-feedback').textContent='';
  postingVersion='';postingHub?.reset();$('post-content').hidden=true;$('post-episode').replaceChildren();$('post-feedback').textContent='';$('post-empty').textContent='';
  $('post-preview').replaceChildren();
  $('channel-analytics').hidden=true;$('channel-analytics').removeAttribute('href');
  channelStudio.hidden=true;
  channel=e.target.value;$('channel-name').textContent=e.target.selectedOptions[0]?.textContent || channel;doc=null;version='';syncButton();$('search').value='';$('status').value='';
  for(const link of document.querySelectorAll('[data-board-link]'))link.href='/?workspace='+encodeURIComponent(channel)+'#channels';
  for(const link of document.querySelectorAll('[data-youtube-settings]'))link.href='#analytics';
  $('channel-window').hidden=true;document.querySelector('.channel-links').open=false;
  for(const fold of document.querySelectorAll('#pipeline details'))fold.open=false;
  $('queue-more').hidden=true;$('queue-count').textContent='';
  workplan.clear();planDay='';$('plan-report').hidden=true;$('plan-report').open=false;
  const viewHash=location.hash.startsWith('#posting/')?'#posting':location.hash;
  history.replaceState(null,'','?channel='+encodeURIComponent(channel)+viewHash);
  for(const id of ['kpis','feature','performance','recent','videos','progress','automation','track','queue','fresh','plan-content'])$(id).replaceChildren();
  load();
});
async function syncSources(publicOnly){
  if(!doc || syncRequests.has(channel))return;
  if(!publicOnly && !canReadAnalytics(doc)){
    location.hash='analytics';analytics();
    ($('analytics-identify').hidden?$('analytics-consent').querySelector('button'):$('analytics-id')).focus();
    return;
  }
  const workspace=channel,c=doc.channel;
  syncRequests.add(workspace);syncMessages.delete(workspace);syncButton();$('analytics-public').disabled=true;
  const observation=async()=>{
    const r=await fetch('/api/studio/control-room/sync',{method:'POST',headers:{'Content-Type':'application/json','X-Abyss-Client':'1'},body:JSON.stringify({channel:workspace})});
    if(!r.ok)throw Error((await r.json()).error||'Chưa cập nhật được nguồn video.');
    return 'Đã cập nhật danh mục video.';
  };
  try{
    const jobs=[observation()];
    if(!publicOnly)jobs.push(syncYoutubeAnalytics(c.yt).then(()=>'Đã gửi yêu cầu cập nhật báo cáo Analytics.'));
    const results=await Promise.allSettled(jobs);
    const message=results.map(r=>r.status==='fulfilled'?r.value:r.reason.message).join(' ');
    syncMessages.set(workspace,message);
    setTimeout(()=>{if(syncMessages.get(workspace)===message){syncMessages.delete(workspace);if(workspace===channel)load(true);}},30000);
    if(workspace===channel)await load(true);
  }finally{syncRequests.delete(workspace);if(workspace===channel){syncButton();$('analytics-public').disabled=false;}}
}
$('sync').onclick=()=>syncSources(false);
$('cm2-quick-add')?.addEventListener('click',()=>channelMgrUI.openCreateModal());
$('edit-current-channel')?.addEventListener('click',()=>{if(doc?.channel?.id)channelMgrUI.openEditModal(doc.channel.id);});
$('sync-yt-names')?.addEventListener('click',async()=>{
  const btn=$('sync-yt-names');
  if(!btn || btn.disabled)return;
  btn.disabled=true;
  try{await channelMgrUI.syncYoutubeNames();}finally{btn.disabled=false;}
});
$('archived-banner-restore')?.addEventListener('click',async()=>{
  if(doc?.channel?.id)await channelMgrUI.restoreChannel(doc.channel.id);
});
$('analytics-public').onclick=()=>syncSources(true);
$('search').addEventListener('input',()=>doc&&library());$('status').addEventListener('change',()=>doc&&library());
$('videos').addEventListener('click',async event=>{
  const id=event.target.closest('[data-preview]')?.dataset.preview;
  const row=id && doc?.rows.find(v=>v.id===id && v.episode && v.status==='public');
  if(!row)return;
  const context={...row,channel};
  try {
    const {reviewMedia}=await import('./published-media-ui.js');
    if(channel===context.channel)await reviewMedia(context,()=>load(true));
  } catch {
    if(channel!==context.channel)return;
    const dialog=$('media-review');
    $('media-scope').textContent=context.channel+' · '+row.episode+' · '+row.title;
    $('media-state').textContent='Dịch vụ đang mở dùng bản trước. Từ E:\\YOUTUBE, chạy lệnh bên dưới để xem danh sách MP4 và dung lượng có thể thu hồi.';
    $('media-files').textContent='python -X utf8 abyss-studio/scripts/published_media.py '+context.channel+' '+row.episode+' '+id;
    $('media-retire').hidden=true;
    $('media-close').onclick=()=>dialog.close();
    if(!dialog.open)dialog.showModal();
  }
});
document.addEventListener('error',e=>{const i=e.target;if(i instanceof HTMLImageElement && i.dataset.fallback){const src=i.dataset.fallback;delete i.dataset.fallback;i.src=src;}},true);
$('radar-scope').addEventListener('change',()=>{if(doc)radar();});
function pollMonitor(){if(!document.hidden && !pendingLoad)load();}
let sseReloadTimer=null;
onStudioEvent(['monitor','youtube','channels','autopilot'],()=>{
  if(document.hidden || pendingLoad)return;
  if(sseReloadTimer)clearTimeout(sseReloadTimer);
  sseReloadTimer=setTimeout(()=>{sseReloadTimer=null;load();},220);
});
onStudioEvent('sse',ev=>{
  if(ev.state==='online' && doc){$('signal').className='signal online';$('signal').textContent='SSE trực tiếp · '+new Date().toLocaleTimeString('vi-VN');}
});
document.addEventListener('visibilitychange',pollMonitor);
window.addEventListener('hashchange',navigate);navigate();load();
setInterval(()=>{if(!getSseStatus().online)pollMonitor();},30000);
