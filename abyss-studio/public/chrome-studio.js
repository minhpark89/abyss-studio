const el=id=>document.getElementById(id);
const endpoint='/api/studio/channel-chrome/launch-status'+location.search;
function showHelp(connection){
  el('setup').hidden=connection!=='offline';
  el('blocked').hidden=connection!=='blocked';
}
async function check(){
  try{
    const response=await fetch(endpoint,{cache:'no-store',signal:AbortSignal.timeout(5000)});
    if(response.status===409){
      showHelp();
      el('status').textContent='Cấu hình kênh hoặc proxy đã thay đổi. Mở lại YouTube Studio từ mục Chrome & proxy trong Abyss.';
      return;
    }
    if(!response.ok)throw Error();
    const state=await response.json();
    el('identity').textContent=state.channel+' · '+state.profile;
    showHelp(state.connection);
    if(state.connection==='applied' && state.url){
      el('status').textContent='Chrome đã xác nhận proxy. Đang mở YouTube Studio…';
      location.replace(state.url);return;
    }
    el('directory').value=state.directory;
    const messages={blocked:'Chrome chưa xác nhận cấu hình proxy mà Abyss đã gửi cho hồ sơ này.',
      offline:'Đang chờ tiện ích Abyss Proxy kết nối. Nếu đây là lần đầu dùng hồ sơ, hãy cài tiện ích một lần theo hướng dẫn bên dưới.',
      pending:'Tiện ích đã kết nối và đang áp dụng proxy vừa lưu. Giữ tab này mở.'};
    el('status').textContent=messages[state.connection];
  }catch{
    showHelp();
    el('status').textContent='Đang chờ dịch vụ Abyss Studio trên PC. Tab này sẽ tự thử lại.';
  }
  setTimeout(check,1800);
}
el('copy').onclick=async()=>{
  try{await navigator.clipboard.writeText(el('directory').value);el('copied').textContent='Đã chép.';}
  catch{el('directory').select();el('copied').textContent='Bấm Ctrl+C để chép.';}
};
check();
