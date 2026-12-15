const endpoint='/api/studio/channel-chrome';
export const chromeOrigin=new URL(import.meta.url).origin;
async function request(url,body,origin=chromeOrigin){
  const response=await fetch(new URL(url,origin),body?{method:'POST',headers:{'Content-Type':'application/json','X-Abyss-Client':'1'},body:JSON.stringify(body)}:{cache:'no-store'});
  const reply=await response.json();
  if(!response.ok)throw Error(reply.error || 'Chưa đọc được cấu hình.');
  return reply;
}
let profileOrigin=chromeOrigin;
export async function getChromeSettings(channel){
  const url=endpoint+'?channel='+encodeURIComponent(channel);
  const production=['4320','4321'].includes(new URL(chromeOrigin).port);
  const primary=location.port==='4320'?location.origin:'http://127.0.0.1:4320';
  const origins=production?[primary,'http://127.0.0.1:4321']:[chromeOrigin];
  let legacy,lastError;
  for(const origin of origins){
    try{
      const data=await request(url,null,origin);
      if(data.supportsProfileProxy){profileOrigin=origin;return data;}
      legacy??={origin,data};
    }catch(error){lastError=error;}
  }
  if(legacy){profileOrigin=legacy.origin;return legacy.data;}
  throw lastError;
}
export const launchChannelChrome=params=>request(endpoint+'/open',params,profileOrigin);
export async function syncYoutubeAnalytics(id){
  const status=await request('/api/studio/youtube?channel='+encodeURIComponent(id));
  if(status.channel!==id || !status.authorized)throw Error('Cần kết nối Google cho đúng kênh trước khi đồng bộ Analytics.');
  return request('/api/studio/youtube',{action:'sync',channel:id});
}
async function completeReturn(channel,callback){
  const url='/api/studio/youtube?channel='+encodeURIComponent(channel);
  const status=await request(url);
  if(status.manualReturn)return request('/api/studio/youtube',{action:'complete-authorization',channel,callback});
  const a=status.authorization;
  if(!a?.url || a.expiresAt<=Date.now())throw Error('Lượt cấp quyền đã kết thúc. Bấm Chép liên kết Google để bắt đầu lượt mới.');
  let pasted;try{pasted=new URL(callback);}catch{}
  const issued=new URL(a.url).searchParams;
  const target=new URL(issued.get('redirect_uri'));
  if(target.protocol!=='http:' || target.hostname!=='127.0.0.1' || !target.port ||
     !pasted || pasted.username || pasted.password || pasted.hash || pasted.origin!==target.origin ||
     pasted.pathname!=='/' || target.pathname!=='/' || pasted.searchParams.getAll('state').length!==1 ||
     pasted.searchParams.get('state')!==issued.get('state'))throw Error('Địa chỉ trả về chưa khớp lượt đang chờ của kênh này. Chép toàn bộ địa chỉ từ lượt Google hiện tại.');
  const q=pasted.searchParams,code=q.get('code'),denied=Boolean(q.get('error'));
  if(Boolean(code)===denied || q.getAll('code').length>1 || q.getAll('error').length>1 ||
     (q.has('iss') && (q.getAll('iss').length!==1 || q.get('iss')!=='https://accounts.google.com')))
    throw Error('Địa chỉ chưa có mã trả về hợp lệ của Google.');
  let reply;
  try{
    const response=await fetch(new URL('/manual-return',target),{method:'POST',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
      headers:{'Content-Type':'application/json','X-Abyss-Client':'1'},body:JSON.stringify({state:issued.get('state'),code,denied})});
    reply=await response.json();
  }catch{/* The automatic callback might already have consumed this return. */}
  if(reply && !reply.ok)throw Error(reply.message);
  for(let n=0;n<12;n++){
    const result=await request(url);
    if(result.lastConnection?.id===a.id && result.lastConnection.channels?.length)return result;
    if(!result.authorization)throw Error(result.message || 'Lượt chờ đã kết thúc. Hãy bắt đầu lượt mới.');
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  throw Error('App chưa nhận được phản hồi từ lượt Google này. Kiểm tra thời hạn của liên kết rồi thử lại.');
}
export function callbackForm(form,afterSuccess){
  form.innerHTML='<label>Liên kết Google trả về <input type="text" inputmode="url" autocomplete="off" spellcheck="false" maxlength="8192" placeholder="http://127.0.0.1:…/?state=…"></label> <button type="submit">Hoàn tất kết nối</button><small>Nếu Chrome dừng ở địa chỉ 127.0.0.1 sau khi cấp quyền, dán toàn bộ địa chỉ vào đây.</small><span role="status" aria-live="polite"></span>';
  const input=form.querySelector('input'),button=form.querySelector('button'),info=form.querySelector('[role=status]');
  let channel=null,version=0,pending=false;
  function controls(){button.disabled=!channel || !input.value.trim() || pending;input.disabled=!channel || pending;}
  input.oninput=controls;
  form.onsubmit=async event=>{
    event.preventDefault();
    if(button.disabled)return;
    const token=version,callback=input.value.trim();input.value='';pending=true;controls();
    info.textContent='Đang kiểm tra mã trả về với Google…';
    try{
      const result=await completeReturn(channel,callback);
      if(token!==version)return;
      if(result.channel!==channel || !result.lastConnection?.channels?.length)throw Error('App chưa nhận được xác nhận từ Google.');
      const names=result.lastConnection.channels.map(id=>result.channels.find(c=>c.id===id)?.title || id);
      info.textContent='Đã kết nối '+names.join(', ')+'. App đang cập nhật số liệu.';
      afterSuccess(result);
    }catch(e){if(token===version)info.textContent=e.message;}
    finally{if(token===version){pending=false;controls();}}
  };
  controls();
  return id=>{
    if(id===channel)return;
    version++;channel=id;pending=false;input.value='';info.textContent='';controls();
  };
}
export function consentLinks(root){
  const create=root.querySelector('[data-consent-copy]'),box=root.querySelector('[data-consent-box]');
  const input=box.querySelector('input'),open=root.querySelector('[data-google-here]'),feedback=root.querySelector('[data-consent-status]');
  if(open)open.hidden=/\bElectron\//i.test(navigator.userAgent);
  let channel=null,serial=0,timer,poll,watchId='';
  const form=callbackForm(root.querySelector('[data-google-return]'),()=>{
    clear();feedback.textContent='';clearTimeout(poll);watchId='';sessionStorage.removeItem(watchKey());
  });
  const watchKey=()=> 'abyss-consent-watch:'+channel?.yt;
  function clear(){box.hidden=true;input.value='';clearTimeout(timer);}
  async function check(ticket=serial){
    clearTimeout(poll);
    if(!channel?.yt)return;
    const key=watchKey();
    try{
      const s=await request('/api/studio/youtube?channel='+encodeURIComponent(channel.yt));
      if(ticket!==serial || s.channel!==channel.yt)return;
      if(s.authorization){
        watchId=s.authorization.id;sessionStorage.setItem(key,watchId);
        poll=setTimeout(()=>check(ticket),2000);
      }else{
        const id=watchId || sessionStorage.getItem(key);
        if(!id)return;
        clear();watchId='';sessionStorage.removeItem(key);
        feedback.textContent=s.lastConnection?.id===id && s.lastConnection.channels.includes(channel.yt)
          ?'Đã kết nối '+channel.title+'. App đang cập nhật số liệu.':s.message || 'Lượt chờ đã kết thúc. Bấm Chép liên kết Google để lấy lượt mới.';
      }
    }catch{if(ticket===serial && sessionStorage.getItem(key))poll=setTimeout(()=>check(ticket),4000);}
  }
  async function acquire(inThisTab){
    if(!channel?.yt)return;
    const ticket=++serial;create.disabled=true;if(open)open.disabled=true;feedback.textContent='Đang lấy liên kết Google…';
    try{
      const {authorization:a}=await request('/api/studio/youtube',{action:'authorize',channel:channel.yt,expected:channel.yt});
      if(ticket!==serial)return;
      if(!a?.url || a.expected!==channel.yt)throw Error('Chưa nhận được liên kết Google cho kênh này.');
      sessionStorage.setItem(watchKey(),a.id);check(ticket);
      if(inThisTab){location.assign(a.url);return;}
      box.hidden=false;input.value=a.url;
      clearTimeout(timer);timer=setTimeout(()=>{clear();feedback.textContent='Liên kết đã hết hạn. Bấm chép để lấy liên kết mới.';},Math.max(0,a.expiresAt-Date.now()));
      const time=new Date(a.expiresAt).toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit'});
      try{await navigator.clipboard.writeText(a.url);if(ticket===serial)feedback.textContent='Đã chép. Dán vào thanh địa chỉ Chrome của kênh trước '+time+'.';}
      catch{if(ticket===serial){input.focus();input.select();feedback.textContent='Liên kết đã được chọn. Bấm Ctrl+C rồi dán vào Chrome của kênh trước '+time+'.';}}
    }catch(e){if(ticket===serial){clear();feedback.textContent=e.message;}}
    finally{if(ticket===serial){create.disabled=false;if(open)open.disabled=false;}}
  }
  create.onclick=()=>acquire(false);
  if(open)open.onclick=()=>acquire(true);
  const select=selected=>{
    if(selected?.id===channel?.id && selected?.yt===channel?.yt)return;
    serial++;channel=selected;watchId='';clear();clearTimeout(poll);form(channel?.yt || null);feedback.textContent='';create.disabled=!channel?.yt;if(open)open.disabled=!channel?.yt;
    if(channel?.yt)check();
  };
  select.refresh=()=>check();
  return select;
}
export function chromeManager(root){
  const el=id=>root.querySelector('#chrome-'+id);
  const connect=consentLinks(el('consent'));
  let channel,config=null,version=0,working=false,directoryStamp='',authorizationState='',addingProxy=false;
  let typedProxy=false,reuseProxy=null,canSaveCredentials=false;
  function mask(visible=false){
    el('proxy').type=visible?'text':'password';
    el('visibility').textContent=visible?'Ẩn':'Hiện';
    el('visibility').setAttribute('aria-label',(visible?'Ẩn':'Hiện')+' địa chỉ proxy');
    el('visibility').setAttribute('aria-pressed',String(visible));
  }
  let profiles=[],baseline={},profileCapable=false;
  const personal=()=>el('mode').value==='existing';
  const selectedProfile=()=>profiles.find(p=>p.key===el('profile').value);
  function bindingChanged(){return !!config && (personal()!== (config.mode==='existing') || (personal() && config.profile!==el('profile').value));}
  function networkChanged(){
    return !!config && ((baseline.proxy||'')!==el('proxy').value.trim() || Boolean(reuseProxy) ||
      (typedProxy && baseline.hasProxyAuth) || (!!el('proxy').value.trim() && (baseline.proxyColor||'teal')!==el('color').value));
  }
  function hasEdits(){return bindingChanged() || networkChanged();}
  function showNetwork(){
    baseline=personal()?(selectedProfile()||{}):(config?.mode==='dedicated'?config:{});
    typedProxy=false;reuseProxy=null;addingProxy=false;mask();
    el('proxy').value=baseline.proxy || '';el('color').value=baseline.proxyColor || 'teal';
    el('install').hidden=true;el('extension-path').value='';
  }
  function controls(){
    const ready=!!config && !working,pc=personal(),profile=selectedProfile();
    const editable=ready && (!pc || (profileCapable && !!profile));
    el('personal').hidden=!pc;el('network').hidden=pc && !profile;
    el('pc-network').hidden=!pc || !profile;el('dedicated-help').hidden=pc;
    el('proxy-label').textContent=pc?'Proxy của '+(profile?.name||'hồ sơ'):'Proxy cho Chrome riêng';
    const connection={offline:'Chưa thấy tiện ích kết nối. Nếu đã cài, hãy bật Abyss Proxy trong đúng hồ sơ Chrome.',pending:'Đang chờ Chrome áp dụng.',
      blocked:'Chrome chưa xác nhận proxy. Mở chrome://extensions trong hồ sơ này, tắt tiện ích VPN hoặc proxy đang dùng chung và giữ Abyss Proxy bật. Nếu Chrome khóa công tắc, kiểm tra chrome://policy.',
      applied:profile?.proxy?'Chrome đã áp dụng proxy.':'Tiện ích đã kết nối. Hồ sơ dùng cấu hình mạng của Chrome.'};
    el('connection').textContent=profileCapable?(connection[profile?.connection]||''):'Mở lại dịch vụ Abyss để quản lý proxy hồ sơ.';
    el('extension').disabled=!editable;
    el('mode').disabled=el('profile').disabled=!ready;
    el('proxy').disabled=el('visibility').disabled=el('reuse').disabled=!editable;
    el('color').disabled=!editable || !el('proxy').value.trim();
    const tag=el('key-state'),authenticated=reuseProxy?reuseProxy.hasProxyAuth:
      typedProxy?el('proxy').value.includes('@'):baseline.hasProxyAuth;
    tag.hidden=!el('proxy').value.trim();tag.dataset.color=el('color').value;
    tag.textContent=authenticated?'Có tài khoản':'Proxy';
    el('clear-proxy').disabled=!editable || !el('proxy').value;
    el('reload').disabled=working;el('add-proxy').disabled=!ready;
    el('add-proxy').textContent=baseline.proxy?'Sửa proxy':'Thêm proxy';
    el('save-network').hidden=!pc;el('save-network').disabled=!editable || !networkChanged();
    el('save').textContent=pc?'Lưu hồ sơ cho kênh':addingProxy?'Lưu proxy':'Lưu cấu hình';
    el('save').disabled=!ready || (pc?(!profile || !bindingChanged() || networkChanged()):!hasEdits());
    const canOpen=ready && !hasEdits() && (!pc || !!profile);
    el('studio').disabled=!canOpen || (!channel?.yt && !config.supportsUnlinkedStudio);
    el('studio').title=canOpen && el('studio').disabled?'Gắn mã kênh ở mục Analytics hoặc khởi động lại dịch vụ để mở Studio.':'';
    el('google').disabled=!canOpen || !channel?.yt;
  }
  function directory(data){
    const stamp=JSON.stringify([data.profiles,data.bindings]);
    if(stamp===directoryStamp)return;
    directoryStamp=stamp;
    const previous=el('profile').value;
    el('profile').replaceChildren(new Option('Chọn hồ sơ trên PC',''),...data.profiles.map(p=>new Option(p.name+' · '+p.directory+(p.proxy?' · '+p.proxy:''),p.key)));
    el('profile').value=previous;
    const options=[],addresses=new Set();
    const list=el('bindings');list.replaceChildren();
    for(const binding of data.bindings){
      const row=list.insertRow(),name=row.insertCell(),label=data.profiles.find(p=>p.key===binding.profile);
      const link=document.createElement('a');link.className='text-link';link.textContent=binding.title;
      link.href='/control-room?channel='+encodeURIComponent(binding.id)+'#chrome';name.append(link);
      link.title='Cấu hình '+binding.title;
      if(binding.id===channel.id){row.className='selected-profile';link.setAttribute('aria-current','true');}
      row.insertCell().textContent=binding.mode==='dedicated'?'Chrome riêng':label?label.name+' · '+label.directory:binding.profile?'Hồ sơ đã rời PC':'Chưa chọn';
      const network=row.insertCell();
      if(binding.proxy){
        const tag=document.createElement('span');tag.className='proxy-tag';
        tag.dataset.color=binding.proxyColor || 'teal';tag.textContent=binding.hasProxyAuth?'Có tài khoản':'Proxy';
        const address=document.createElement('small');address.className='proxy-address';address.textContent=binding.proxy;
        network.append(tag,address);
        if(binding.mode!=='dedicated')continue;
        const key=binding.hasProxyAuth || addresses.has(binding.proxy)?'profile:'+binding.id:binding.proxy;
        addresses.add(binding.proxy);
        const option=new Option(binding.title+' · '+binding.proxy+(binding.hasProxyAuth?' · Có tài khoản':''),key);
        option.dataset.channel=binding.id; option.dataset.revision=binding.revision || '';
        option.dataset.proxy=binding.proxy; option.dataset.color=binding.proxyColor || 'teal';
        option.dataset.auth=String(!!binding.hasProxyAuth);options.push(option);
      }else network.textContent=binding.mode==='dedicated'?'Mạng mặc định':label?'Theo Chrome':'—';
    }
    for(const p of data.profiles.filter(p=>p.proxy)){
      const option=new Option(p.name+' · '+p.directory+' · '+p.proxy,'pc:'+p.key);
      Object.assign(option.dataset,{profile:p.key,revision:p.revision,proxy:p.proxy,color:p.proxyColor,auth:String(p.hasProxyAuth)});
      options.push(option);
    }
    el('reuse').replaceChildren(new Option('Chọn proxy đã lưu',''),...options);
    el('reuse-field').hidden=!options.length;
  }
  function apply(data,selection){
    directory(data);profiles=data.profiles;config={...data.settings,supportsUnlinkedStudio:data.supportsUnlinkedStudio};profileCapable=!!data.supportsProfileProxy;
    canSaveCredentials=!!data.supportsAuthenticatedProxy;
    el('mode').value=selection?'existing':config.mode;el('profile').value=selection || config.profile;
    showNetwork();controls();
  }
  async function load(selected,force=false,expired=false){
    const sameChannel=channel?.id===selected?.id && channel?.yt===selected?.yt;
    const auth=expired?'Cần cấp lại quyền':selected?.authorized?'Đã kết nối':'Chưa cấp quyền';
    if(!sameChannel || authorizationState!==auth){
      el('auth-state').textContent=auth;el('consent').open=!!selected?.yt && (expired || !selected.authorized);
      authorizationState=auth;
    }
    if(!force && sameChannel){channel=selected;return;}
    const token=++version;channel=selected;config=null;working=false;addingProxy=false;
    reuseProxy=null;typedProxy=false;canSaveCredentials=false;mask();el('color').value='teal';
    profiles=[];baseline={};profileCapable=false;el('install').hidden=true;
    connect(selected);el('consent').hidden=!selected?.yt;
    directoryStamp='';el('bindings').replaceChildren();el('reuse-field').hidden=true;
    el('mode').value='existing';el('profile').replaceChildren();el('proxy').value='';controls();
    el('message').textContent='';el('identity').textContent=selected?'Cấu hình · '+selected.title:'Cấu hình kênh';
    if(!selected)return;
    try{
      const reply=await getChromeSettings(selected.id);
      if(token===version)apply(reply);
    }catch(e){if(token===version)el('message').textContent=e.message;}
  }
  for(const id of ['mode','profile'])el(id).addEventListener('input',()=>{showNetwork();el('message').textContent='';controls();});
  el('color').addEventListener('input',controls);
  el('proxy').addEventListener('input',()=>{typedProxy=true;reuseProxy=null;controls();});
  el('visibility').onclick=()=>mask(el('proxy').type==='password');
  el('add-proxy').onclick=()=>{
    addingProxy=true;controls();
    if(personal() && !selectedProfile()){el('profile').focus();el('message').textContent='Chọn hồ sơ Chrome để gán proxy.';}
    else el('proxy').focus();
  };
  el('copy-path').onclick=async()=>{
    try{await navigator.clipboard.writeText(el('extension-path').value);el('message').textContent='Đã chép đường dẫn thư mục tiện ích.';}
    catch{el('extension-path').select();el('message').textContent='Bấm Ctrl+C để chép đường dẫn.';}
  };
  el('reuse').onchange=()=>{
    const source=el('reuse').selectedOptions[0]?.dataset;
    if(!source?.channel && !source?.profile)return;
    reuseProxy={channel:source.channel,profile:source.profile,revision:source.revision,hasProxyAuth:source.auth==='true'};
    typedProxy=false;el('proxy').value=source.proxy;el('color').value=source.color;mask();
    el('reuse').value='';controls();
  };
  el('clear-proxy').onclick=()=>{reuseProxy=null;typedProxy=true;mask();el('proxy').value='';el('proxy').focus();controls();};
  async function action(target){
    if(!config || working)return;
    const token=++version;working=true;controls();el('message').textContent='';
    try{
      const params={channel:channel.id,revision:config.revision};
      if(target==='extension'){
        const p=selectedProfile();
        const result=await request(endpoint+'/extension',{profile:p.key},profileOrigin);
        if(token===version){el('install-name').textContent=p.name+' · '+p.directory;el('extension-path').value=result.directory;el('install').hidden=false;}
      }else if(target==='save' || target==='profile'){
        const pc=personal(),profile=el('profile').value,network={proxy:el('proxy').value,proxyColor:el('color').value,replaceProxyAuth:typedProxy,reuseProxy};
        if(target==='profile' && !profileCapable)throw Error('Mở lại dịch vụ Abyss để lưu proxy cho hồ sơ này.');
        if(!pc && !canSaveCredentials && (network.proxy.includes('@') || network.proxyColor!==(baseline.proxyColor||'teal')))
          throw Error('Mở lại dịch vụ Abyss Studio để lưu proxy có tài khoản và màu.');
        const result=target==='profile'
          ?await request(endpoint+'/profile',{channel:channel.id,profile,revision:baseline.revision,...network},profileOrigin)
          :await request(endpoint,{...params,mode:el('mode').value,profile,...(!pc && network)},profileOrigin);
        if(token===version){
          apply(result,target==='profile'?profile:null);
          el('message').textContent=target==='profile'?'Đã lưu proxy cho '+selectedProfile().name+'. '+(bindingChanged()?'Bấm Lưu hồ sơ cho kênh để mở Studio bằng hồ sơ này.':'Bấm Mở YouTube Studio để tiếp tục.'):'Đã lưu hồ sơ cho '+channel.title+'.';
        }
      }else{
        const result=await launchChannelChrome({...params,target});
        if(token===version && target==='google')connect.refresh();
        if(token===version)el('message').textContent=result.waitingForProxy
          ?'Đã mở cửa sổ Chrome của '+channel.title+'. Làm theo hướng dẫn trong cửa sổ đó. Studio sẽ tự mở khi proxy đã sẵn sàng.'
          :'Đã gửi yêu cầu mở '+(target==='studio'?'YouTube Studio':'Google')+' trong hồ sơ của '+channel.title+'.';
      }
    }catch(e){if(token===version)el('message').textContent=e.message;}
    finally{if(token===version){working=false;controls();}}
  }
  el('save-network').onclick=()=>action('profile');el('extension').onclick=()=>action('extension');
  el('save').onclick=()=>action('save');el('studio').onclick=()=>action('studio');el('google').onclick=()=>action('google');
  el('reload').onclick=()=>load(channel,true,authorizationState==='Cần cấp lại quyền');
  let refreshing=false;
  load.refresh=async()=>{
    if(!channel || !config || working || refreshing || root.hidden)return;
    const token=version;refreshing=true;
    try{
      const reply=await getChromeSettings(channel.id);
      if(token!==version || working)return;
      const dirty=addingProxy || hasEdits();
      const live=reply.profiles.find(p=>p.key===el('profile').value);
      const changed=reply.settings.revision!==config.revision || (personal() && live?.revision!==baseline.revision);
      if(changed && !dirty)apply(reply);
      else{
        directory(reply);profiles=reply.profiles;controls();
        if(changed)el('message').textContent='Phiên khác vừa lưu cấu hình. Bấm Tải lại cấu hình để xem thay đổi.';
      }
    }catch(e){if(token===version)el('message').textContent=e.message;}
    finally{refreshing=false;}
  };
  return load;
}
