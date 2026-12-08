const el = id => document.getElementById(id);
const size = bytes => (bytes / 1048576).toLocaleString('vi-VN', {maximumFractionDigits:1}) + ' MiB';

export async function reviewMedia(context, reload) {
  const dialog = el('media-review'), message = el('media-state'), confirm = el('media-retire');
  if (dialog.open) return;
  const request = {channel:context.channel, episode:context.episode, video:context.id};
  const view = Symbol();
  dialog.currentView = view;
  el('media-close').onclick = () => dialog.close();
  el('media-scope').textContent = context.channel + ' · ' + context.episode + ' · ' + context.title;
  confirm.hidden = true;
  el('media-files').textContent = '';
  message.textContent = 'Đang đối chiếu video công khai và mã SHA-256 của bản giao…';
  dialog.showModal();
  async function call(body) {
    const reply = await fetch('/api/studio/control-room/published-media', {method:'POST',
      headers:{'Content-Type':'application/json', 'X-Abyss-Client':'1'}, body:JSON.stringify(body)});
    const data = await reply.json();
    if (!reply.ok) throw Error(data.error || 'Chưa đọc được hồ sơ.');
    return data;
  }
  try {
    const plan = await call(request);
    if (!dialog.open || dialog.currentView !== view) return;
    el('media-files').textContent = plan.files.map(f => f.path + ' · ' + size(f.bytes)).join('\n');
    if (plan.status === 'archived') {message.textContent = 'Đã lưu biên nhận dọn MP4.'; return;}
    message.textContent = 'Ước tính thu hồi ' + size(plan.estimatedBytes) +
      '. Kịch bản, timeline, phụ đề, bìa, QA và liên kết YouTube Studio được giữ trong hồ sơ.';
    confirm.hidden = false;
    confirm.onclick = async () => {
      confirm.hidden = true;
      message.textContent = 'Đang kiểm lại và lưu biên nhận…';
      try {
        await call({...request, confirm:plan.token});
        if (dialog.currentView === view) message.textContent = 'Đã dọn MP4 và lưu biên nhận cho ' + context.episode + '.';
        await reload();
      } catch (error) { if (dialog.currentView === view) message.textContent = error.message; }
    };
  } catch (error) { if (dialog.currentView === view) message.textContent = error.message; }
}
