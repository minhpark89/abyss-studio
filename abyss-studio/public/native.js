import {renderActions,reviewPath} from '/render-file.js';
import {initStudio,updateStudio} from './studio.js';
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const labels = {prepared_not_submitted:'Chưa gửi',attempt_persisted_before_send:'Đang gửi',submitted_waiting_video:'Đang chờ video',downloaded_pending_visual_review:'Đã tải MP4',provider_terminal:'Dịch vụ từ chối',ambiguous_submit_needs_review:'Cần đối chiếu',generation_timeout_resume_exact_thread_only:'Cần đọc tiếp hội thoại',needs_attention:'Cần kiểm tra'};
const versionNumber = job => Number(job.version?.match(/v(\d+)/)?.[1] || 0);
let snapshot = null, jobSignature = '', acting = false, refreshing = false, pageNumber = 1,viewEpisode=null,streamConnected=false;
let lastEventAt=0,stream=null;
const productionVisible=()=>!document.hidden && $('#panel-channels').hidden;
const pageSize = 10;
const reviewDialog = $('#episode-review');
const reviewFrame = reviewDialog.querySelector('iframe');
const backLink = $('#return-to-board');
const homeLink = $('#review-home');
const query = new URLSearchParams(location.search);
const channelHome = new URL('/', location.origin);
if (query.has('workspace')) channelHome.searchParams.set('workspace', query.get('workspace'));
channelHome.hash='channels';
homeLink.href=channelHome.href;
// Return only to a Studio screen, including its selected channel, episode and section.
function referringScreen() {
 const from=query.get('from');
 if (!from?.startsWith('/')) return null;
 try {
  const url=new URL(from,location.origin);
  if(url.origin===location.origin && /^\/(?:control-room|fieldnotes)\/?$/.test(url.pathname))return url;
 } catch {}
 return null;
}
const previousScreen=referringScreen();
if(previousScreen){
 backLink.href=previousScreen.href;
 backLink.textContent=previousScreen.pathname.startsWith('/fieldnotes')?'← Quay lại Kho video':'← Quay lại Trung tâm theo dõi';
 homeLink.hidden=false;
}
function leaveReview() {
 location.replace(previousScreen?.href || (/^\/dashboard/.test(location.pathname)?'/dashboard':'#channels'));
}
backLink.onclick = event => { event.preventDefault(); leaveReview(); };
reviewDialog.addEventListener('cancel', event => { event.preventDefault(); leaveReview(); });
reviewFrame.addEventListener('load', () => {
 const roomDocument = reviewFrame.contentDocument;
 if (!roomDocument) return;
 // Older standalone rooms can have their own dashboard link. The surrounding app provides it here.
 const embeddedBack = roomDocument.querySelector('[data-review-home], a[href="/#channels"]');
 if (embeddedBack) embeddedBack.hidden = true;
 roomDocument.addEventListener('ended', event => {
  if (event.target.tagName === 'VIDEO' && roomDocument.fullscreenElement) {
   roomDocument.exitFullscreen().catch(() => {});
  }
 }, true);
});

function showTab() {
 const retired={profiles:'backend',lab:'watch=/production/episodes/D003/hybrid-full-v4/delivery/review.html'};
 const previous=location.hash.slice(1);
 const requested=Object.hasOwn(retired,previous)?retired[previous]:previous;
 if(requested!==previous)history.replaceState(null,'','#'+requested);
 const room = requested.startsWith('watch=') && reviewPath(requested.slice(6));
 const tab = room ? 'channels' : ['overview','production','assets','episodes','backend','channels','dashboard'].includes(requested) ? requested : (requested?'overview':/^\/dashboard/.test(location.pathname)?'dashboard':'channels');
 $$('[data-panel]').forEach(panel => panel.hidden = panel.dataset.panel !== tab);
 $$('[data-tab]').forEach(link => { if(link.dataset.tab === tab) link.setAttribute('aria-current','page'); else link.removeAttribute('aria-current'); });
 if(document.querySelector('.nav-tools [aria-current="page"]'))document.querySelector('.nav-tools').open=true;
 if (room) {
  if (reviewFrame.getAttribute('src') !== room) reviewFrame.src = room;
  if (!reviewDialog.open) reviewDialog.showModal();
 } else if (reviewDialog.open) {
  reviewDialog.close();
  reviewFrame.removeAttribute('src');
 }
}
addEventListener('hashchange', showTab); showTab();
function notice(message) { $('#notice').hidden = false; $('#notice').textContent = message; }
async function post(route, value) {
 const response = await fetch('/api/native/' + route, {method:'POST',headers:{'Content-Type':'application/json','X-Abyss-Client':'1'},body:JSON.stringify(value)});
 const result = await response.json(); if(!response.ok) throw Error(result.error || 'Yêu cầu không thực hiện được.'); return result;
}
async function act(callback) {
 if(acting) return; acting = true;
 try { await callback(); await refresh(); } catch(error) { notice(error.message); } finally { acting = false; }
}
function optionList(element, rows, first) {
 const previous = element.value;
 const html = `<option value="">${first}</option>` + rows.map(([value,label]) => `<option value="${escape(value)}">${escape(label)}</option>`).join('');
 if(element.innerHTML !== html) { element.innerHTML = html; if(rows.some(([value]) => value === previous)) element.value = previous; }
}
function reviewView(data) {
 const ep = data.episode, build = ep.build || {}, review = ep.review || {};
 $('#episode-title').textContent = ep.title || 'D002 · Tập đang sản xuất';
 const needsRevision = /needs_revision|owner_requested|revision_required/.test([build.status,build.owner_acceptance,review.status].join(' '));
 const inProgress = /in_progress|rendering|reworking/.test(build.status || '');
 const reviewFile = review.file || build.review_file;
 const available = !!reviewFile && (build.full_episode_available || review.status || review.available);
 const reviewVersion = reviewFile?.match(/revision-v(\d+)/)?.[1];
 const isPreview = review.kind === 'hook_preview';
 $('#build-status').textContent = inProgress ? 'Đang sửa · ' + (build.version || 'D002').replace('revision-','') : needsRevision ? 'Cần sửa theo phản hồi' : available ? 'Có bản để duyệt' : 'Đang sản xuất';
 $('#build-status').classList.toggle('good', available && !needsRevision && !inProgress);
 $('#review-title').textContent = reviewVersion ? 'D002 · v' + reviewVersion + (isPreview ? ' / mở đầu mới' : (needsRevision || inProgress) ? ' / bản đối chiếu' : ' / bản xem') : 'Bản xem hiện có';
 $('#next-title').textContent = inProgress ? 'Hoàn thiện bản ' + (build.version || '').replace('revision-','') : needsRevision ? 'Sửa hook & hình 2D' : available ? (isPreview?'Duyệt đoạn mẫu':'Duyệt nội dung toàn tập') : 'Hoàn thiện tập '+ep.id;
 $('#next-action').textContent = build.next_action_vi || ((needsRevision || inProgress) ? 'Dựng lại mở đầu, chuẩn hóa hình và chuyển động, kiểm mẫu rồi triển khai toàn tập.' : 'Kiểm lời kể, nhịp dựng, hình và âm thanh trên bản xuất thực tế.');
 const tasks = build.rework_tasks || [
  {label:'Hook mở đầu',detail:'Câu hỏi → hành động → lời giải sớm',status:'pending'},
  {label:'Hình & animation 2D',detail:'Giải phẫu, bố cục và chuyển động',status:'pending'},
  {label:'ffmpeg-skill',detail:'Mẫu thực và bằng chứng ứng dụng',status:'pending'},
  {label:'Giao diện quản lý',detail:'Kiểm desktop, mobile và thao tác',status:'pending'}
 ];
 $('#revision-tasks').innerHTML = tasks.map((t,i) => { const done = ['verified','complete'].includes(t.status); return `<div class="task ${done ? 'done' : ''}"><span class="task-number">${done ? '✓' : String(i+1).padStart(2,'0')}</span><div>${escape(t.label)}<small>${escape(t.detail)}</small></div></div>`; }).join('');
 const duration = review.duration_s || build.duration_s || ep.duration;
 $('#review-duration').textContent = available && duration ? Math.floor(Math.round(duration)/60) + ':' + String(Math.round(duration)%60).padStart(2,'0') + ' · 1080p' : '';
 $('#review-player').hidden = !available; $('#review-empty').hidden = available; $('#download').hidden = !available;
 const holder=$('#render-location');
 if(holder.dataset.file!==(available?reviewFile:'')){
  holder.dataset.file=available?reviewFile:'';
  holder.replaceChildren(...(available?[renderActions('/'+reviewFile,notice)]:[]));
 }
 if(available) {
  const url = '/' + encodeURI(reviewFile);
  if($('#review-player').getAttribute('src') !== url) $('#review-player').src = url;
  const thumbnail=review.thumbnail||build.thumbnails?.[0]?.path;
  if(thumbnail)$('#review-player').poster='/'+encodeURI(thumbnail);else $('#review-player').removeAttribute('poster');
  $('#download').href = url;
  $('#review-kind').textContent = isPreview ? 'Đoạn mở đầu để duyệt phong cách, hình và nhịp kể.' : needsRevision || inProgress ? 'Chủ kênh đã yêu cầu sửa. Giữ bản này để đối chiếu.' : 'Bản xem để duyệt nội dung · chưa xuất bản.';
 } else { $('#review-player').removeAttribute('src'); $('#review-kind').textContent = 'Bản xem sẽ xuất hiện khi có tệp đã xuất.'; }
}
function jobView(data, force = false) {
 const signature = JSON.stringify([data.attempts,data.registry]); if(!force && signature === jobSignature) return; jobSignature = signature;
 optionList($('#filter-version'), [...new Set(data.attempts.map(j => j.version))].sort((a,b) => versionNumber({version:b}) - versionNumber({version:a})).map(v => [v,v]), 'Tất cả lượt');
 const latest = {}; for(const job of data.attempts) latest[job.episode + job.profile_key] = Math.max(latest[job.episode + job.profile_key] || 0,versionNumber(job));
 const query = $('#job-search').value.trim().toLocaleLowerCase('vi'), profile = $('#filter-profile').value, version = $('#filter-version').value, status = $('#filter-status').value, episode = $('#filter-episode').value;
 const history = $('#show-history').checked || !!version;
 const filtered = data.attempts.filter(j => {
  const p = data.registry.profiles.find(p => p.key === j.profile_key);
  if(!history && versionNumber(j) !== latest[j.episode + j.profile_key]) return false;
  if(episode && j.episode !== episode || profile && j.profile_key !== profile || version && j.version !== version) return false;
  if(query && ![j.scene,j.episode,j.version,p?.label,p?.directory,labels[j.status],j.profile_key].join(' ').toLocaleLowerCase('vi').includes(query)) return false;
  if(status === 'passed' || status === 'rejected') return j.visual_qa === status;
  if(status === 'downloaded') return !!j.clip;
  if(status === 'prepared') return j.status === 'prepared_not_submitted';
  if(status === 'attention') return j.category === 'attention';
  if(status === 'terminal') return j.category === 'terminal';
  return true;
 }).sort((a,b) => versionNumber(b) - versionNumber(a) || a.scene.localeCompare(b.scene));
 const pages = Math.max(1,Math.ceil(filtered.length/pageSize)); pageNumber = Math.min(pageNumber,pages);
 $('#jobs').innerHTML = filtered.slice((pageNumber-1)*pageSize,pageNumber*pageSize).map(j => {
  const profile = data.registry.profiles.find(p => p.key === j.profile_key);
  const media = j.clip ? `<button class="detail-button" data-detail-id="${escape(j.id)}">Xem MP4</button>` : '';
  const attrs = `data-manifest="${escape(j.manifest)}" data-profile="${escape(j.profile_key)}" data-scene="${escape(j.scene)}"`;
  const thread = j.thread_url && /^https:\/\/muse\.ai\/thread\/[\w-]+$/.test(j.thread_url) ? `<button class="link-button" data-job-action="thread" ${attrs}>Hội thoại ↗</button>` : '';
  const reconcile = thread && !j.clip && j.status !== 'provider_terminal' ? `<button class="link-button" data-job-action="reconcile" ${attrs}>Đọc tiếp</button>` : '';
  return `<tr><td><button class="detail-button" data-detail-id="${escape(j.id)}" aria-label="Chi tiết ${escape(j.scene)} ${escape(j.version)}">${escape(j.scene)} ↗</button><small>${escape(j.episode)}</small></td><td>${escape(j.version)}</td><td>${escape(profile?.label || j.profile_key)}<small>${escape(profile?.directory || '')}</small></td><td><span class="job-state">${escape(labels[j.status] || j.status || 'Chưa có receipt')}</span></td><td><span class="qc ${j.visual_qa === 'passed' ? 'passed' : j.visual_qa === 'rejected' ? 'rejected' : ''}">${j.visual_qa === 'passed' ? 'Qua QC' : j.visual_qa === 'rejected' ? 'Không đạt' : j.clip ? 'Chờ kiểm' : '—'}</span></td><td>${media}${thread}${reconcile}${!media && !thread ? '<span class="muted">Chưa có tài sản</span>' : ''}</td></tr>`;
 }).join('');
 $('#jobs-empty').hidden = !!filtered.length;
 $('#filter-summary').textContent = filtered.length + ' cảnh khớp' + (!history ? ' · các lượt mới nhất' : ' · gồm lịch sử');
 $('#job-summary').textContent = data.attempts.length + ' bản ghi';
 $('#nav-count').textContent = data.attempts.filter(j => j.clip && j.visual_qa === 'passed').length;
 $('#clip-count').textContent = data.attempts.filter(j => j.clip).length;
 $('#approved-count').textContent = new Set(data.attempts.filter(j => j.clip && j.visual_qa === 'passed').map(j => j.episode+j.scene)).size + ' / 10';
 $('#page-info').textContent = filtered.length ? `${(pageNumber-1)*pageSize+1}–${Math.min(pageNumber*pageSize,filtered.length)} / ${filtered.length}` : '0 cảnh';
 $('#prev-page').disabled = pageNumber === 1; $('#next-page').disabled = pageNumber === pages;
}
$('#jobs').addEventListener('click', event => {
 const button = event.target.closest('[data-job-action]'); if(!button) return;
 act(async () => {const action = button.dataset.jobAction; await post(action,{manifest:button.dataset.manifest,profile_key:button.dataset.profile,scene:button.dataset.scene}); notice(action === 'thread' ? 'Đã mở hội thoại bằng đúng profile của job.' : 'Đang đọc tiếp hội thoại đã gửi; không tạo prompt mới.');});
});
for(const selector of ['#job-search','#filter-profile','#filter-version','#filter-status','#filter-episode','#show-history']) $(selector).addEventListener(selector === '#job-search' ? 'input' : 'change', () => {pageNumber = 1; if(snapshot) jobView(snapshot,true);});
$('#prev-page').onclick = () => {pageNumber--; jobView(snapshot,true);};
$('#next-page').onclick = () => {pageNumber++; jobView(snapshot,true);};
$('#reset-filters').onclick = () => {for(const selector of ['#job-search','#filter-profile','#filter-version','#filter-status','#filter-episode']) $(selector).value = ''; $('#show-history').checked = false; pageNumber = 1; if(snapshot) jobView(snapshot,true);};
async function refresh() {
 if(refreshing || !productionVisible())return; refreshing = true;
 $('#refresh').disabled=true; $('#refresh').setAttribute('aria-busy','true');
 try {
  const response = await fetch('/api/native',{cache:'no-store',signal:AbortSignal.timeout(8000)}); if(!response.ok) throw Error('Không đọc được trạng thái sản xuất.');
  const value=await response.json();if(!productionVisible())return;
  renderSnapshot(value);
  $('#sync-status').textContent = 'Đã đồng bộ ' + new Date().toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit'}); $('.sync').classList.remove('stale');
 } catch(error) { if(!productionVisible())return;$('#sync-status').textContent = 'Mất kết nối · thử lại'; $('.sync').classList.add('stale'); if(!snapshot) notice(error.message); }
 finally { refreshing=false;$('#refresh').disabled=false;$('#refresh').removeAttribute('aria-busy'); }
}
$('#refresh').onclick = refresh;
function renderSnapshot(value){
 if(!navigator.onLine)return;
 snapshot=value;
 const ep=value.episodes?.find(ep=>ep.id===viewEpisode)||value.episode;
 optionList($('#filter-profile'),value.registry.profiles.map(p=>[p.key,p.label]),'Tất cả profile');
 jobView(value);reviewView({...value,episode:ep});updateStudio(value,ep);
 $('#sync-status').textContent='Trực tiếp · '+new Date(value.server?.checked_at||Date.now()).toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit',second:'2-digit'});$('.sync').classList.remove('stale');
}
addEventListener('studio:episode',event=>{viewEpisode=event.detail;if(snapshot)renderSnapshot(snapshot);});
initStudio(notice);
function connectStream(){
 stream?.close();if(!navigator.onLine)return;
 lastEventAt=Date.now();stream=new EventSource('/api/studio/events');
 stream.addEventListener('snapshot',event=>{if(!productionVisible() || !navigator.onLine)return;lastEventAt=Date.now();streamConnected=true;renderSnapshot(JSON.parse(event.data));});
 stream.addEventListener('heartbeat',event=>{if(!productionVisible() || !navigator.onLine)return;lastEventAt=Date.now();streamConnected=true;const beat=JSON.parse(event.data);$('#sync-status').textContent='Trực tiếp · '+new Date(beat.checked_at).toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit',second:'2-digit'});$('.sync').classList.remove('stale');});
 stream.onerror=disconnected;stream.addEventListener('unavailable',disconnected);
}
function disconnected(){streamConnected=false;$('#sync-status').textContent='Mất kết nối · đang nối lại';$('.sync').classList.add('stale');}
function followProduction(){
 if(!productionVisible() || !navigator.onLine){
  stream?.close();stream=null;streamConnected=false;
  if(productionVisible())disconnected();
  return;
 }
 if(!stream)connectStream();
}
addEventListener('online',followProduction);
addEventListener('offline',followProduction);
addEventListener('hashchange',followProduction);
document.addEventListener('visibilitychange',followProduction);
setInterval(()=>{
 if(productionVisible() && navigator.onLine && Date.now()-lastEventAt>8000){
  disconnected();connectStream();
 }
},2000);
followProduction();
setInterval(()=>{if(!streamConnected && productionVisible())refresh();},15000);
