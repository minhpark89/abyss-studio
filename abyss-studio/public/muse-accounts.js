export function mountAccountForm(panel,post,refresh,notice){
 mountAccountActions(panel,post,refresh,notice);
 let legacy=false;
 panel.addEventListener('click',event=>{
  if(!legacy||!event.target.closest('button[data-action]'))return;
  event.stopImmediatePropagation();
  notice('Để sửa tài khoản ngay, mở Open-Muse-Accounts.cmd trong thư mục abyss-studio.');
 },true);
 fetch('/api/studio/muse/account-management',{cache:'no-store'}).then(r=>{
  if(r.status!==404)return;
  legacy=true;
  const instruction=document.createElement('p');
  instruction.className='account-warning';
  instruction.textContent='Dịch vụ web đang dùng bản cũ. Mở Open-Muse-Accounts.cmd trong thư mục abyss-studio để chỉnh tài khoản ngay trong cửa sổ Abyss.';
  panel.before(instruction);
 }).catch(()=>{});
 mountAddAccount(panel,post,refresh);
 mountMuseProxy(panel,post,refresh,notice);
 const pending=new Set();
 panel.addEventListener('click',async ev=>{const btn=ev.target.closest('[data-route-id]');if(!btn||pending.has(btn.dataset.routeId))return;const id=btn.dataset.routeId;pending.add(id);btn.disabled=true;try{const paused=btn.dataset.pause==='true';await post('video-routing',{id,paused});notice(paused?'Đã chuyển sang dự phòng.':'Đã bật luân phiên cho job video mới.');await refresh();}catch(e){notice(e.message);}finally{pending.delete(id);btn.disabled=false;}});
}


const escapeHTML=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const stateOf=a=>a.session_state||(a.status==='expired'?'expired':a.session_live?'active':'needs_check');
const stateLabels={expired:'Phiên hết hạn',active:'Phiên hoạt động',needs_check:'Cần kiểm tra phiên'};
const checkedTime=stamp=>new Date(stamp*1000).toLocaleString('vi-VN');

export function accountBadge(a){
 const state=stateOf(a);
 return '<span class="badge session-'+state+'">'+stateLabels[state]+'</span>';
}
export function accountWarning(accounts=[]){
 const expired=accounts.filter(a=>stateOf(a)==='expired').length;
 const uncertain=accounts.filter(a=>stateOf(a)==='needs_check').length;
 return [expired&&expired+' phiên hết hạn. Hãy thay cookie.',uncertain&&uncertain+' phiên cần kiểm tra.'].filter(Boolean).join(' ');
}

const actions={
 'account-session':{title:'Thay cookie',save:'Lưu cookie',busy:'Đang lưu cookie…'},
 'account-rename':{title:'Đổi tên',save:'Lưu tên',busy:'Đang lưu tên…'},
 'account-delete':{title:'Xóa tài khoản',save:'Xóa khỏi Abyss',busy:'Đang xóa…'}
};
export function accountControls(a){
 const id=escapeHTML(a.id);
 return `<section class="account-controls" data-owner="${id}"><small class="muted">${a.checked_at?'Lần kiểm tra phiên gần nhất · '+checkedTime(a.checked_at):'Phiên này chưa có kết quả kiểm tra.'}</small>
 <div class="account-actions"><button type="button" class="quiet" data-action="account-session" data-session-id="${id}">Thay cookie</button>
 <button type="button" class="quiet" data-action="account-check">Kiểm tra phiên</button>
 <button type="button" class="quiet" data-action="account-rename">Đổi tên</button>
 <button type="button" class="quiet danger" data-action="account-delete">Xóa tài khoản</button></div></section>`;
}

export function mountAccountActions(panel,post,refresh,notice){
 const dialog=document.createElement('dialog');
 dialog.id='muse-session-edit';
 dialog.setAttribute('aria-labelledby','session-heading');
 dialog.innerHTML=`<h2 id="session-heading"></h2><p>Tài khoản <strong id="session-account-name"></strong></p>
 <form autocomplete="off">
 <div data-fields="account-session"><label for="muse-new-session">Cookie mới</label>
 <input id="muse-new-session" name="session" type="password" maxlength="15500" autocomplete="off" spellcheck="false" aria-describedby="session-format">
 <p id="session-format" class="muted">Dán chuỗi Cookie hoặc danh sách JSON có hatch_sess và hatch_vml. Muse sẽ kiểm tra phiên sau khi lưu.</p></div>
 <div data-fields="account-rename"><label for="muse-new-label">Tên hiển thị mới</label>
 <input id="muse-new-label" name="label" type="text" maxlength="64"></div>
 <p data-fields="account-delete">Xóa tài khoản này và cookie đã lưu khỏi Abyss?</p>
 <output role="status"></output><div class="form-actions"><button type="button" class="quiet">Hủy</button><button type="submit"></button></div></form>`;
 document.body.append(dialog);
 const form=dialog.querySelector('form'),save=form.querySelector('[type=submit]'),cancel=form.querySelector('[type=button]');
 const feedback=form.querySelector('output'),checks=new Set();
 let selected=null,saving=false;
 cancel.onclick=()=>dialog.close();
 dialog.addEventListener('cancel',e=>{if(saving)e.preventDefault();});
 dialog.addEventListener('close',()=>{form.reset();selected=null;feedback.textContent='';});
 panel.addEventListener('click',async event=>{
  const button=event.target.closest('button[data-action]');
  if(!button||dialog.open)return;
  const id=button.closest('[data-owner]').dataset.owner;
  const label=button.closest('.api-account').querySelector('h3').textContent;
  const action=button.dataset.action;
  if(checks.has(id))return notice('Đang kiểm tra phiên của '+label+'…');
  if(action==='account-check'){
   checks.add(id);button.disabled=true;button.textContent='Đang kiểm tra…';
   notice('Đang kiểm tra phiên của '+label+'…');
   try{
    const result=await post(action,{id});
    notice(label+' · '+stateLabels[result.state]+(result.state==='expired'?'. Hãy thay cookie.':result.state==='needs_check'?'. Muse chưa xác minh được phiên.':' (vừa kiểm tra).'));
    await refresh();
   }catch(e){notice(label+' · Chưa kiểm tra được phiên. '+e.message);}
   finally{checks.delete(id);button.disabled=false;button.textContent='Kiểm tra phiên';}
   return;
  }
  const spec=actions[action];
  if(!spec)return;
  selected={id,label,action};
  form.reset();
  dialog.querySelector('h2').textContent=spec.title;
  dialog.querySelector('strong').textContent=label;
  for(const section of form.querySelectorAll('[data-fields]')){
   section.hidden=section.dataset.fields!==action;
   const input=section.querySelector('input');
   if(input){input.disabled=section.hidden;input.required=!section.hidden;}
  }
  feedback.textContent='';save.textContent=spec.save;save.className=action==='account-delete'?'danger':'primary';
  if(action==='account-rename')form.elements.label.value=label;
  dialog.showModal();
  const target=form.querySelector('input:enabled')||cancel;
  target.focus();if(action==='account-rename')target.select();
 });
 form.onsubmit=async event=>{
  event.preventDefault();if(!selected||saving)return;
  const {id,label,action}=selected;
  const body={id};
  if(action==='account-session')body.session=form.elements.session.value;
  if(action==='account-rename')body.label=form.elements.label.value;
  saving=true;save.disabled=cancel.disabled=true;
  const input=form.querySelector('input:enabled');if(input)input.readOnly=true;
  feedback.textContent=actions[action].busy;
  try{
   const result=await post(action,body);
   dialog.close();form.reset();
   if(action==='account-session')notice('Đã lưu cookie cho '+label+'.'+(result.checking?' Muse đang xác minh phiên.':''));
   if(action==='account-rename')notice('Đã đổi tên thành '+result.label+'.');
   if(action==='account-delete')notice('Đã xóa '+label+' khỏi Abyss.');
   await refresh();
  }catch(e){feedback.textContent=e.message;if(input)input.focus();}
  finally{saving=false;save.disabled=cancel.disabled=false;if(input)input.readOnly=false;}
 };
}

export function mountAddAccount(panel,post,refresh){
 const card=document.createElement('section');card.className='card account-onboard';card.innerHTML=`<details><summary><span><strong>Thêm tài khoản Muse</strong><small>Kết nối tài khoản dự phòng cho các video tiếp theo</small></span><b aria-hidden="true">＋</b></summary><form autocomplete="off"><label>Tên hiển thị<input name="label" maxlength="64" required placeholder="Ví dụ: Studio 02"></label><label>Phiên Muse của tài khoản<input name="session" type="password" required maxlength="15500" spellcheck="false" autocomplete="off" placeholder="hatch_sess=…; hatch_vml=…"></label><p class="muted">Tài khoản được lưu ở chế độ dự phòng. Sau khi Muse xác nhận phiên, chọn “Bật luân phiên” để nhận job video mới.</p><button type="submit" class="primary">Thêm tài khoản dự phòng</button><output role="status"></output></form></details>`;panel.before(card);
 const form=card.querySelector('form'),feedback=form.querySelector('output'),submit=form.querySelector('button');let working=false;
 form.onsubmit=async event=>{event.preventDefault();if(working)return;working=true;submit.disabled=true;feedback.textContent='Đang kết nối…';try{await post('accounts',{label:form.elements.label.value,session:form.elements.session.value});form.reset();feedback.textContent='Đã thêm tài khoản dự phòng. Muse đang kiểm tra phiên.';await refresh();}catch(e){feedback.textContent=e.message;}finally{working=false;submit.disabled=false;form.elements.session.value='';}};
}

export function mountMuseProxy(panel,post,refresh,notice){
 const card=document.createElement('section');card.className='card account-onboard muse-proxy-card';
 card.innerHTML=`<details><summary><span><strong>Proxy HTTP cho Muse Gateway (chống lỗi vùng)</strong><small id="muse-proxy-summary">Đang kiểm tra cấu hình…</small></span><b aria-hidden="true">⚙</b></summary><form autocomplete="off"><label>Proxy HTTP Mỹ (US) — nhận cả <code>ip:port:user:pass</code> (Webshare) hoặc <code>http://user:pass@ip:port</code><input name="proxy" type="text" maxlength="512" spellcheck="false" autocomplete="off" placeholder="Ví dụ: 1.2.3.4:5803:user:pass hoặc http://user:pass@1.2.3.4:5803"></label><p class="muted">Chỉ dùng proxy <strong>HTTP</strong> quốc gia Mỹ (US) hoặc SG/JP/AU — tránh khối EU (DE/NL/FR/GB) vì Meta Muse chặn EU. Mật khẩu chỉ lưu cục bộ trong <code>data/muse-api-vip/.env</code>.</p><div class="account-actions"><button type="button" class="quiet" data-proxy-btn="test">Kiểm tra IP &amp; Vùng</button><button type="submit" class="primary" data-proxy-btn="save">Lưu &amp; Khởi động lại Muse</button><button type="button" class="quiet danger" data-proxy-btn="clear">Gỡ Proxy</button></div><output role="status"></output></form></details>`;
 panel.before(card);
 const summary=card.querySelector('#muse-proxy-summary'),form=card.querySelector('form'),input=form.elements.proxy,out=form.querySelector('output');
 const buttons=[...card.querySelectorAll('button')];
 let busy=false;
 const setBusy=v=>{busy=v;buttons.forEach(b=>b.disabled=v);};
 const syncStatus=async()=>{
  try{
   const r=await fetch('/api/studio/muse/proxy',{cache:'no-store'});
   if(!r.ok)throw Error();
   const st=await r.json();
   if(st.configured){
    summary.textContent=`Đang dùng proxy: ${st.masked}`;
   }else if(st.vpn_bridge?.active){
    const loc=[st.vpn_bridge.country_code,st.vpn_bridge.city,st.vpn_bridge.exit_ip].filter(Boolean).join(' · ');
    summary.textContent=`VPN tách luồng Muse: Đang bật (${loc||'127.0.0.1:18619'}) — Codex vẫn dùng IP gốc`;
   }else{
    summary.textContent='Đang đi thẳng mạng gốc (không proxy)';
   }
  }catch{summary.textContent='Chưa đọc được cấu hình proxy Muse.';}
 };
 syncStatus();
 card.querySelector('[data-proxy-btn="test"]').onclick=async()=>{
  if(busy)return;setBusy(true);out.textContent='Đang kiểm tra IP và vùng qua proxy…';
  try{
   const res=await post('proxy',{action:'test',proxy:input.value});
   if(!res.ok){out.textContent='Lỗi kết nối proxy: '+(res.error||'không phản hồi');return;}
   const place=[res.city,res.country||res.countryCode].filter(Boolean).join(', ');
   const tag=res.region_verdict==='ok'?'✅':'⚠️';
   out.textContent=`${tag} IP ${res.ip} · ${place||'Không rõ vùng'} (${res.latencyMs}ms) — ${res.region_note}`;
  }catch(e){out.textContent=e.message;}finally{setBusy(false);}
 };
 card.querySelector('[data-proxy-btn="clear"]').onclick=async()=>{
  if(busy)return;setBusy(true);out.textContent='Đang gỡ proxy và khởi động lại Muse Gateway…';
  try{
   const res=await post('proxy',{action:'clear'});
   input.value='';
   out.textContent=res.online?'Đã gỡ proxy và khởi động lại Muse Gateway thành công.':'Đã gỡ proxy (hãy mở lại App nếu cổng 18610 chưa lên).';
   notice('Đã gỡ proxy của Muse Gateway.');
   await syncStatus();await refresh();
  }catch(e){out.textContent=e.message;}finally{setBusy(false);}
 };
 form.onsubmit=async event=>{
  event.preventDefault();if(busy)return;
  if(!input.value.trim()){out.textContent='Nhập chuỗi proxy HTTP Mỹ (US) trước khi lưu.';return;}
  setBusy(true);out.textContent='Đang lưu proxy và khởi động lại Muse Gateway…';
  try{
   const res=await post('proxy',{action:'save',proxy:input.value});
   input.value='';
   out.textContent=res.online?`Đã lưu (${res.proxy.masked}) và khởi động lại Muse Gateway thành công.`:`Đã lưu (${res.proxy.masked}). Hãy khởi động lại App để áp dụng.`;
   notice('Đã cập nhật Proxy cho Muse Gateway.');
   await syncStatus();await refresh();
  }catch(e){out.textContent=e.message;}finally{setBusy(false);}
 };
}
