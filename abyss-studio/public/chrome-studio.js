const el=id=>document.getElementById(id);
const endpoint='/api/studio/channel-chrome/launch-status'+location.search;
async function check(){
  try{
    const response=await fetch(endpoint,{cache:'no-store',signal:AbortSignal.timeout(5000)});
    if(response.status===409){
      el('setup').hidden=true;
      el('status').textContent='Cấu hình kênh hoặc proxy đã thay đổi. Mở lại YouTube Studio từ mục Chrome & proxy trong Abyss.';
      return;
    }
    if(!response.ok)throw Error();
    const state=await response.json();
    el('identity').textContent=state.channel+' · '+state.profile;
    if(state.connection==='applied' && state.url){
      el('setup').hidden=true;el('status').textContent='Chrome đã xác nhận proxy. Đang mở YouTube Studio…';
      location.replace(state.url);return;
    }
    el('setup').hidden=state.connection!=='offline';
    el('directory').value=state.directory;
    const messages={blocked:'Chrome báo một chính sách hoặc tiện ích khác đang kiểm soát proxy. Kiểm tra quyền điều khiển proxy của Abyss Proxy trong hồ sơ này.',
      offline:'Đang chờ tiện ích Abyss Proxy kết nối. Nếu đây là lần đầu dùng hồ sơ, hãy cài tiện ích một lần theo hướng dẫn bên dưới.',
      pending:'Tiện ích đã kết nối và đang áp dụng proxy vừa lưu. Giữ tab này mở.'};
    el('status').textContent=messages[state.connection];
  }catch{
    el('status').textContent='Đang chờ dịch vụ Abyss Studio trên PC. Tab này sẽ tự thử lại.';
  }
  setTimeout(check,1800);
}
el('copy').onclick=async()=>{
  try{await navigator.clipboard.writeText(el('directory').value);el('copied').textContent='Đã chép.';}
  catch{el('directory').select();el('copied').textContent='Bấm Ctrl+C để chép.';}
};
check();
