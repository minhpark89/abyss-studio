const status=document.querySelector('#status');
const nativeProfile=globalThis.ABYSS_LOCAL?.profile_directory||'Profile 30';
document.querySelector('#profile-name').textContent=`Đây là ${nativeProfile} và Muse đang dùng đúng tài khoản của tôi.`;
async function refresh(){const s=await chrome.runtime.sendMessage({type:'bridge-status'});status.textContent=s.connected?'Đã kết nối bộ dựng cục bộ.':s.lastError||'Chưa kết nối. Bộ dựng cục bộ cần đang chạy.';}
document.querySelector('#connect').onclick=async()=>{if(!document.querySelector('#profile').checked){status.textContent=`Hãy kiểm tra đúng ${nativeProfile} trước khi kết nối.`;return;}await chrome.runtime.sendMessage({type:'bridge-enable'});await refresh();};
document.querySelector('#stop').onclick=async()=>{await chrome.runtime.sendMessage({type:'bridge-disable'});status.textContent='Đã ngắt. Job Muse đã gửi vẫn có thể chạy trên máy chủ; không tự gửi lại.';};
document.querySelector('#update').onclick=()=>chrome.runtime.reload();
refresh().catch(e=>status.textContent=e.message);
setInterval(()=>refresh().catch(e=>status.textContent=e.message),2000);
