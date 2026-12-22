import fs from 'node:fs';
import path from 'node:path';
import {data} from './config.js';
import {atomicWriteJSON} from './atomic-fs.js';

import {changeCompetitor} from './competitor-watch.js';
const stages=['todo','doing','review','done'];
const levels=['normal','high','low'];
const colorSet=['sea','iris','sun','rose','blue'];
const uuidRe=/^([0-9a-f]{8}-[0-9a-f-]{27})$/i;
const safeChannelIdRe=/^[a-z0-9][a-z0-9_-]{1,63}$/i;
const slugRe=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ytIdRe=/^UC[A-Za-z0-9_-]{22}$/;
const normalize=value=>String(value||'').trim().normalize('NFC').toLocaleLowerCase('vi');
function fail(message,status=400){throw Object.assign(new Error(message),{status});}
function field(value,max,required=false){
 if(typeof value!=='string'||value.trim().length>max||(required&&!value.trim()))fail('Kiểm tra độ dài và các ô bắt buộc.');
 return value.trim();
}
function choice(value,choices){if(!choices.includes(value))fail('Giá trị đã chọn không hợp lệ.');return value;}
function version(row,input){
 if(row.version===undefined&&input.version===undefined)return;
 if((row.version??1)!==input.version)fail('Mục này vừa được cập nhật ở cửa sổ khác. Đóng và mở lại để sửa bản mới.',409);
}
const intro=()=>({schema:2,competitors:[],channels:[{id:'abyss',slug:'abyss-fieldnotes',name:'Abyss Fieldnotes',niche:'Biển sâu',handle:'@AbyssFieldnotesOcean',color:'sea',version:1}],tasks:[],archivedTasks:[]});
export function createChannelBoard(filename=path.join(data,'channel-board.json')){
 function read(){
  try{
   const b=JSON.parse(fs.readFileSync(filename,'utf8'));
   if(![1,2].includes(b.schema))throw Error('Phiên bản bảng kênh không được hỗ trợ.');
   return {
    ...b,
    schema:2,
    competitors:b.competitors??[],
    channels:(b.channels||[]).map(c=>({color:'sea',version:1,...c})),
    tasks:b.tasks||[],
    archivedTasks:b.archivedTasks||[],
   };
  }catch(e){if(e.code==='ENOENT')return intro();throw e;}
 }
 function write(board){atomicWriteJSON(filename,board,{trailingNewline:false});}
 function mutate(action,input={}){
  const board=read(),channel=board.channels.find(c=>c.id===input.channelId);
  if(typeof action==='string'&&action.startsWith('competitor.')){changeCompetitor(board,action,input);write(board);return board;}
  if(!/^(channel\.(create|edit|archive|restore|delete)|task\.(create|edit))$/.test(action))fail('Thao tác không hợp lệ.');
  const isChannel=action.startsWith('channel'),op=action.split('.')[1],create=op==='create';
  const rows=isChannel?board.channels:board.tasks;
  const idValid=isChannel
   ?(create?(uuidRe.test(input.id||'')||safeChannelIdRe.test(input.id||'')):(input.id==='abyss'||uuidRe.test(input.id||'')||safeChannelIdRe.test(input.id||'')))
   :uuidRe.test(input.id||'');
  if(!idValid)fail('Thiếu mã mục hợp lệ.');
  const old=rows.find(r=>r.id===input.id);
  if(!create&&!old)fail('Mục này không tồn tại.',404);
  const now=new Date().toISOString();
  if(isChannel&&(op==='archive'||op==='restore'||op==='delete')){
   if(input.version!==undefined)version(old,input);
   if(op==='archive'){
    old.archived=true;
    old.archivedAt=now;
    if(typeof input.reason==='string'&&input.reason.trim())old.archivedReason=input.reason.trim().slice(0,240);
    old.updatedAt=now;
    old.version=(old.version??1)+1;
    write(board);return board;
   }
   if(op==='restore'){
    const clash=board.channels.some(c=>c.id!==old.id&&!c.archived&&(normalize(c.name)===normalize(old.name)||(old.handle&&normalize(c.handle)===normalize(old.handle))));
    if(clash)fail('Đã có kênh đang hoạt động trùng tên hoặc handle.',409);
    delete old.archived;
    delete old.archivedAt;
    delete old.archivedReason;
    old.updatedAt=now;
    old.version=(old.version??1)+1;
    write(board);return board;
   }
   // channel.delete: safe removal from board UI only, preserves detached tasks in archivedTasks and NEVER touches production/
   board.channels=board.channels.filter(c=>c.id!==old.id);
   const ownedTasks=board.tasks.filter(t=>t.channelId===old.id);
   if(ownedTasks.length){
    board.archivedTasks=[...(board.archivedTasks||[]),...ownedTasks.map(t=>({...t,archivedChannelName:old.name,archivedAt:now}))];
    board.tasks=board.tasks.filter(t=>t.channelId!==old.id);
   }
   write(board);return board;
  }
  let fields;
  if(isChannel){
   const name=field(input.name,80,true),handle=field(input.handle||'',90);
   if(handle&&!/^@[\p{L}\p{M}\p{N}._-]+$/u.test(handle))fail('Handle phải bắt đầu bằng @ và không có khoảng trắng.');
   if(board.channels.some(c=>c.id!==input.id&&!c.archived&&(normalize(c.name)===normalize(name)||(handle&&normalize(c.handle)===normalize(handle)))))fail('Tên kênh hoặc handle đã tồn tại.',409);
   fields={name,niche:field(input.niche,80,true),handle,color:choice(input.color||old?.color||'sea',colorSet)};
   if(typeof input.slug==='string'&&slugRe.test(input.slug.trim()))fields.slug=input.slug.trim();
   else if(old?.slug)fields.slug=old.slug;
   if(typeof input.youtubeId==='string'){
    const yt=input.youtubeId.trim();
    if(yt&&!ytIdRe.test(yt))fail('Mã YouTube UC không hợp lệ.');
    fields.youtubeId=yt||null;
   }else if(old?.youtubeId!==undefined)fields.youtubeId=old.youtubeId;
   if(typeof input.youtubeTitle==='string')fields.youtubeTitle=input.youtubeTitle.trim().slice(0,120)||null;
   else if(old?.youtubeTitle!==undefined)fields.youtubeTitle=old.youtubeTitle;
   if(typeof input.assignedNode==='string'&&input.assignedNode.trim())fields.assignedNode=input.assignedNode.trim().slice(0,64);
   else if(old?.assignedNode)fields.assignedNode=old.assignedNode;
  }else{
   if(!channel||old&&old.channelId!==channel.id)fail('Không tìm thấy công việc trong kênh này.',404);
   const due=field(input.due||'',10);
   if(due&&(!/^\d{4}-\d{2}-\d{2}$/.test(due)||!Number.isFinite(Date.parse(due))||new Date(due).toISOString().slice(0,10)!==due))fail('Ngày đến hạn không hợp lệ.');
   fields={channelId:channel.id,title:field(input.title,140,true),niche:field(input.niche||'',80),owner:field(input.owner||'',80),due,priority:choice(input.priority,levels),stage:choice(input.stage,stages),notes:field(input.notes||'',1400)};
  }
  if(create&&old){if(Object.entries(fields).every(([k,v])=>old[k]===v))return board;fail('Mã này đã được sử dụng.',409);}
  if(!create)version(old,input);
  if(create)rows.push({id:input.id,...fields,createdAt:now,updatedAt:now,version:1});
  else Object.assign(old,fields,{updatedAt:now,version:(old.version??1)+1});
  write(board);return board;
 }
 function syncChannelMetadata(matcher,patch={}){
  const board=read();
  const row=board.channels.find(matcher);
  if(!row)return null;
  const now=new Date().toISOString();
  let changed=false;
  for(const [k,v] of Object.entries(patch)){
   if(v===undefined)continue;
   if(k==='name'){
    const clean=String(v||'').trim().slice(0,80);
    if(!clean)continue;
    const clash=board.channels.some(c=>c.id!==row.id&&!c.archived&&normalize(c.name)===normalize(clean));
    if(clash)continue;
    if(row.name!==clean){row.name=clean;changed=true;}
   }else if(k==='handle'){
    const clean=String(v||'').trim().slice(0,90);
    if(clean&&!/^@[\p{L}\p{M}\p{N}._-]+$/u.test(clean))continue;
    const clash=clean&&board.channels.some(c=>c.id!==row.id&&!c.archived&&normalize(c.handle)===normalize(clean));
    if(clash)continue;
    if((row.handle||'')!==clean){row.handle=clean;changed=true;}
   }else if(row[k]!==v){
    row[k]=v;changed=true;
   }
  }
  if(changed){
   row.updatedAt=now;
   row.version=(row.version??1)+1;
   write(board);
  }
  return row;
 }
 return {read,write,mutate,syncChannelMetadata};
}
export const channelBoard=createChannelBoard(process.env.ABYSS_BOARD_FILE);

