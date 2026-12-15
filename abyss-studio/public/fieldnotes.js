import {packagedSeries,reviewRoomHref} from '/render-file.js';
const el = id => document.getElementById(id);
const write = (id,value) => {el(id).textContent = value;};
const esc = v => String(v ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = v => v == null ? '—' : v.toLocaleString('vi-VN');
const date = v => new Date(v).toLocaleString('vi-VN',{dateStyle:'short',timeStyle:'short'});
const clock = s => Math.floor(Math.round(s)/60) + ':' + String(Math.round(s)%60).padStart(2,'0');
const stages = {done:'Hoàn thành',doing:'Đang làm',todo:'Cần làm',review:'Chờ duyệt'};
const periods = {'24h':'24 giờ','48h':'48 giờ','7d':'7 ngày'};
const fields = ['views','impressions','ctr','seconds','retention'];
const form = el('measure');
let data, current, kitKey, loading = false, version = 0;
const selected = () => data.episodes.find(e => e.id === current);
const status = ep => ep.published ? 'Đã đăng' : ep.ready ? 'Sẵn sàng đăng' : ep.hasPackage ? 'Đã có gói đăng' : 'Đang chuẩn bị';
const compareRows = () => data.metrics.filter(r => r.episode === current);
const entry = () => compareRows().find(r => r.period === el('period').value);

async function api(route,body) {
  const options = body ? {method:'POST',headers:{'X-Abyss-Client':'1','Content-Type':'application/json'},body:JSON.stringify(body)} : {};
  const r = await fetch('/api/studio/'+route,{...options,cache:'no-store',signal:AbortSignal.timeout(22000)});
  const value = await r.json();
  if (!r.ok) throw Error(value.error || 'Không thể đọc dữ liệu.');
  return value;
}
function shelf() {
  const fold = value => value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replaceAll('đ','d').replace(/(\d),(?=\d)/g,'$1');
  const query = fold(el('release-search').value.trim());
  const rows = [...data.episodes].reverse().filter(ep => fold([ep.id,ep.label,ep.title].join(' ')).includes(query));
  const html = rows.map(ep=>'<button class="episode" data-id="'+esc(ep.id)+'" aria-pressed="'+(ep.id===current)+'"><strong>'+esc(ep.id)+'</strong><span>'+esc(ep.label || ep.title)+'</span><small>'+status(ep)+'</small></button>').join('') || '<p>Không tìm thấy video.</p>';
  if (el('shelf').innerHTML !== html) el('shelf').innerHTML = html;
}
function assetLink(label,file) {
  if (!file || !/^production\/(?:episodes\/(?:D\d{3}|S\d{2}E\d{2})|visual-lab\/[\w-]+)\/(?:[\w-]+\/)*[\w.-]+$/.test(file)) return;
  const link = document.createElement('a');
  link.href = reviewRoomHref('/'+file,'abyss-fieldnotes');
  link.textContent = label;
  if (file.endsWith('.html')) {link.target='_blank';link.rel='noopener';}
  else link.download = '';
  el('media').append(link);
}
let chosenFile=null;
const parentDir=file=>file.slice(0,file.lastIndexOf('/')+1);
const basename=file=>file.slice(file.lastIndexOf('/')+1);
function showFiles(items,master){
  const choices=el('file-choices');
  const wanted=new URL(location.href).searchParams.get('file');
  let active;
  choices.replaceChildren();chosenFile=null;
  el('release-files').hidden=!items.length;
  for(const item of items){
    const btn=document.createElement('button');
    btn.type='button';btn.textContent=item.label;
    if(item.image){
      const img=document.createElement('img');
      img.src='/'+item.path;img.alt=basename(item.path);img.className='file-choice-cover';
      btn.prepend(img);
    }
    function select(){
      chosenFile={...item,master};
      for(const option of choices.children)option.setAttribute('aria-pressed',String(option===btn));
      const preview=el('file-preview');preview.hidden=!item.image;
      if(item.image){preview.src='/'+item.path;preview.alt=item.label+' · '+basename(item.path);}else preview.removeAttribute('src');
      el('file-download').href='/'+item.path;el('file-download').download=basename(item.path);
      write('file-name',basename(item.path));write('kit-message','');
    }
    btn.onclick=()=>{
      select();
      const url=new URL(location.href);
      url.searchParams.set('episode',current);
      url.searchParams.set('file',basename(item.path));
      history.replaceState(null,'',url);
    };
    if(!active || basename(item.path)===wanted)active=select;
    choices.append(btn);
  }
  active?.();
}
async function fileAction(action){
  const chosen=chosenFile;if(!chosen)return;
  const {path,master}=chosen;
  try{
    let result;
    try{result=await api('render-file',{file:'/'+path,action});}
    catch(error){
      // Older desktop services can reveal the MP4 in this same package directory.
      if(!/Đường dẫn MP4 không hợp lệ/i.test(error.message) || !master || path===master || parentDir(path)!==parentDir(master))throw error;
      const sibling=await api('render-file',{file:'/'+master,action:action==='path'?'path':'reveal'});
      result={path:sibling.path.replace(/[^\\/]+$/,()=>basename(path))};
    }
    if(chosen!==chosenFile)return;
    if(action==='path'){
      try{await navigator.clipboard.writeText(result.path);write('kit-message','Đã chép đường dẫn '+basename(path)+'.');}
      catch{write('kit-message',result.path);}
    }else write('kit-message','Đã mở thư mục chứa '+basename(path)+'.');
  }catch(e){if(chosen===chosenFile)write('kit-message',e.message);}
}
el('file-reveal').onclick=()=>fileAction('reveal');
el('file-copy').onclick=()=>fileAction('path');
async function release() {
  const ep = selected(), indexed=data.uploadFiles?.[ep.id];
  const key = [ep.id,ep.packageKey,ep.url,ep.title,ep.master,ep.ready,JSON.stringify(indexed)].join('|');
  if (kitKey === key) return;
  kitKey = key;
  write('episode-meta',(ep.label || ep.id)+(ep.duration?' · '+clock(ep.duration):''));
  write('release-title',ep.title);
  const archived=indexed?.archivedVideo;
  write('release-status',status(ep)+(ep.publishedAt?' · '+date(ep.publishedAt):'')+(archived?' · Đã dọn MP4 cục bộ':''));
  el('media').replaceChildren();
  const localFile = archived ? null : ep.localMaster || ep.master;
  const files=localFile?[{label:'Video MP4',path:localFile}]:[];
  showFiles(files,localFile);
  el('copy-kit').hidden=true;
  el('alternate-title').open=false;
  el('alternate-title').hidden=!indexed?.titleB;
  el('title-b').value=indexed?.titleB || '';
  if(!archived)assetLink('Phòng xem ↗',ep.review);
  if(ep.id==='D010')assetLink('Gói 3 Short', 'production/episodes/D010/second-fish-short-v1/delivery/shorts-2026-11-29.html');
  const watchUrl=archived?'https://www.youtube.com/watch?v='+archived:ep.url;
  if (watchUrl) {
    const link = document.createElement('a');
    link.textContent = 'Xem trên YouTube ↗'; link.href = watchUrl; link.target='_blank';link.rel='noopener'; el('media').append(link);
  }
  const id = watchUrl && new URL(watchUrl).searchParams.get('v');
  el('studio-link').href = id ? 'https://studio.youtube.com/video/'+encodeURIComponent(id)+'/analytics/tab-overview' : 'https://studio.youtube.com/';
  write('kit-message',ep.hasPackage?'':'Tập này chưa có gói nội dung đăng trong sổ bàn giao.');
  if (!ep.hasPackage) return;
  try {
    const pack = ep.pack || await api('upload/'+ep.id);
    if (kitKey !== key) return;
    el('post-title').value = pack.title;
    el('post-description').value = pack.description || '';
    el('copy-kit').hidden = false;
    const thumbs = pack.thumbnails || [];
    for(const [i,t] of thumbs.entries()){
      const path=indexed?.thumbnails?.[t.path] || t.path;
      files.push({label:'Thumbnail '+String.fromCharCode(65+i),path,image:true});
    }
    if(indexed?.captions)files.push({label:'Phụ đề EN',path:indexed.captions});
    showFiles(files,localFile);
  } catch (e) {if (kitKey===key){write('kit-message',e.message);kitKey=null;}}
}
function medianPeer(field) {
  const values = data.metrics.filter(r => r.episode !== current && r.period === el('period').value && r[field] != null).map(r=>r[field]).sort((a,b)=>a-b);
  if (values.length < 2) return null;
  return (values[Math.floor((values.length-1)/2)]+values[Math.floor(values.length/2)])/2;
}
function insight() {
  const row = entry();
  if (!row) return 'Nhập số liệu của tập ở mốc này để so sánh với các tập khác.';
  const ctr = medianPeer('ctr'), ret = medianPeer('retention');
  const lines = [];
  if (ctr != null && row.ctr != null) {
    lines.push('CTR '+num(row.ctr)+'% so với trung vị '+num(ctr)+'% của các tập cùng mốc.');
    if (row.ctr < ctr) lines.push('Kiểm tra nguồn hiển thị trước khi thử thumbnail khác.');
  }
  if (ret != null && row.retention != null) {
    lines.push('Ở giây 30 còn '+num(row.retention)+'% so với trung vị '+num(ret)+'%.');
    if (row.retention < ret) lines.push('Xem lại đoạn mở ở điểm người xem rời đi.');
  }
  return lines.join(' ') || 'Để so CTR hoặc tỷ lệ còn xem ở giây 30, nhập cùng chỉ số cho tập này và ít nhất hai tập khác ở cùng mốc.';
}
function metrics() {
  const ep = selected();
  el('editor').hidden = !!ep.pack && !ep.published;
  write('metric-episode',ep.id);
  const history = ep.history.slice(-5).reverse();
  el('views').innerHTML = history.length ? history.map(p=>'<p><b>'+num(p.views)+'</b> · '+date(p.at)+' <small>'+esc(p.source)+'</small></p>').join('') : 'Chờ số liệu lượt xem.';
  write('insight',insight());
  const rows = compareRows().sort((a,b)=>Object.keys(periods).indexOf(a.period)-Object.keys(periods).indexOf(b.period));
  el('results').innerHTML = rows.length ? '<table><thead><tr>'+['Mốc','Views','Hiển thị','CTR (%)','Xem TB (giây)','Còn xem 0:30 (%)','Ghi chú'].map(k=>'<th>'+k+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr><td>'+periods[r.period]+'</td>'+fields.map(k=>'<td>'+num(r[k])+'</td>').join('')+'<td>'+esc(r.note)+'</td></tr>').join('')+'</tbody></table>' : '';
}
function fillForm() {
  const row = entry();
  version = row?.version || 0;
  for (const key of [...fields,'note']) form.elements[key].value = row?.[key] ?? '';
  write('edit-caption',current+' · '+periods[el('period').value]+' đầu sau khi đăng. Có thể để trống chỉ số Studio chưa cung cấp.');
}
function draw(reset) {
  shelf();release();metrics();
  if (reset || !el('editor').open) fillForm();
  write('summary',data.episodes.filter(e=>e.published).length+' tập đã đăng · '+data.episodes.filter(e=>e.hasPackage && !e.published).length+' tập có gói đăng trong xưởng');
  write('feed-at',data.feedAt?'Feed YouTube · '+date(data.feedAt):'Chờ feed YouTube');
  write('checkpoint',data.checkpoint);write('next',data.next);
  el('task-list').innerHTML = data.tasks.map(t=>'<div class="task"><span>'+esc(t.title)+'</span><small class="'+(t.stage==='done'?'done':'')+'">'+esc(stages[t.stage])+' · '+date(t.updatedAt)+'</small></div>').join('');
}
async function refresh(force=false) {
  if (loading) return;
  loading = true;el('refresh').disabled = true;
  try {
    const fresh = await api('fieldnotes'+(force?'/feed':''),force?{}:null);
    const files=await fetch('/production/visual-lab/fieldnotes-upload-files.json',{cache:'no-cache'}).catch(()=>null);
    fresh.uploadFiles=files?.ok?await files.json():data?.uploadFiles;
    if (!fresh.episodes.some(ep=>ep.label)) {
      for (const ep of await packagedSeries()) if (!fresh.episodes.some(row=>row.id===ep.id)) fresh.episodes.push(ep);
    }
    const first = !data;
    data = fresh;
    if (!current) {
      const requested = new URL(location.href).searchParams.get('episode');
      const latest = [...data.episodes].reverse();
      current = (data.episodes.find(e=>e.id===requested) || latest.find(e=>e.label && e.hasPackage && !e.published) || latest.find(e=>e.ready && !e.published) || latest.find(e=>e.hasPackage) || latest[0]).id;
    }
    draw(first);
    write('connection',data.feedError || '');
  } catch (e) {write('connection','Chưa đồng bộ được bảng. '+e.message);}
  finally {loading=false;el('refresh').disabled=false;}
}
el('release-search').oninput = () => {if(data)shelf();};
el('shelf').onclick = event => {
  const id = event.target.closest('button')?.dataset.id;
  if (!id || id===current) return;
  current=id;el('editor').open=false;write('saved','');
  const url=new URL(location.href);url.searchParams.set('episode',id);url.searchParams.delete('file');history.replaceState(null,'',url);
  draw(true);
};
el('selected').onclick = async event => {
  const id=event.target.closest('[data-copy]')?.dataset.copy;
  if (!id) return;
  try {await navigator.clipboard.writeText(el(id).value);write('kit-message',id==='post-description'?'Đã chép mô tả.':'Đã chép tiêu đề.');}
  catch {el(id).focus();el(id).select();write('kit-message','Nhấn Ctrl+C để chép phần đã chọn.');}
};
el('refresh').onclick=()=>refresh(true);
el('period').onchange=()=>{metrics();fillForm();write('saved','');};
el('reset').onclick=async()=>{await refresh();fillForm();};
form.onsubmit=async event=>{
  event.preventDefault();
  const button=form.querySelector('[type=submit]');
  const input={episode:current,period:el('period').value,note:form.elements.note.value,version};
  for (const key of fields) input[key]=form.elements[key].value===''?null:form.elements[key].valueAsNumber;
  button.disabled=true;
  try {
    const row=await api('fieldnotes/metrics',input);
    data.metrics=data.metrics.filter(r=>r.episode!==row.episode || r.period!==row.period).concat(row);
    metrics();
    if(current===row.episode && el('period').value===row.period)fillForm();
    write('saved','Đã lưu '+row.episode+' · '+periods[row.period]+'.');
  } catch(e){write('saved',e.message);}
  finally{button.disabled=false;}
};
refresh();
import('./sse-client.js').then(({onStudioEvent,getSseStatus})=>{
  onStudioEvent(['fieldnotes','monitor','youtube'],()=>{if(!document.hidden)refresh();});
  setInterval(()=>{if(!document.hidden && !getSseStatus().online)refresh();},60000);
}).catch(()=>{setInterval(()=>{if (!document.hidden)refresh();},30000);});
document.addEventListener('visibilitychange',()=>{if (!document.hidden)refresh();});
