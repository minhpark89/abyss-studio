import {acceptsNewVideo,verifiedSession} from './video-eligibility.js';
import {apiJSON,GatewayError} from './muse-api-client.js';
const options=value=>({admin:true,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
let importing=false;
function sessionCookies(session){
 if(typeof session!=='string'||session.length>15500)throw new GatewayError('Kiểm tra thông tin phiên Muse.',400);
 const text=session.trim(),cookies=Object.create(null),expires=Object.create(null);
 let pairs;
 if(text.startsWith('[')){
  let items;
  try{items=JSON.parse(text);}catch{throw new GatewayError('Danh sách cookie JSON chưa đúng định dạng.',400);}
  pairs=items.map(item=>[item?.name,item?.value,item?.expirationDate]);
 }else{
  pairs=text.replace(/^cookie\s*:\s*/i,'').split(';').map(pair=>{
   const i=pair.indexOf('=');
   return i<1?[]:[pair.slice(0,i).trim(),pair.slice(i+1).trim()];
  });
 }
 for(const [key,value,expiry] of pairs){
  if(!['hatch_sess','hatch_vml','hatch_native_auth_device'].includes(key))continue;
  if(typeof value!=='string'||!value||/[\s;\x00-\x1f\x7f]/.test(value))throw new GatewayError('Giá trị cookie Muse chưa hợp lệ.',400);
  if(cookies[key]&&cookies[key]!==value)throw new GatewayError('Có nhiều giá trị cho cùng một cookie. Hãy dán cookie của một phiên Muse.',400);
  cookies[key]=value;
  if(Number.isFinite(expiry)&&expiry>0&&Number.isSafeInteger(Math.floor(expiry)))expires[key]=Math.floor(expiry);
 }
 if(!cookies.hatch_sess||!cookies.hatch_vml)throw new GatewayError('Phiên cần đủ hatch_sess và hatch_vml.',400);
 return {cookies,expires};
}
function accountId(input){
 const id=input?.id;
 if(typeof id!=='string'||!/^[a-f0-9]{12}$/.test(id))throw new GatewayError('Mã tài khoản Muse không hợp lệ.',400);
 return id;
}

function accountLabel(value){
 if(typeof value!=='string')throw new GatewayError('Nhập tên tài khoản.',400);
 const label=value.trim();
 if(!label||label.length>64||/[\x00-\x1f=;]/.test(label))throw new GatewayError('Tên tài khoản cần từ 1 đến 64 ký tự hợp lệ.',400);
 return label;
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
  quota:a.quota?{weekly_used_pct:a.quota.weekly_used_pct,extra_used_pct:a.quota.extra_used_pct,checked_at:a.quota.checked_at}:null};
}

export async function listMuseAccounts(){
 const {accounts}=await apiJSON('/admin/accounts',{admin:true});
 return accounts.map(accountView);
}

const updating=new Set();
export async function manageMuseAccount(action,input){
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
    const accounts=await listMuseAccounts();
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
    const row=(await listMuseAccounts()).find(a=>a.id===id);
    if(!row)throw new GatewayError('Tài khoản đã được xóa.',404);
    const state=row.session_state==='active'&&result.ok!==true?'needs_check':row.session_state;
    return {id,state,checked_at:row.checked_at};
   }
   default: throw new GatewayError('Thao tác tài khoản không hợp lệ.',400);
  }
 }finally{updating.delete(id);}
}
export async function addMuseAccount(input){
 if(importing)throw new GatewayError('Đang thêm một tài khoản. Hãy chờ đồng bộ.',409);
 const label=accountLabel(input.label);
 const credentials=sessionCookies(input.session);
 importing=true;
 try{
  const info=await apiJSON('/admin/status',{admin:true});
  if(info.video_routing!==true)throw new GatewayError('Khởi động bản Muse có hỗ trợ luân phiên trước khi thêm tài khoản.');
  if(info.accounts.some(a=>a.label.toLowerCase()===label.toLowerCase()))throw new GatewayError('Tên tài khoản đã có. Hãy kiểm tra danh sách.',409);
  const result=await apiJSON('/admin/accounts',options({label,...credentials,video_paused:true}));
  if(!result.added?.[0]?.video_paused)throw new GatewayError('Chưa xác nhận trạng thái dự phòng. Hãy đồng bộ danh sách.');
  return {id:result.added[0].id,label,video_paused:true};
 }finally{importing=false;}
}
export async function setVideoRouting({id,paused}){
 if(!/^[a-f0-9]{12}$/.test(id)||typeof paused!=='boolean')throw new GatewayError('Lựa chọn tài khoản không hợp lệ.',400);
 return apiJSON('/admin/accounts/'+id+'/video-routing',options({paused}));
}
