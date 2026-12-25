import {mountCompetitors} from './competitors.js';
const {mountChannelManagerUI}=await import('./channel-manager-ui.js').catch(()=>({
 mountChannelManagerUI:()=>null
}));
const $=s=>document.querySelector(s);
const panel=$('#panel-channels'),dialog=$('#channel-edit');
const stages={todo:'Cần làm',doing:'Đang làm',review:'Chờ duyệt',done:'Hoàn thành'};
const colors={sea:'Ngọc',iris:'Tím',sun:'Hổ phách',rose:'Hồng',blue:'Lam'};
const priorities={high:'Cao',normal:'Thường',low:'Thấp'};
const laneColors={todo:'#78909c',doing:'#4383ae',review:'#c68c36',done:'#518568'};
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fold=v=>String(v).toLocaleLowerCase('vi').normalize('NFD').replace(/\p{M}/gu,'').replaceAll('đ','d');
const options=(map,selected)=>Object.entries(map).map(([v,l])=>`<option value="${esc(v)}" ${v===selected?'selected':''}>${esc(l)}</option>`).join('');
const query=new URLSearchParams(location.search);
let selected=query.has('workspace')?'workspace:'+query.get('workspace'):query.get('board')||sessionStorage.getItem('abyss:board:channel')||'all';
let board=null,catalog=[],archivedWorkspaces=[],catalogAt=0,editing=null,epoch=0;
let layout=localStorage.getItem('abyss:board:layout')==='list'?'list':'kanban';
let lastShelf='';
const covers=new Set(['abyss-fieldnotes','pip-and-plunk','robolox','second-bell','weather-casebook']);
const legacyBriefs=new Map();
const glyph=name=>`<svg class="ui-icon" aria-hidden="true"><use href="/ui-icons.svg#${name}"></use></svg>`;
sessionStorage.setItem('abyss:board:channel',selected);
const drawRivals=mountCompetitors({esc,get:()=>({board,selected}),accept:b=>{++epoch;board=b;draw()},reload:load,newTask:draft=>edit('task',null,'todo',draft)});
const channelMgrUI=mountChannelManagerUI?mountChannelManagerUI({
 onChanged:async(nextActive=null,retiredId=null)=>{
  catalogAt=0;
  if(retiredId && (selected===retiredId || selected==='workspace:'+retiredId || currentMonitor()?.id===retiredId)){
   selected=nextActive?'workspace:'+nextActive:'all';
   sessionStorage.setItem('abyss:board:channel',selected);
  }
  await load();
 },
 onSwitchChannel:slug=>{
  if(slug){selectChannel('workspace:'+slug);load();}
 },
 onNotify:(msg)=>{$('#board-message').textContent=msg||'';},
}):null;
function selectChannel(id){
 selected=id;sessionStorage.setItem('abyss:board:channel',id);
 const url=new URL(location.href);
 url.searchParams.delete('workspace');url.searchParams.delete('board');
 if(id.startsWith('workspace:'))url.searchParams.set('workspace',id.slice(10));
 else url.searchParams.set('board',id);
 history.replaceState(null,'',url);
 $('#board-query').value='';$('#board-priority').value='';
 $('#board-history').open=false;$('#board-research').open=false;draw();
}
function matchWorkspaceForBoard(ch){
 return catalog.find(c=>c.boardId===ch.id || (ch.slug && c.slug===ch.slug) || c.title===ch.name || c.localName===ch.name);
}
function channelTile({id,workspace,name,color,count}){
 const displayTitle=workspace?.title||name;
 const initials=displayTitle.trim().split(/\s+/).filter(w=>/[\p{L}\p{N}]/u.test(w)).slice(0,2).map(word=>Array.from(word)[0]).join('').toUpperCase();
 const art=covers.has(workspace?.id)
   ? `<svg class="cover-art" viewBox="0 0 400 164" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><use href="/channel-covers.svg#cover-${workspace.id}"></use></svg>`
   : `<span class="cover-initials" aria-hidden="true">${esc(initials)}</span>`;
 const info=count===null?'Hồ sơ sản xuất':count+' việc mở';
 const episode=workspace?.checkpoint?.episode;
 const cadence=workspace?.scheduleSummary?.enabled?workspace.scheduleSummary.cadenceLabel:'';
 const slugNote=workspace?.slug && workspace.slug!==displayTitle.toLowerCase()?workspace.slug:'';
 return `<button type="button" class="channel-tile" data-channel="${esc(id)}" data-color="${esc(color||workspace?.color||'sea')}" aria-pressed="${id===selected}">
  <span class="tile-art">${art}<span class="tile-check">${glyph('check')}</span></span>
  <span class="tile-body"><strong>${esc(displayTitle)}</strong><small>${episode?esc(episode)+' · ':''}${esc(info)}${slugNote?' · '+esc(slugNote):''}</small>${cadence?`<small style="color:var(--accent-teal)">${esc(cadence)}</small>`:''}</span>
 </button>`;
}
function renderPortfolio(unlinked){
 const open=new Map();
 for(const task of board.tasks)if(task.stage!=='done')open.set(task.channelId,(open.get(task.channelId)||0)+1);
 const activeBoardChannels=board.channels.filter(ch=>!ch.archived);
 const entries=activeBoardChannels.map(ch=>{
   const workspace=matchWorkspaceForBoard(ch);
   return {id:ch.id,workspace,name:ch.youtubeTitle||ch.name,color:ch.color,count:open.get(ch.id)||0};
 });
 for(const workspace of unlinked)entries.push({id:'workspace:'+workspace.id,workspace,name:workspace.title,color:workspace.color,count:null});
 const shelf=$('#channel-shelf'),html=entries.map(channelTile).join('');
 if(lastShelf!==html){
   const focus=shelf.contains(document.activeElement)?document.activeElement.dataset.channel:null;
   shelf.innerHTML=html;lastShelf=html;
   if(focus)shelf.querySelector(`[data-channel="${CSS.escape(focus)}"]`)?.focus({preventScroll:true});
 }
 $('#portfolio-count').textContent=entries.length;
 $('.scope-all').setAttribute('aria-pressed',String(selected==='all'));
 const openCount=board.tasks.filter(t=>t.stage!=='done').length;
 $('#channel-summary').textContent=entries.length+' kênh đang chạy · '+openCount+' công việc đang mở'+(archivedWorkspaces.length?' · '+archivedWorkspaces.length+' lưu trữ':'');
 const archBox=$('#board-archived-channels'),archList=$('#board-archived-list'),archSum=$('#board-archived-summary');
 if(archBox && archList){
   archBox.hidden=archivedWorkspaces.length===0;
   if(archSum)archSum.textContent=`Kênh đã lưu trữ (${archivedWorkspaces.length}) — dữ liệu gốc trong production/ vẫn an toàn 100%`;
   archList.innerHTML=archivedWorkspaces.map(a=>`<div class="cm2-archived-row"><div><strong>${esc(a.title)}</strong> ${a.slug?`<code class="cm2-slug-chip">${esc(a.slug)}</code>`:''}<small style="display:block;color:var(--soft)">${esc(a.checkpoint?.episode||'—')}${a.archivedReason?' · '+esc(a.archivedReason):''}</small></div><div style="display:flex;gap:8px"><button type="button" class="quiet" data-board-restore="${esc(a.id)}">Khôi phục</button><button type="button" class="quiet cm2-btn-subtle-danger" data-board-delete="${esc(a.id)}">Gỡ khỏi App</button></div></div>`).join('');
 }
}
function showBrief(cp){
 $('#channel-brief').hidden=!cp?.episode;
 if(!cp?.episode)return;
 $('#brief-episode').textContent='Tập hiện hành · '+cp.episode;
 $('#brief-title').textContent=cp.title || cp.episode;
 $('#brief-next').textContent=cp.next || '';
}
function channelBrief(monitor){
 if(!monitor || Object.hasOwn(monitor,'checkpoint')){showBrief(monitor?.checkpoint);return;}
 // Services started before the workspace summary was added supply it on the monitor route.
 const id=monitor.id,cached=legacyBriefs.get(id);
 showBrief(cached?.checkpoint);
 if(cached && Date.now()-cached.at<60000)return;
 const entry={at:Date.now(),checkpoint:cached?.checkpoint};legacyBriefs.set(id,entry);
 fetch('/api/studio/control-room?channel='+encodeURIComponent(id),{cache:'no-store'})
   .then(async response=>{
     if(!response.ok)return;
     const data=await response.json();
     if(data.channel?.id!==id || legacyBriefs.get(id)!==entry)return;
     entry.checkpoint=data.checkpoint;
     if(selected==='workspace:'+id || selected===monitor.boardId || board?.channels.find(c=>c.id===selected)?.name===monitor.title)showBrief(entry.checkpoint);
   }).catch(()=>{});
}
function drawnTask(t,c){
 const today=new Date().toLocaleDateString('sv-SE'),due=t.due?t.due.split('-').reverse().join('/'):'';
 return `<button class="board-card" data-task="${esc(t.id)}"><small class="task-channel" data-color="${esc(c.color)}">${esc(selected==='all'?c.name:(t.niche||c.niche))}</small><b>${esc(t.title)}</b><footer>${t.priority==='high'?'<span class="urgent">Ưu tiên cao</span>':''}${due?`<span class="${t.due<today&&t.stage!=='done'?'overdue':''}">${t.due<today&&t.stage!=='done'?'Quá hạn · ':''}${due}</span>`:''}${t.owner?`<span>${esc(t.owner)}</span>`:''}</footer></button>`;
}
function channelReview(ch){
 if(!ch)return null;
 if(ch.id==='abyss')return board.review;
 const reviews=board.tasks.filter(t=>t.channelId===ch.id&&t.stage==='review')
   .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
 for(const task of reviews){
  const url=task.notes?.match(/#watch=(\/production\/episodes\/[\w-]+\/(?:[\w-]+\/)+review\.html)(?=$|[\s)])/u)?.[1];
  if(url)return {title:task.title,url};
 }
 return null;
}
function monitorLinks(workspace){
 const id=workspace || (selected==='all'?sessionStorage.getItem('abyss:monitor:channel'):null);
 for(const link of document.querySelectorAll('[data-monitor]')){
  if(!id && selected!=='all'){link.removeAttribute('href');continue;}
  link.href='/control-room'+(id?'?channel='+encodeURIComponent(id):'')+'#'+link.dataset.monitor;
 }
}
function currentMonitor(){
 const ch=board?.channels.find(c=>c.id===selected);
 return catalog.find(c=>'workspace:'+c.id===selected || (ch && (c.boardId===ch.id || (ch.slug && c.slug===ch.slug) || c.title===ch.name || c.localName===ch.name)));
}
function draw(){
 if(!board)return;
 const workspace=catalog.find(c=>'workspace:'+c.id===selected);
 if(workspace){
  const linked=board.channels.find(c=>!c.archived && (c.id===workspace.boardId||(c.slug&&c.slug===workspace.slug)||c.name===workspace.title||c.name===workspace.localName));
  if(linked){selected=linked.id;sessionStorage.setItem('abyss:board:channel',selected);}
 }
 const activeBoardChannels=board.channels.filter(c=>!c.archived);
 const ch=activeBoardChannels.find(c=>c.id===selected),byId=new Map(board.channels.map(c=>[c.id,c]));
 const monitor=workspace||currentMonitor();
 const all=selected==='all',missing=!ch&&!all;
 const scope=board.tasks.filter(t=>all||t.channelId===selected);
 const unlinked=catalog.filter(c=>!activeBoardChannels.some(b=>b.id===c.boardId||(b.slug&&b.slug===c.slug)||b.name===c.title||b.name===c.localName));
 renderPortfolio(unlinked);
 channelBrief(monitor);
 $('#board-name').textContent=monitor?.title||ch?.youtubeTitle||ch?.name||(all?'Tất cả công việc':'Bảng kênh');
 const badgeHost=$('#board-channel-badges');
 if(badgeHost){
  const bits=[];
  if(monitor?.slug)bits.push(`<code class="cm2-slug-chip">${esc(monitor.slug)}</code>`);
  if(monitor?.youtubeHandle)bits.push(`<span class="cm2-handle-pill">${esc(monitor.youtubeHandle)}</span>`);
  if(monitor?.authorized)bits.push('<span class="badge b-public">YouTube OAuth</span>');
  if(monitor?.scheduleSummary?.cadenceLabel)bits.push(`<span class="badge">${esc(monitor.scheduleSummary.cadenceLabel)}</span>`);
  badgeHost.innerHTML=bits.join(' ');
 }
 $('#board-meta').textContent=missing?'':scope.filter(t=>t.stage==='review').length+' chờ duyệt · '+scope.filter(t=>t.stage==='done').length+' đã hoàn thành';
 $('#board-shortcuts').hidden=!monitor;
 if(monitor)sessionStorage.setItem('abyss:monitor:channel',monitor.id);
 monitorLinks(monitor?.id);
 $('#board-missing').hidden=!missing;
 $('#board-missing').textContent=workspace?'Kênh này chưa có bảng công việc. Chọn “+ Thêm kênh mới” hoặc “Sửa kênh” để bắt đầu.':'Chưa tìm thấy bảng. Chọn lại kênh trong danh sách.';
 $('#board-work').hidden=missing;
 $('.channel-head [data-new-task]').disabled=missing;
 $('#edit-channel').hidden=!ch && !monitor;
 const retireBtn=$('#retire-channel');
 if(retireBtn)retireBtn.hidden=!ch && !monitor;
 if(missing){
  for(const id of ['board-lanes','board-list','board-done','rival-list'])$('#'+id).replaceChildren();
  $('#board-review').hidden=true;
  return;
 }
 renderTasks(scope,byId);
 const review=channelReview(ch);
 $('#board-review').hidden=!review;
 if(review){
  $('#board-review small').textContent=(ch?.name||'Abyss Fieldnotes')+' · Phòng xem';
  $('#board-review-link').href='#watch='+review.url;
  $('#board-review-link').textContent=review.kind==='full_episode'?'Xem toàn tập →':'Xem mẫu →';
  const posting=$('#board-posting-link');
  const episode=(!ch||ch.id==='abyss')&&review.kind==='full_episode'&&review.url.match(/^\/production\/episodes\/(D\d{3})\//)?.[1];
  posting.hidden=!episode;
  if(episode)posting.href='/fieldnotes?episode='+episode;
  else posting.removeAttribute('href');
  $('#board-review-title').textContent=review.title;
  const poster=$('#board-review-image');
  poster.hidden=!review.poster;
  if(review.poster)poster.src=review.poster;
  else poster.removeAttribute('src');
 }
 drawRivals();
}
function renderTasks(scope,byId){
 const cut=fold($('#board-query').value.trim()),prio=$('#board-priority').value;
 const tasks=scope.filter(t=>(!prio||t.priority===prio)&&fold([t.title,t.owner,t.niche,byId.get(t.channelId)?.niche,byId.get(t.channelId)?.name,t.notes].join(' ')).includes(cut));
 tasks.sort((a,b)=>Number(b.priority==='high')-Number(a.priority==='high')||(a.due||'9999').localeCompare(b.due||'9999')||b.updatedAt.localeCompare(a.updatedAt));
 $('#board-lanes').hidden=layout!=='kanban';
 $('#board-list').hidden=layout!=='list';
 for(const toggle of panel.querySelectorAll('[data-layout]'))toggle.setAttribute('aria-pressed',String(toggle.dataset.layout===layout));
 if(layout==='list'){
  $('#board-lanes').replaceChildren();
  drawTaskList(tasks.filter(t=>t.stage!=='done'),byId);
 }else{
  $('#board-list').replaceChildren();
  $('#board-lanes').innerHTML=['todo','doing','review'].map(stage=>{
   const items=tasks.filter(t=>t.stage===stage);
   const cards=items.map(t=>drawnTask(t,byId.get(t.channelId))).join('');
   const empty=cut||prio?'Không có việc khớp bộ lọc.':'Chưa có công việc.';
   return `<section class="board-lane" style="--lane:${laneColors[stage]}">
    <h3>${stages[stage]}<span>${items.length}</span></h3>
    ${cards || '<p class="lane-empty">'+empty+'</p>'}
    <button class="lane-add" data-new-task="${stage}" aria-label="Thêm việc vào ${stages[stage]}">+ Thêm việc</button>
   </section>`;
  }).join('');
 }
 const done=tasks.filter(t=>t.stage==='done').sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
 $('#board-done-count').textContent=done.length;
 $('#board-done').innerHTML=done.map(t=>drawnTask(t,byId.get(t.channelId))).join('')||'<p>Chưa có việc hoàn thành khớp bộ lọc.</p>';
 if(cut||prio)$('#board-message').textContent=tasks.length+' công việc khớp bộ lọc.';
}
function refreshTasks(){
 if(!board || $('#board-work').hidden)return;
 const scope=selected==='all'?board.tasks:board.tasks.filter(t=>t.channelId===selected);
 renderTasks(scope,new Map(board.channels.map(c=>[c.id,c])));
}
function drawTaskList(tasks,byId){
 const target=$('#board-list');
 if(!tasks.length){target.innerHTML='<p class="lane-empty">Không có việc đang mở khớp với lựa chọn.</p>';return;}
 const rows=tasks.map(t=>{
   const owner=t.owner || '—',due=t.due?t.due.split('-').reverse().join('/'):'—';
   return `<tr><td><button class="list-task" data-task="${esc(t.id)}">${esc(t.title)}</button><small>${esc(byId.get(t.channelId)?.name)}</small></td>
   <td><span class="stage-label" style="--lane:${laneColors[t.stage]}">${esc(stages[t.stage])}</span></td>
   <td>${esc(priorities[t.priority])}</td><td>${esc(owner)}</td><td>${esc(due)}</td></tr>`;
 }).join('');
 target.innerHTML=`<table aria-label="Danh sách việc đang mở"><thead><tr><th>Công việc</th><th>Trạng thái</th><th>Ưu tiên</th><th>Phụ trách</th><th>Hạn</th></tr></thead><tbody>${rows}</tbody></table>`;
}
function boardSync(message,stale=false){
 if(panel.hidden)return;
 $('#sync-status').textContent=message;$('.sync').classList.toggle('stale',stale);
}
async function load(){
 if(panel.hidden && (board || selected==='all' || selected.startsWith('workspace:')))return;
 const e=++epoch;
 try{
  const r=await fetch('/api/studio/channels',{cache:'no-store'});
  if(!r.ok)throw Error('Chưa tải được bảng kênh.');
  const b=await r.json();if(e!==epoch)return;
  boardSync('Đã cập nhật · '+new Date().toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit'}));
  const changed=JSON.stringify(b)!==JSON.stringify(board);
  if(JSON.stringify(b.channels)!==JSON.stringify(board?.channels))catalogAt=0;
  board=b;
  if(b.workspaces){
   const catalogChanged=JSON.stringify(catalog)!==JSON.stringify(b.workspaces) || JSON.stringify(archivedWorkspaces)!==JSON.stringify(b.archivedWorkspaces||[]);
   catalog=b.workspaces;
   archivedWorkspaces=b.archivedWorkspaces||[];
   if(changed||catalogChanged)draw();else channelBrief(currentMonitor());
   return;
  }
  if(changed)draw();else channelBrief(currentMonitor());
  if(Date.now()-catalogAt<300000)return;
  const response=await fetch('/api/studio/control-room?channel=abyss-fieldnotes',{cache:'no-store'});
  if(!response.ok)throw Error('Chưa đọc được danh mục kênh theo dõi.');
  const data=await response.json();if(e!==epoch)return;catalogAt=Date.now();
  if(JSON.stringify(catalog)!==JSON.stringify(data.channels)){catalog=data.channels;draw();}
 }
 catch(err){if(e===epoch){boardSync('Chưa đọc được bảng',true);$('#board-message').textContent=err.message;}}
}
const input=(name,value,max,required=false)=>`<input name="${name}" value="${esc(value)}" maxlength="${max}" ${required?'required':''}>`;
const label=(name,html,wide=false)=>`<label class="${wide?'wide':''}">${name}${html}</label>`;
function edit(kind,row,stage='todo',draft=null){
 if(!board)return;const form=$('#board-form'),ch=kind==='channel';
 editing={kind,id:row?.id||crypto.randomUUID(),version:row?.version,exists:!!row};
 $('#board-error').textContent='';$('#board-dialog-title').textContent=(row?'Chỉnh sửa ':'Tạo ')+(ch?'bảng kênh':'công việc');
 if(draft)row={...draft,notes:draft.notes.slice(0,1400)};
 const workspace=ch&&!row&&catalog.find(c=>'workspace:'+c.id===selected);
 const channel=row?.channelId||(selected==='all'?'':selected);
 $('#board-fields').innerHTML=ch?[
 label('Tên kênh',input('name',workspace?.title||row?.name,80,true),true),
 label('Niche chính',input('niche',row?.niche,80,true),true),
 label('YouTube @handle',input('handle',row?.handle,90)),label('Màu nhận diện','<select name="color">'+options(colors,row?.color||'sea')+'</select>')
 ].join(''):[
 label('Tên công việc',input('title',row?.title,140,true),true),
 label('Kênh',`<select name="channelId" required ${row?'disabled':''}><option value="">Chọn kênh</option>${options(Object.fromEntries(board.channels.map(c=>[c.id,c.name])),channel)}</select>`),
 label('Trạng thái','<select name="stage">'+options(stages,row?.stage||stage)+'</select>'),
 label('Niche của việc',`<input name="niche" maxlength="80" value="${esc(row?.niche)}" placeholder="Theo niche của kênh">`),label('Người phụ trách',input('owner',row?.owner,80)),
 label('Hạn hoàn thành',`<input name="due" type="date" value="${esc(row?.due)}">`),label('Ưu tiên','<select name="priority">'+options(priorities,row?.priority||'normal')+'</select>'),
 label('Ghi chú',`<textarea rows="3" name="notes" maxlength="1400">${esc(row?.notes)}</textarea>`,true)
 ].join('');
 if(workspace)form.elements.name.readOnly=true;
 dialog.showModal();form.querySelector('input:not([readonly])')?.focus();
}
$('#board-form').onsubmit=async e=>{
 e.preventDefault();const f=e.currentTarget,save=$('#save-board');if(save.disabled)return;
 const v=Object.fromEntries(new FormData(f));if(editing.kind==='task')v.channelId=f.elements.channelId.value;
 const action=editing.kind+'.'+(editing.exists?'edit':'create');save.disabled=true;
 try{
  const r=await fetch('/api/studio/channels',{method:'POST',headers:{'Content-Type':'application/json','X-Abyss-Client':'1'},body:JSON.stringify({action,...v,id:editing.id,version:editing.version})});
  const result=await r.json();if(!r.ok){if(r.status===409)await load();throw Error(result.error||'Chưa lưu được thay đổi.');}
  ++epoch;board=result;if(editing.kind==='channel'){catalogAt=0;selectChannel(editing.id);load();}else draw();
  dialog.close();$('#board-message').textContent='Đã lưu '+(editing.kind==='channel'?'kênh.':'công việc.');
 }catch(err){$('#board-error').textContent=err.message;}finally{save.disabled=false;}
};
panel.addEventListener('click',async e=>{
 const el=e.target.closest('button');if(!el)return;
 if(el.dataset.layout){
  layout=el.dataset.layout;localStorage.setItem('abyss:board:layout',layout);refreshTasks();return;
 }
 if(el.hasAttribute('data-channel')){selectChannel(el.dataset.channel);$('#board-message').textContent='';}
 if(el.id==='board-sync-youtube' && channelMgrUI){
  el.disabled=true;try{await channelMgrUI.syncYoutubeNames();}finally{el.disabled=false;}
  return;
 }
 if(el.id==='add-channel'){
  if(channelMgrUI)channelMgrUI.openCreateModal();
  else edit('channel');
  return;
 }
 if(el.id==='edit-channel'){
  const mon=currentMonitor();
  if(channelMgrUI && mon)channelMgrUI.openEditModal(mon.id);
  else edit('channel',board.channels.find(c=>c.id===selected));
  return;
 }
 if(el.id==='retire-channel' && channelMgrUI){
  const mon=currentMonitor();
  const targetId=mon?.id || (selected!=='all'?('board-'+selected):null);
  if(targetId)channelMgrUI.openRetireModal(targetId,'archive');
  return;
 }
 if(el.dataset.boardRestore && channelMgrUI){
  el.disabled=true;try{await channelMgrUI.restoreChannel(el.dataset.boardRestore);}finally{el.disabled=false;}
  return;
 }
 if(el.dataset.boardDelete && channelMgrUI){
  channelMgrUI.openRetireModal(el.dataset.boardDelete,'delete');
  return;
 }
 if(el.hasAttribute('data-new-task'))edit('task',null,el.dataset.newTask);if(el.dataset.task)edit('task',board.tasks.find(t=>t.id===el.dataset.task));
});
for(const id of ['board-query','board-priority'])$('#'+id).addEventListener('input',()=>{
 $('#board-message').textContent='';refreshTasks();
 $('#board-history').open=!!($('#board-query').value.trim()||$('#board-priority').value)&&Number($('#board-done-count').textContent)>0;
});
$('#board-dismiss').onclick=()=>dialog.close();
function refreshBoard(){
 if(!document.hidden && !panel.hidden && !dialog.open && !$('#rival-editor')?.open)load();
}
addEventListener('hashchange',load);addEventListener('focus',refreshBoard);
document.addEventListener('visibilitychange',refreshBoard);
import('./sse-client.js').then(({onStudioEvent,getSseStatus})=>{
 onStudioEvent(['channels','monitor'],()=>refreshBoard());
 setInterval(()=>{if(!getSseStatus().online)refreshBoard();},60000);
}).catch(()=>{setInterval(refreshBoard,30000);});
$('#refresh').addEventListener('click',()=>{catalogAt=0;legacyBriefs.clear();load();});
monitorLinks(selected.startsWith('workspace:')?selected.slice(10):null);
load();


const rail=$('.rail'),toggle=$('#rail-toggle');
function menu(open){rail.classList.toggle('menu-open',open);toggle.setAttribute('aria-expanded',String(open));}
toggle.onclick=()=>menu(toggle.getAttribute('aria-expanded')!=='true');
document.addEventListener('keydown',event=>{
 if(event.key==='Escape' && toggle.getAttribute('aria-expanded')==='true'){menu(false);toggle.focus();}
});
rail.querySelector('nav').addEventListener('click',e=>{if(e.target.closest('a'))menu(false);});
