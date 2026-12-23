import {acceptsNewVideo,verifiedSession} from './video-eligibility.js';
import {apiJSON as defaultApiJSON,GatewayError} from './muse-api-client.js';
const options=value=>({admin:true,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
const ALLOWED_COOKIES=['hatch_sess','hatch_vml','hatch_native_auth_device','__Host-hatch_one_tap'];
let importing=false;

export function sessionCookies(session){
 if(typeof session!=='string'||session.length>15500)throw new GatewayError('Kiểm tra thông tin phiên Muse.',400);
 const text=session.trim(),cookies=Object.create(null),expires=Object.create(null);
 let pairs;
 if(text.startsWith('[')){
  let items;
  try{items=JSON.parse(text);}catch{throw new GatewayError('Danh sách cookie JSON chưa đúng định dạng.',400);}
  if(!Array.isArray(items))throw new GatewayError('Danh sách cookie JSON chưa đúng định dạng.',400);
  pairs=items.map(item=>[item?.name,item?.value,item?.expirationDate]);
 }else{
  pairs=text.replace(/^cookie\s*:\s*/i,'').split(';').map(pair=>{
   const i=pair.indexOf('=');
   return i<1?[]:[pair.slice(0,i).trim(),pair.slice(i+1).trim()];
  });
 }
 for(const [key,value,expiry] of pairs){
  if(!ALLOWED_COOKIES.includes(key))continue;
  if(typeof value!=='string'||!value||/[\s;\x00-\x1f\x7f]/.test(value))throw new GatewayError('Giá trị cookie Muse chưa hợp lệ.',400);
  if(cookies[key]&&cookies[key]!==value)throw new GatewayError('Có nhiều giá trị cho cùng một cookie. Hãy dán cookie của một phiên Muse.',400);
  cookies[key]=value;
  if(Number.isFinite(expiry)&&expiry>0&&Number.isSafeInteger(Math.floor(expiry)))expires[key]=Math.floor(expiry);
 }
 if(!cookies.hatch_sess||!cookies.hatch_vml)throw new GatewayError('Phiên cần đủ hatch_sess và hatch_vml.',400);
 return {cookies,expires};
}

function extractEntryCredentials(entry){
 if(typeof entry==='string')return sessionCookies(entry);
 if(!entry||typeof entry!=='object')throw new GatewayError('Thiếu thông tin phiên Muse.',400);
 if(typeof entry.session==='string'&&entry.session.trim())return sessionCookies(entry.session);
 if(typeof entry.cookie_header==='string'&&entry.cookie_header.trim())return sessionCookies(entry.cookie_header);
 if(typeof entry.cookie==='string'&&entry.cookie.trim())return sessionCookies(entry.cookie);
 if(Array.isArray(entry.cookies))return sessionCookies(JSON.stringify(entry.cookies));
 if(entry.cookies&&typeof entry.cookies==='object'){
  const cookies=Object.create(null),expires=Object.create(null);
  const rawExp=(entry.expires&&typeof entry.expires==='object')?entry.expires:(entry.cookies_exp&&typeof entry.cookies_exp==='object'?entry.cookies_exp:{});
  for(const key of ALLOWED_COOKIES){
   const value=entry.cookies[key];
   if(value==null||value==='')continue;
   if(typeof value!=='string'||/[\s;\x00-\x1f\x7f]/.test(value))throw new GatewayError('Giá trị cookie Muse chưa hợp lệ.',400);
   cookies[key]=value;
   const expiry=Number(rawExp[key]);
   if(Number.isFinite(expiry)&&expiry>0&&Number.isSafeInteger(Math.floor(expiry)))expires[key]=Math.floor(expiry);
  }
  if(!cookies.hatch_sess||!cookies.hatch_vml)throw new GatewayError('Phiên cần đủ hatch_sess và hatch_vml.',400);
  return {cookies,expires};
 }
 throw new GatewayError('Thiếu chuỗi cookie hoặc trường cookies (hatch_sess, hatch_vml).',400);
}

function accountId(input){
 const id=typeof input==='string'?input:input?.id;
 if(typeof id!=='string'||!/^[a-f0-9]{12}$/.test(id))throw new GatewayError('Mã tài khoản Muse không hợp lệ.',400);
 return id;
}

export function normalizeAccountIds(ids,{required=false,max=200}={}){
 if(ids==null){
  if(required)throw new GatewayError('Chọn ít nhất một tài khoản Muse.',400);
  return null;
 }
 if(!Array.isArray(ids))throw new GatewayError('Danh sách mã tài khoản không hợp lệ.',400);
 const out=[],seen=new Set();
 for(const raw of ids){
  const id=accountId(raw);
  if(seen.has(id))continue;
  seen.add(id);out.push(id);
  if(out.length>max)throw new GatewayError(`Tối đa ${max} tài khoản trong một thao tác hàng loạt.`,400);
 }
 if(required&&!out.length)throw new GatewayError('Chọn ít nhất một tài khoản Muse.',400);
 return out;
}

export function accountLabel(value){
 if(typeof value!=='string')throw new GatewayError('Nhập tên tài khoản.',400);
 const label=value.trim();
 if(!label||label.length>64||/[\x00-\x1f=;]/.test(label))throw new GatewayError('Tên tài khoản cần từ 1 đến 64 ký tự hợp lệ.',400);
 return label;
}

export function parseBulkAccountsInput(input){
 const maxItems=100;
 let records=[];
 if(Array.isArray(input)){
  records=input.map((item,idx)=>({line:idx+1,item}));
 }else if(input&&typeof input==='object'&&Array.isArray(input.accounts)){
  records=input.accounts.map((item,idx)=>({line:idx+1,item}));
 }else{
  const raw=String(typeof input==='string'?input:(input?.raw??'')).trim();
  if(!raw)throw new GatewayError('Dán danh sách JSON hoặc từng dòng “Tên | cookie” để nhập nhiều tài khoản.',400);
  if(raw.startsWith('[')||raw.startsWith('{')){
   let parsed;
   try{parsed=JSON.parse(raw);}catch{throw new GatewayError('JSON nhập hàng loạt chưa đúng cú pháp.',400);}
   const list=Array.isArray(parsed)?parsed:Array.isArray(parsed?.accounts)?parsed.accounts:null;
   if(!list)throw new GatewayError('JSON cần là mảng [{label, session}] hoặc đối tượng {accounts: [...]}.',400);
   if(list.length&&list.every(x=>x&&typeof x==='object'&&typeof x.name==='string'&&typeof x.value==='string'&&!('label' in x)&&!('cookies' in x)&&!('session' in x))){
    throw new GatewayError('Đây là mảng cookie của 1 tài khoản. Hãy dùng tab “Thêm 1 tài khoản” hoặc bọc thành [{"label":"Tên","cookies":[...]}].',400);
   }
   records=list.map((item,idx)=>({line:idx+1,item}));
  }else{
   const lines=raw.split(/\r?\n/);
   let autoIndex=1;
   for(let i=0;i<lines.length;i++){
    const trimmed=lines[i].trim();
    if(!trimmed||trimmed.startsWith('#')||trimmed.startsWith('//'))continue;
    let label='',session='';
    const pipe=trimmed.indexOf('|');
    const tab=trimmed.indexOf('\t');
    if(pipe>0){
     label=trimmed.slice(0,pipe).trim();
     session=trimmed.slice(pipe+1).trim();
    }else if(tab>0){
     label=trimmed.slice(0,tab).trim();
     session=trimmed.slice(tab+1).trim();
    }else{
     const colon=trimmed.indexOf(':');
     const left=colon>0?trimmed.slice(0,colon).trim():'';
     if(colon>0&&left&&!/[=;]/.test(left)&&left.toLowerCase()!=='cookie'){
      label=left;
      session=trimmed.slice(colon+1).trim();
     }else{
      label=`Muse ${String(autoIndex).padStart(2,'0')}`;
      session=trimmed;
     }
    }
    autoIndex++;
    records.push({line:i+1,item:{label,session}});
   }
  }
 }
 if(!records.length)throw new GatewayError('Không tìm thấy tài khoản nào trong dữ liệu dán vào.',400);
 if(records.length>maxItems)throw new GatewayError(`Mỗi lượt nhập tối đa ${maxItems} tài khoản.`,400);
 const items=[],invalid=[];
 for(const {line,item} of records){
  const rawLabel=typeof item?.label==='string'?item.label.trim():'';
  try{
   const label=accountLabel(rawLabel||`Muse ${String(line).padStart(2,'0')}`);
   const credentials=extractEntryCredentials(item);
   items.push({line,label,...credentials});
  }catch(err){
   invalid.push({line,label:rawLabel||`Dòng ${line}`,error:err.message||'Dữ liệu không hợp lệ.'});
  }
 }
 return {items,invalid};
}

export function sessionState(a,now=Date.now()/1000){
 if(a.status==='expired'||(a.expires_at>0&&!a.expires_estimated&&a.expires_at<=now))return 'expired';
 if(a.status==='active'&&a.ok===true&&a.essential_ok===true)return 'active';
 return 'needs_check';
}

export function accountView(a){
 return {id:a.id,label:a.label,status:a.status,enabled:a.enabled,verified:a.ok===true,
  video_paused:a.video_paused===true,video_ready:acceptsNewVideo(a),session_live:verifiedSession(a),
  session_state:sessionState(a),essential_ok:a.essential_ok,checked_at:a.checked_at||null,
  expires_at:a.expires_estimated?null:(a.expires_at||null),
  cooldown_until:a.video_cooldown_until||a.cooldown_until||null,
  cooldown_left:Number.isFinite(a.video_cooldown_left)?a.video_cooldown_left:0,
  video_24h_count:Number.isFinite(a.video_24h_count)?a.video_24h_count:0,
  quota:a.quota?{
   found:a.quota.found!==false,
   weekly_used_pct:a.quota.weekly_used_pct,
   extra_used_pct:a.quota.extra_used_pct,
   weekly_reset:typeof a.quota.weekly_reset==='string'&&!/[\u3400-\u9fff]/u.test(a.quota.weekly_reset)?a.quota.weekly_reset:null,
   extra_left:typeof a.quota.extra_left==='string'&&!/[\u3400-\u9fff]/u.test(a.quota.extra_left)?a.quota.extra_left:null,
   checked_at:a.quota.checked_at||null
  }:null};
}

export async function listMuseAccounts(deps={}){
 const apiJSON=deps.apiJSON||defaultApiJSON;
 const {accounts}=await apiJSON('/admin/accounts',{admin:true});
 return (accounts||[]).map(accountView);
}

const updating=new Set();
export async function manageMuseAccount(action,input,deps={}){
 const apiJSON=deps.apiJSON||defaultApiJSON;
 const id=accountId(input);
 if(updating.has(id))throw new GatewayError('Tài khoản đang được cập nhật. Vui lòng chờ kết quả.',409);
 updating.add(id);
 const route='/admin/accounts/'+id;
 try{
  switch(action){
   case 'account-session': {
    const credentials=sessionCookies(input.session);
    const result=await apiJSON(route+'/cookies',options(credentials));
    if(result?.ok!==true||result.id!==id)throw new GatewayError('Chưa xác nhận được thay đổi. Hãy đồng bộ lại tài khoản.');
    return {id,updated:true,checking:result.auto_check===true};
   }
   case 'account-rename': {
    const label=accountLabel(input.label);
    const accounts=await listMuseAccounts(deps);
    if(accounts.some(a=>a.id!==id&&a.label.toLowerCase()===label.toLowerCase()))throw new GatewayError('Tên tài khoản đã có.',409);
    const row=await apiJSON(route,{...options({label}),method:'PATCH'});
    if(row.id!==id||row.label!==label)throw new GatewayError('Chưa xác nhận được tên mới.');
    return {id,label};
   }
   case 'account-delete': {
    const result=await apiJSON(route,{admin:true,method:'DELETE'});
    if(result?.id!==id||result.deleted!==true)throw new GatewayError('Chưa xác nhận được việc xóa tài khoản.');
    return {id,deleted:true};
   }
   case 'account-check': {
    const result=await apiJSON(route+'/test',{...options({}),timeout:30000});
    const row=(await listMuseAccounts(deps)).find(a=>a.id===id);
    if(!row)throw new GatewayError('Tài khoản đã được xóa.',404);
    const state=row.session_state==='active'&&result.ok!==true?'needs_check':row.session_state;
    return {id,state,checked_at:row.checked_at,quota:row.quota};
   }
   default: throw new GatewayError('Thao tác tài khoản không hợp lệ.',400);
  }
 }finally{updating.delete(id);}
}

export async function addMuseAccount(input,deps={}){
 const apiJSON=deps.apiJSON||defaultApiJSON;
 if(importing)throw new GatewayError('Đang thêm một tài khoản. Hãy chờ đồng bộ.',409);
 const label=accountLabel(input.label);
 const credentials=sessionCookies(input.session);
 importing=true;
 try{
  const info=await apiJSON('/admin/status',{admin:true});
  if(info.video_routing!==true)throw new GatewayError('Khởi động bản Muse có hỗ trợ luân phiên trước khi thêm tài khoản.');
  if((info.accounts||[]).some(a=>a.label.toLowerCase()===label.toLowerCase()))throw new GatewayError('Tên tài khoản đã có. Hãy kiểm tra danh sách.',409);
  const result=await apiJSON('/admin/accounts',options({label,...credentials,video_paused:true}));
  if(!result.added?.[0]?.video_paused)throw new GatewayError('Chưa xác nhận trạng thái dự phòng. Hãy đồng bộ danh sách.');
  return {id:result.added[0].id,label,video_paused:true};
 }finally{importing=false;}
}

export async function bulkImportMuseAccounts(input,deps={}){
 const apiJSON=deps.apiJSON||defaultApiJSON;
 if(importing)throw new GatewayError('Đang nhập tài khoản khác. Vui lòng chờ hoàn tất.',409);
 const {items,invalid}=parseBulkAccountsInput(input);
 importing=true;
 try{
  const info=await apiJSON('/admin/status',{admin:true});
  if(info.video_routing!==true)throw new GatewayError('Khởi động bản Muse có hỗ trợ luân phiên trước khi thêm tài khoản.');
  const existing=new Set((info.accounts||[]).map(a=>String(a.label||'').trim().toLowerCase()));
  const added=[],skipped=[],errors=[...invalid];
  for(const item of items){
   const key=item.label.toLowerCase();
   if(existing.has(key)){
    skipped.push({line:item.line,label:item.label,reason:'Tên tài khoản đã tồn tại.'});
    continue;
   }
   try{
    const result=await apiJSON('/admin/accounts',options({label:item.label,cookies:item.cookies,expires:item.expires,video_paused:true}));
    if(!result.added?.[0]?.id)throw new GatewayError('Không nhận được mã tài khoản sau khi thêm.');
    existing.add(key);
    added.push({id:result.added[0].id,label:item.label,video_paused:true});
   }catch(err){
    errors.push({line:item.line,label:item.label,error:err.message||'Chưa thêm được tài khoản.'});
   }
  }
  return {total:items.length+invalid.length,added,skipped,errors};
 }finally{importing=false;}
}

export async function setVideoRouting({id,paused},deps={}){
 const apiJSON=deps.apiJSON||defaultApiJSON;
 if(!/^[a-f0-9]{12}$/.test(id)||typeof paused!=='boolean')throw new GatewayError('Lựa chọn tài khoản không hợp lệ.',400);
 return apiJSON('/admin/accounts/'+id+'/video-routing',options({paused}));
}

export async function bulkSetVideoRouting(input,deps={}){
 const paused=input?.paused;
 if(typeof paused!=='boolean')throw new GatewayError('Trạng thái luân phiên/dự phòng không hợp lệ.',400);
 const ids=normalizeAccountIds(input?.ids,{required:true});
 const accounts=await listMuseAccounts(deps);
 const byId=new Map(accounts.map(a=>[a.id,a]));
 const updated=[],skipped=[],failed=[];
 for(const id of ids){
  const acc=byId.get(id);
  if(!acc){failed.push({id,label:id,error:'Không tìm thấy tài khoản.'});continue;}
  if(acc.video_paused===paused){
   skipped.push({id,label:acc.label,reason:paused?'Đã ở trạng thái dự phòng.':'Đang ở chế độ luân phiên.'});
   continue;
  }
  if(!paused&&!acc.session_live){
   skipped.push({id,label:acc.label,reason:'Phiên chưa xác minh hoạt động nên không thể bật luân phiên.'});
   continue;
  }
  try{
   await setVideoRouting({id,paused},deps);
   updated.push({id,label:acc.label,video_paused:paused});
  }catch(err){
   failed.push({id,label:acc.label,error:err.message||'Không đổi được chế độ.'});
  }
 }
 return {paused,total:ids.length,updated,skipped,failed};
}

export async function autoPauseHighQuotaAccounts(input={},deps={}){
 const rawThreshold=input?.threshold==null?90:Number(input.threshold);
 if(!Number.isFinite(rawThreshold)||rawThreshold<1||rawThreshold>100){
  throw new GatewayError('Ngưỡng % hạn mức tuần cần nằm trong khoảng 1–100%.',400);
 }
 const threshold=Math.round(rawThreshold*10)/10;
 const filterIds=normalizeAccountIds(input?.ids,{required:false});
 const idSet=filterIds?new Set(filterIds):null;
 const accounts=await listMuseAccounts(deps);
 const targets=accounts.filter(a=>(!idSet||idSet.has(a.id))&&!a.video_paused&&Number.isFinite(a.quota?.weekly_used_pct)&&a.quota.weekly_used_pct>=threshold);
 const paused=[],failed=[];
 for(const acc of targets){
  try{
   await setVideoRouting({id:acc.id,paused:true},deps);
   paused.push({id:acc.id,label:acc.label,weekly_used_pct:acc.quota.weekly_used_pct});
  }catch(err){
   failed.push({id:acc.id,label:acc.label,error:err.message||'Chưa chuyển được sang dự phòng.'});
  }
 }
 return {threshold,matched:targets.length,paused,failed};
}

export async function bulkCheckMuseAccounts(input={},deps={}){
 const filterIds=normalizeAccountIds(input?.ids,{required:false});
 const accounts=await listMuseAccounts(deps);
 const byId=new Map(accounts.map(a=>[a.id,a]));
 const targets=filterIds?filterIds.map(id=>byId.get(id)).filter(Boolean):accounts;
 const results=[];
 let active=0,expired=0,needs_check=0,failed=0;
 for(const acc of targets){
  try{
   const res=await manageMuseAccount('account-check',{id:acc.id},deps);
   if(res.state==='active')active++;
   else if(res.state==='expired')expired++;
   else needs_check++;
   results.push({id:acc.id,label:acc.label,ok:true,state:res.state,checked_at:res.checked_at});
  }catch(err){
   failed++;
   results.push({id:acc.id,label:acc.label,ok:false,state:acc.session_state,error:err.message||'Chưa kiểm tra được phiên.'});
  }
 }
 return {total:targets.length,checked:targets.length-failed,active,expired,needs_check,failed,results};
}

export async function bulkRefreshMuseQuotas(input={},deps={}){
 const apiJSON=deps.apiJSON||defaultApiJSON;
 const filterIds=normalizeAccountIds(input?.ids,{required:false});
 const accounts=await listMuseAccounts(deps);
 const byId=new Map(accounts.map(a=>[a.id,a]));
 const targets=filterIds?filterIds.map(id=>byId.get(id)).filter(Boolean):accounts;
 const results=[];
 let refreshed=0,failed=0;
 for(const acc of targets){
  const before=acc.quota?.checked_at||0;
  try{
   const q=await apiJSON('/admin/accounts/'+acc.id+'/quota',{admin:true,method:'POST',timeout:25000,headers:{'Content-Type':'application/json'},body:'{}'});
   const updated=Boolean(q&&(q.found!==false)&&((q.checked_at||0)>before||Number.isFinite(q.weekly_used_pct)));
   if(updated)refreshed++;
   results.push({id:acc.id,label:acc.label,ok:true,refreshed:updated,weekly_used_pct:q?.weekly_used_pct??null,extra_used_pct:q?.extra_used_pct??null});
  }catch(err){
   failed++;
   results.push({id:acc.id,label:acc.label,ok:false,refreshed:false,error:err.message||'Chưa đọc được hạn mức.'});
  }
 }
 return {total:targets.length,refreshed,failed,results};
}
