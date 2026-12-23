import {mountAccountManager,accountWarning} from './muse-accounts.js';
import {onStudioEvent,getSseStatus} from './sse-client.js';
const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const labels={draft:'Bản nháp',sending:'Đang xác nhận',queued:'Đang chờ',processing:'Muse đang tạo',completed:'Video đã sẵn sàng',failed:'Cần kiểm tra lỗi',unknown:'Cần đối chiếu',cancelled:'Đã hủy'};
const time=value=>value?new Date(value).toLocaleString('vi-VN'):'Chưa có';
const duration=s=>s>=60?Math.floor(s/60)+' phút '+Math.floor(s%60)+' giây':Math.max(0,Math.floor(s))+' giây';
let snapshot=null,gateway=null,accountManager=null,notice=()=>{},busy=false,fetching=false,selected=null,filter='',query='',formKey=crypto.randomUUID(),draft=null,reference='',connected=true,signature='';
async function get(route){const r=await fetch(route,{cache:'no-store',signal:AbortSignal.timeout(32000)});const value=await r.json();if(!r.ok)throw Error(value.error||'Không đọc được dữ liệu.');return value;}
async function post(route,value){const r=await fetch('/api/studio/muse/'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Abyss-Client':'1'},body:JSON.stringify(value),signal:AbortSignal.timeout(35000)});const result=await r.json();if(!r.ok)throw Error(result.error||'Chưa hoàn tất thao tác.');return result;}
const elapsed=t=>t.elapsed_seconds||((t.completed_at?Date.parse(t.completed_at):Date.now())-Date.parse(t.started_at||t.created_at))/1000;
const status=t=>'<span class="muse-status status-'+esc(t.status)+'"><i></i>'+esc(labels[t.status]||'Cần kiểm tra')+'</span>';
function steps(t){const index={draft:0,sending:0,queued:1,processing:2,completed:3}[t.status]??-1;return `<ol class="muse-steps">${['Lưu yêu cầu','Xếp hàng','Muse tạo cảnh','Có video'].map((name,i)=>`<li class="${i<index?'done':i===index?'current':''}"><span>${i<index?'✓':i+1}</span>${name}</li>`).join('')}</ol>`;}
function counts(){const tasks=snapshot?.tasks||[];return {active:tasks.filter(t=>['sending','queued','processing'].includes(t.status)).length,complete:tasks.filter(t=>t.status==='completed').length,attention:tasks.filter(t=>['failed','unknown'].includes(t.status)).length,total:tasks.length};}
export function updateMuseOverview(){
 if(!gateway)return;
 $('#worker-status').textContent=gateway.ready_for_generation?'Muse API sẵn sàng · '+counts().active+' cảnh đang xử lý':'Muse API chưa sẵn sàng';
 $('#overview-profile').textContent=accountWarning(gateway.accounts)||gateway.accounts?.[0]?.label||'Kiểm dịch vụ trong mục Tài khoản & API.';
 $('#connection-badge').style.background=gateway.ready_for_generation?'var(--accent)':'var(--gold)';
}
let accountSignature=null;
function renderService(){
 const n=counts(),g=gateway;
 $('#muse-service').innerHTML=`<span class="service-indicator ${g?.ready_for_generation?'ready':''}"></span><div><strong>${g?.ready_for_generation?'Muse API sẵn sàng':g?.running?'Muse API · chưa có tài khoản sẵn sàng':'Chưa kết nối Muse API'}</strong><small>${g?.accounts?.length||0} tài khoản · ${n.active} cảnh đang xử lý</small></div><a class="text-link" href="#backend">Tài khoản →</a>`;
 $('#muse-metrics').innerHTML=[['Đang xử lý',n.active],['Video sẵn sàng',n.complete],['Cần đối chiếu',n.attention]].map(([label,count])=>`<div><small>${label}</small><strong>${count}</strong></div>`).join('');
 $('#muse-connection').textContent=!connected?'Mất kết nối app · đang nối lại':snapshot?.online?'Đồng bộ lúc '+time(snapshot.checked_at):'API đang mất kết nối · giữ dữ liệu lần kiểm trước';
 $('#muse-connection').classList.toggle('is-stale',!connected||!snapshot?.online);
 if(!g)return;
 const proof=g.preflight,serviceKey=JSON.stringify([g.running,g.ready_for_generation,g.error,g.accounts,g.vpn,g.proxy,proof?.verified,proof?.end_to_end_seconds]);
 if(accountSignature===serviceKey){updateMuseOverview();return;}
 accountSignature=serviceKey;
 accountManager?.update(g);
 updateMuseOverview();
}
function renderJobs(){
 if(!snapshot)return;
 const items=snapshot.tasks.filter(t=>(!filter||t.status===filter||(filter==='attention'&&['failed','unknown'].includes(t.status)))&&(!query||[t.title,t.prompt,t.id,t.episode].join(' ').toLowerCase().includes(query)));
 const next=JSON.stringify([items,selected]);if(signature===next){tick();return;}signature=next;
 $('#muse-task-count').textContent=items.length+' cảnh';
 $('#muse-tasks').innerHTML=items.length?items.map(t=>`<button class="muse-task ${selected===t.id?'selected':''}" data-task="${esc(t.id)}"><span class="task-thumb ${t.media?'has-video':''}">${t.media?'▷':t.status==='processing'?'<span class="spinner"></span>':'◇'}</span><span class="task-copy"><strong>${esc(t.title)}</strong><small>${esc(t.episode==='lab'?'Mẫu kiểm hình':t.episode)} · ${time(t.created_at)}</small>${status(t)}</span><span class="task-duration" data-elapsed="${esc(t.id)}">${t.status==='draft'?'Chưa gửi':duration(elapsed(t))}</span><span class="task-chevron">›</span></button>`).join(''):'<div class="muse-empty"><span>◇</span><h3>Chưa có cảnh phù hợp</h3><p>Viết ý tưởng ở bên trái hoặc đổi bộ lọc để xem các cảnh đã tạo.</p></div>';
 renderDetail();
}
function renderDetail(){
 const task=snapshot?.tasks.find(t=>t.id===selected);const node=$('#muse-detail');if(!task){node.hidden=true;return;}node.hidden=false;
 const oldVideo=node.querySelector('video');const preserve=oldVideo?.dataset.id===task.id?oldVideo:null;
 node.innerHTML=`<div class="section-heading"><div><p class="eyebrow">CHI TIẾT CẢNH</p><h2>${esc(task.title)}</h2></div><button id="muse-close-detail" class="quiet" aria-label="Đóng chi tiết">×</button></div><div id="muse-video-slot">${task.media?`<video data-id="${esc(task.id)}" controls playsinline preload="metadata" src="${esc(task.media)}"></video>`:`<div class="muse-await">${task.status==='processing'?'<span class="spinner"></span>':'◇'}<p>${esc(labels[task.status])}</p>${task.status==='processing'?'<small>Muse chưa cung cấp phần trăm hoàn thành. Thời gian bên dưới là thời gian thực.</small>':''}</div>`}</div><div class="muse-detail-status">${status(task)}<span data-elapsed="${esc(task.id)}">${duration(elapsed(task))}</span></div>${steps(task)}${task.error?`<p class="attention-note">${esc(task.error)}</p>`:''}<div class="actions">${task.media?`<a class="button" href="${esc(task.media)}?download=1" download>Tải MP4 ↓</a>`:''}${task.receipt_id?`<a class="button quiet" href="/api/studio/muse/receipts/${esc(task.receipt_id)}" download="abyss-receipt-${esc(task.receipt_id)}.json">Biên nhận ↓</a>`:''}${task.can_reconcile?`<button class="quiet" data-reconcile="${esc(task.receipt_id)}">Đồng bộ biên nhận</button>`:''}${task.can_cancel?`<button class="quiet" data-cancel="${esc(task.id)}">Bỏ khỏi hàng chờ</button>`:''}${task.status==='draft'?`<button data-submit-draft="${esc(task.receipt_id)}">Gửi bản nháp này →</button>`:''}</div><details><summary>Prompt và thông số</summary><p class="muse-prompt">${esc(task.prompt)}</p><p class="small muted">${esc(task.aspect_ratio)} · ${esc(task.resolution)} · khoảng ${task.duration} giây${task.has_reference?' · có ảnh tham chiếu':''}</p><code>${esc(task.id)}</code></details><details><summary>Nhật ký tiến độ</summary><ul class="api-timeline">${(task.events.length?task.events:[{at:task.created_at,status:'queued',detail:'Đã ghi tác vụ trong Muse API.'},...(task.completed_at?[{at:task.completed_at,status:'completed',detail:'Video đã tải về máy.'}]:[])]).map(e=>`<li><strong>${esc(labels[e.status]||'Đã cập nhật')}</strong><span>${esc(e.detail)}</span><small>${time(e.at)}</small></li>`).join('')}</ul></details>`;
 if(preserve)$('#muse-video-slot').replaceChildren(preserve);
 const player=$('#muse-video-slot video');if(player){const actual=document.createElement('p');actual.className='small muted';actual.id='muse-actual-media';$('#muse-video-slot').append(actual);const describe=()=>{actual.textContent='Tệp thực tế: '+player.videoWidth+' × '+player.videoHeight+' · '+player.duration.toFixed(1)+' giây';};player.onloadedmetadata=describe;if(player.readyState>=1)describe();}
 $('#muse-close-detail').onclick=()=>{selected=null;signature='';renderJobs();};
}
function tick(){for(const node of document.querySelectorAll('[data-elapsed]')){const task=snapshot?.tasks.find(t=>t.id===node.dataset.elapsed);if(task)node.textContent=task.status==='draft'?'Chưa gửi':duration(elapsed(task));}}
export async function refreshMuse(){
 if(fetching || document.hidden || !document.querySelector('#panel-production:not([hidden]),#panel-backend:not([hidden]),#panel-overview:not([hidden])'))return;
 fetching=true;
 try{
  const [jobs,g]=await Promise.all([get('/api/studio/muse'),get('/api/studio/gateway')]);snapshot=jobs;gateway=g;connected=true;
  const select=$('#muse-episode'),value=select.value;const choices=JSON.stringify(jobs.options);if(select.dataset.signature!==choices){select.innerHTML=jobs.options.map(o=>`<option value="${esc(o.id)}">${esc(o.title)}</option>`).join('');select.dataset.signature=choices;if(jobs.options.some(o=>o.id===value))select.value=value;}
  renderJobs();renderService();
 }catch{connected=false;if($('#muse-connection'))$('#muse-connection').textContent='Mất kết nối · biên nhận vẫn được giữ';}finally{fetching=false;}
}
async function submitDraft(id){busy=true;$('#muse-submit').disabled=true;try{const result=await post('submit',{id});selected=result.id;notice(result.status==='unknown'?result.error:'Đã gửi qua Muse API. Tiến độ sẽ cập nhật tại đây.');if(result.status!=='draft'){draft=null;formKey=crypto.randomUUID();$('#muse-form').reset();reference='';$('#reference-note').textContent='PNG, JPEG hoặc WebP · tối đa 6 MB';}await refreshMuse();}catch(error){notice(error.message);}finally{busy=false;$('#muse-submit').disabled=false;}}
export function initMuse(showNotice){
 notice=showNotice;
 const app=document.createElement('div');app.id='muse-workspace';app.innerHTML=`<div class="muse-topline"><div id="muse-service" class="muse-service"></div><span id="muse-connection" class="small muted" role="status">Đang kết nối dịch vụ…</span></div><div id="muse-metrics" class="muse-metrics"></div><div class="muse-work-grid"><section class="card muse-compose"><div class="section-heading"><h2>Tạo cảnh mới</h2><span class="badge neutral">Muse API</span></div><p class="muted small"></p><form id="muse-form"><label for="muse-title">Tên cảnh</label><input id="muse-title" maxlength="100" placeholder="Ví dụ: Cá voi đáp xuống đáy biển" required><label for="muse-episode">Dùng cho</label><select id="muse-episode"><option value="lab">Mẫu kiểm hình</option></select><p class="field-help">Các tập hiện ra sau khi đã kiểm nguồn, kịch bản và phân cảnh.</p><label for="muse-prompt">Mô tả cảnh</label><textarea id="muse-prompt" rows="7" minlength="10" maxlength="12000" placeholder="Mô tả chủ thể, hành động, góc máy và ánh sáng…" required></textarea><div class="muse-input-row"><div><label for="muse-ratio">Khung hình</label><select id="muse-ratio"><option>16:9</option><option>9:16</option><option>1:1</option></select></div><div><label>Chất lượng</label><div class="fixed-input">720p · ~10 giây</div></div></div><label class="reference-upload" for="muse-reference"><span>＋ Ảnh tham chiếu <small>tùy chọn</small></span><input id="muse-reference" type="file" accept="image/png,image/jpeg,image/webp"><small id="reference-note">PNG, JPEG hoặc WebP · tối đa 6 MB</small></label><button id="muse-submit" class="muse-submit" type="submit">Tạo video <span>→</span></button><p class="field-help">Tạo cảnh sử dụng hạn mức Muse hiện có. Biên nhận được lưu trước khi gửi.</p></form></section><section class="muse-queue"><div class="section-heading"><h2>Cảnh của bạn <span id="muse-task-count" class="muted"></span></h2><button id="muse-refresh" class="quiet">↻ Đồng bộ</button></div><div class="muse-filters"><input id="muse-search" type="search" placeholder="Tìm tên cảnh hoặc prompt…" aria-label="Tìm cảnh API"><select id="muse-filter" aria-label="Lọc cảnh API"><option value="">Tất cả</option><option value="processing">Đang tạo</option><option value="queued">Đang chờ</option><option value="completed">Video sẵn sàng</option><option value="attention">Cần đối chiếu</option><option value="draft">Bản nháp</option></select></div><div id="muse-tasks" class="muse-tasks"><p class="empty-state">Đang đọc hàng đợi…</p></div><section id="muse-detail" class="card muse-detail" hidden></section></section></div>`;
 $('#panel-production').append(app);
 const backend=document.createElement('section');backend.id='api-account-panel';backend.className='card';$('#backend-live').before(backend);
 accountManager=mountAccountManager(backend,{post,refresh:refreshMuse,notice,setGateway:next=>{gateway=next;accountSignature=null;renderService();}});
 $('#muse-tasks').onclick=event=>{const b=event.target.closest('[data-task]');if(b){selected=b.dataset.task;signature='';renderJobs();}};
 $('#muse-filter').onchange=e=>{filter=e.target.value;signature='';renderJobs();};$('#muse-search').oninput=e=>{query=e.target.value.toLowerCase().trim();signature='';renderJobs();};
 $('#muse-refresh').onclick=()=>refreshMuse();$('#refresh').addEventListener('click',refreshMuse);
 $('#muse-reference').onchange=async event=>{const file=event.target.files[0];reference='';if(!file)return;if(file.size>6*1024*1024){event.target.value='';notice('Chọn ảnh nhỏ hơn 6 MB.');return;}reference=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(file);});$('#reference-note').textContent=file.name+' · '+(file.size/1024).toFixed(0)+' KB';draft=null;formKey=crypto.randomUUID();};
 $('#muse-form').addEventListener('input',()=>{draft=null;formKey=crypto.randomUUID();});
 $('#muse-form').onsubmit=async event=>{event.preventDefault();if(busy)return;busy=true;$('#muse-submit').disabled=true;try{draft=await post('drafts',{request_id:formKey,title:$('#muse-title').value,episode:$('#muse-episode').value,prompt:$('#muse-prompt').value,aspect_ratio:$('#muse-ratio').value,reference_image:reference});await submitDraft(draft.receipt_id);}catch(error){notice(error.message);busy=false;$('#muse-submit').disabled=false;}};
 $('#muse-detail').onclick=async event=>{const b=event.target.closest('[data-reconcile],[data-cancel],[data-submit-draft]');if(!b||b.disabled)return;b.disabled=true;try{if(b.dataset.submitDraft)return await submitDraft(b.dataset.submitDraft);if(b.dataset.reconcile){await post('reconcile',{id:b.dataset.reconcile});notice('Đã tìm lại biên nhận; không gửi thêm yêu cầu tạo video.');}else{const r=await post('cancel',{id:b.dataset.cancel});notice(r.message);}await refreshMuse();}catch(error){notice(error.message);}finally{b.disabled=false;}};
 addEventListener('hashchange',refreshMuse);addEventListener('online',refreshMuse);addEventListener('offline',()=>{connected=false;renderService();});
 document.addEventListener('visibilitychange',refreshMuse);
 onStudioEvent(['muse'],()=>{if(navigator.onLine && !document.hidden)refreshMuse();});
 setInterval(()=>{
  if(!navigator.onLine || document.hidden)return;
  const hasActive=(snapshot?.tasks||[]).some(t=>t.status==='queued'||t.status==='processing'||t.status==='sending');
  if(hasActive || !getSseStatus().online)refreshMuse();
 },8000);
 setInterval(()=>{if(!document.hidden && !$('#panel-production').hidden)tick();},1000);
 refreshMuse();
}
