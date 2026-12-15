import {reviewRoomHref} from './render-file.js';

const byId = id => document.getElementById(id);
const number = new Intl.NumberFormat('vi-VN');
const zone = 'Asia/Ho_Chi_Minh';
const dayInVietnam = new Intl.DateTimeFormat('en-CA', {timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit'});
const stamp = new Intl.DateTimeFormat('vi-VN', {timeZone: zone, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'});
const time = new Intl.DateTimeFormat('vi-VN', {timeZone: zone, hour: '2-digit', minute: '2-digit'});
const videoSteps = [
  ['question', 'Chọn câu hỏi của khán giả', 'Ghi người xem, điều họ muốn biết và phần quan sát, câu chuyện hoặc phân tích riêng của kênh.'],
  ['packaging', 'Chốt tựa và bìa trước khi dựng', 'Thử hai cách hứa cùng một giá trị. Xem bìa ở cỡ điện thoại và chọn một phương án để đo.'],
  ['opening', 'Duyệt đoạn mở đầu 30 giây', 'Cho thấy hình hoặc xung đột đã hứa trong 10 giây đầu. Trả một phần câu hỏi trước giây 30.'],
  ['story', 'Kiểm phần thân phim', 'Mỗi đoạn cần có bằng chứng hoặc diễn biến mới. Rút phần lặp, kiểm nguồn tư liệu và quyền sử dụng.'],
  ['release', 'Nối sang lượt xem tiếp theo', 'Chọn video ở màn hình kết. Nếu dùng Short, đặt câu hỏi dẫn sang tập này và kiểm nút Related video trên điện thoại.'],
  ['learning', 'Ghi kết quả ở 24 giờ, 48 giờ và 7 ngày', 'So số hiển thị, CTR, giữ chân giây 30, thời lượng xem và phút xem theo nguồn với tập cùng tuổi. Ghi một thay đổi cho tập sau.']
];
const earnMetrics = [
  ['subscribers', 'Người đăng ký', 1000], ['hours', 'Giờ công khai hợp lệ · 12 tháng', 4000],
  ['shorts', 'Lượt Shorts hợp lệ · 90 ngày', 10000000]
];

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (className) el.className = className;
  return el;
}
function link(title, href, channel) {
  const a = node('a', title, 'text-link');
  Object.assign(a, {href:reviewRoomHref(href,channel), target: '_blank', rel: 'noopener noreferrer'});
  return a;
}
function actionButton(title, onClick) {
  const button = node('button', title);
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}
function syncInputs(inputs, values, force) {
  if (!force && inputs.some(el => el.value !== el.defaultValue)) return false;
  inputs.forEach((el, i) => { el.value = values[i] ?? ''; el.defaultValue = el.value; });
  return true;
}
function checks(container, steps, checked, action) {
  const key = JSON.stringify([steps, checked]);
  if (container.dataset.signature === key) return;
  container.dataset.signature = key;
  container.replaceChildren(...steps.map(([id, title, detail]) => {
    const row = node('label', null, 'wp-check'), box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = Boolean(checked[id]);
    box.dataset.key = id;
    box.dataset.action = action;
    const copy = node('span');
    copy.append(node('strong', title), node('small', detail));
    row.append(box, copy);
    return row;
  }));
}
function dueToday(milestones, selectedDay, now) {
  const result = [];
  for (const video of milestones) {
    if (!Number.isFinite(Date.parse(video.publishedAt))) continue;
    for (const hours of [24, 48, 168]) {
      const due = new Date(Date.parse(video.publishedAt) + hours * 3600000);
      if (dayInVietnam.format(due) !== selectedDay) continue;
      const point = video.points?.[hours];
      let observed = due.getTime() > now ? 'Sắp đến hạn' : 'Chờ số liệu';
      if (point?.state === 'captured') observed = number.format(point.views) + ' lượt xem lúc ' + time.format(new Date(point.checked));
      if (point?.state === 'missed') observed = 'Đã lỡ cửa sổ đo';
      result.push({id: video.id, title: video.episode || video.title, due, period: hours === 168 ? '7 ngày' : hours + ' giờ', observed});
    }
  }
  return result.sort((a, b) => a.due - b.due);
}

function performance(doc, project) {
  const id = project.links.long;
  byId('wp-results').hidden = !id;
  const result = byId('wp-video-results');
  result.replaceChildren();
  if (!id) return;
  const stats = doc.workplan.results, reach = stats?.reach[id], activity = stats?.videos[id];
  const video = doc.rows.find(v => v.id === id);
  if (video?.views != null) {
    const seen = video.at ? ' · ' + stamp.format(new Date(video.at)) : '';
    result.append(node('p', number.format(video.views) + ' lượt xem tích lũy' + seen));
  }
  if (reach) {
    const rate = reach.ctr == null ? '—' : number.format(reach.ctr) + '%';
    result.append(node('p', 'Reach ngày ' + reach.day + ' (giờ Thái Bình Dương) · ' + number.format(reach.impressions) + ' hiển thị · CTR ' + rate));
  }
  if (activity) {
    const value = n => n == null ? '—' : number.format(n);
    result.append(node('p', 'Analytics ' + stats.start + ' → ' + stats.end + ' (giờ Thái Bình Dương) · ' + value(activity.views) + ' lượt · ' + value(activity.minutes) + ' phút xem · ' + value(activity.avd) + ' giây/lượt'));
  }
  if (!reach && !activity) result.append(node('p', 'Chờ báo cáo Reach và Analytics cho video này.', 'sub'));
  result.append(link('Xem nguồn và giữ chân trong Studio ↗', 'https://studio.youtube.com/video/' + id + '/analytics/tab-overview/period-default'));
}

export function mountDailyPlan({reload, changeDay}) {
  const root = byId('workplan'), message = byId('wp-message');
  const earnForm = byId('wp-earn-form');
  let model = null, selected = '', generation = 0, busy = false;
  let renderedChannel = '', renderedDay = '', renderedProject = '', forceForm = '';
  const current = () => model?.workplan.projects.find(p => p.id === selected);
  const projectName = p => p.label || (/^p-/.test(p.id) ? p.title : p.id + ' · ' + p.title);
  const key = () => 'abyss:workplan:video:' + model.channel.id;

  function clear() {
    generation++;
    busy = false;
    root.inert = false;
    root.hidden = true;
    model = null;
    renderedChannel = renderedDay = renderedProject = selected = forceForm = '';
    message.replaceChildren();
  }
  function choose(id) {
    selected = id;
    sessionStorage.setItem(key(), id);
    show(model);
  }
  function show(doc) {
    if (!doc?.workplan) { clear(); return; }
    model = doc;
    const p = doc.workplan, channel = doc.channel;
    const changed = renderedChannel !== channel.id, dayChanged = changed || renderedDay !== p.day;
    if (changed) {
      selected = sessionStorage.getItem(key()) || localStorage.getItem(key()) || '';
      for (const d of root.querySelectorAll('details')) d.open = false;
      byId('wp-create').reset();
    }
    const choices = [...p.projects].sort((a,b) => Number(Boolean(b.label)) - Number(Boolean(a.label)));
    if (!choices.some(item => item.id === selected)) {
      const currentBrief = doc.checkpoint?.queue?.find(item => item.app_brief)?.episode;
      selected = choices.find(item => item.id === currentBrief || item.brief)?.id || choices[0]?.id || '';
    }
    const project = current(), videoChanged = changed || renderedProject !== selected;
    renderedChannel = channel.id; renderedDay = p.day; renderedProject = selected;
    root.hidden = false;
    byId('wp-niche').textContent = channel.niche || channel.title;
    byId('wp-strategy-copy').textContent = p.strategy || 'Ghi đối tượng xem, chủ đề ưu tiên và nhịp đăng của kênh này.';
    syncInputs([byId('wp-strategy-text')], [p.strategy], changed || forceForm === 'strategy' || forceForm === 'all');
    byId('wp-date').value = p.day;
    const hasUploads = doc.milestones.length > 0;
    const daySteps = [
      ['review', hasUploads ? 'Đọc mốc đến hạn' : 'Chọn đối tượng xem hôm nay', hasUploads ? 'Xem lượt hiển thị, CTR và phút xem theo nguồn của video dài.' : 'Viết một câu hỏi cụ thể mà khán giả của niche muốn được trả lời.'],
      ['audience', hasUploads ? 'Kiểm đường từ Short sang video dài' : 'Chọn đoạn có thể kể thành Short', hasUploads ? 'Xem Engaged views, đoạn người xem rời và nguồn đến phim dài khi Studio có số liệu.' : 'Chọn một cảnh tự trả lời được câu hỏi ngắn và dẫn sang phần còn lại của tập.'],
      ['decision', 'Chốt một việc cho lần dựng tiếp', 'Ghi tập, thay đổi sẽ thử và chỉ số dùng để đánh giá vào ghi chú ngày.']
    ];
    checks(byId('wp-daily-checks'), daySteps, p.entry.checks, 'day-check');
    byId('wp-progress').textContent = p.day.split('-').reverse().join('/') + ' · ' + daySteps.filter(s => p.entry.checks[s[0]]).length + '/' + daySteps.length + ' việc hoàn thành';
    syncInputs([byId('wp-day-text')], [p.entry.note], dayChanged || forceForm === 'day-note' || forceForm === 'all');
    if (dayChanged) message.replaceChildren();

    const bridges = p.projects.filter(item => item.links.long && item.links.short && !item.verifiedAt);
    byId('wp-bridges').replaceChildren(...bridges.map(item => actionButton('Kiểm Related video · ' + projectName(item), () => {
      choose(item.id); byId('wp-link-details').open = true; byId('wp-link-details').scrollIntoView({block: 'center'});
    })));
    const due = dueToday(doc.milestones, p.day, Date.parse(doc.now));
    byId('wp-due').replaceChildren(...due.map(d => {
      const row = node('div', null, 'wp-milestone');
      row.append(node('time', time.format(d.due)), node('span', d.title + ' · ' + d.period), node('small', d.observed));
      return row;
    }));
    if (!due.length) byId('wp-due').append(node('p', 'Chưa có video công khai đến mốc 24 giờ, 48 giờ hoặc 7 ngày trong ngày này.', 'sub'));

    const select = byId('wp-project'), optionsKey = JSON.stringify(choices.map(item => [item.id, projectName(item)]));
    if (select.dataset.signature !== optionsKey) {
      select.replaceChildren(...choices.map(item => new Option(projectName(item), item.id)));
      select.dataset.signature = optionsKey;
    }
    select.value = selected; select.disabled = !project;
    byId('wp-project-body').hidden = !project;
    if (!project && changed) byId('wp-add').open = true;
    if (project) {
      performance(doc, project);
      const posting = byId('wp-posting');
      posting.hidden = !project.posting;
      if (project.posting) posting.href = project.posting;
      else posting.removeAttribute('href');
      byId('wp-context').textContent = project.context;
      const brief = doc.checkpoint?.queue?.find(q => q.episode === project.id)?.app_brief || project.brief;
      if (brief && /^\/production\/(?:episodes|channels)\/[\w/-]+\.html$/.test(brief)) {
        byId('wp-context').append(' ', link('Đọc đề xuất dựng ↗', brief, channel.id));
      }
      for (const [, label, href] of (project.note || '').matchAll(/\[([^\]\n]{1,70})\]\((\/production\/(?:episodes|visual-lab)\/(?:[\w-]+\/)+[\w-]+\.html)\)/g)) {
        if (href.startsWith('/production/episodes/' + project.id + '/') ||
            href.startsWith('/production/visual-lab/' + channel.id + '-research/')) {
          byId('wp-context').append(' ', link(label+' ↗', href, channel.id));
        }
      }
      byId('wp-video-count').textContent = videoSteps.filter(s => project.checks[s[0]]).length + '/' + videoSteps.length + ' bước';
      checks(byId('wp-video-checks'), videoSteps, project.checks, 'video-check');
      syncInputs([byId('wp-video-text')], [project.note], videoChanged || forceForm === 'video-note' || forceForm === 'all');
      syncInputs([byId('wp-long'), byId('wp-short')], [project.links.long, project.links.short], videoChanged || forceForm === 'video-links' || forceForm === 'all');
      if (videoChanged) { byId('wp-link-details').open = false; byId('wp-results').open = false; }
      const links = byId('wp-link-actions');
      links.replaceChildren();
      if (project.links.long) links.append(link('Mở video dài ↗', 'https://www.youtube.com/watch?v=' + project.links.long));
      if (project.links.short) links.append(link('Sửa Related video trong Studio ↗', 'https://studio.youtube.com/video/' + project.links.short + '/edit'), link('Mở Short ↗', 'https://www.youtube.com/shorts/' + project.links.short));
      if (project.links.long && project.links.short) {
        const title = project.verifiedAt ? 'Đã xác nhận trên điện thoại lúc ' + stamp.format(new Date(project.verifiedAt)) : 'Tôi đã bấm liên kết trên điện thoại và mở đúng video dài';
        checks(links.appendChild(node('div')), [['verified', title, 'Ghi giờ xác nhận để so sánh nguồn truy cập sau mốc này.']], {verified: Boolean(project.verifiedAt)}, 'verify-link');
      }
    } else byId('wp-video-count').textContent = '';

    const earn = p.earn;
    byId('wp-earn-date').textContent = earn ? 'Ghi lúc ' + stamp.format(new Date(earn.at)) : 'Chưa nhập từ Studio';
    const counterRows = [];
    earnMetrics.forEach(([metric, label, goal], i) => {
      if (i === 1) counterRows.push(node('p', 'Cùng một trong hai mốc', 'wp-or'));
      if (i === 2) counterRows.push(node('p', 'Hoặc', 'wp-or'));
      const group = node('div', null, 'wp-metric'), n = earn?.[metric];
      group.append(node('span', label), node('b', (n == null ? '—' : number.format(n)) + ' / ' + number.format(goal)));
      if (n != null) {
        const progress = document.createElement('progress');
        progress.max = goal; progress.value = Math.min(n, goal); progress.setAttribute('aria-label', label);
        group.append(progress);
      }
      counterRows.push(group);
    });
    byId('wp-counters').replaceChildren(...counterRows);
    const history = p.earnHistory || [];
    byId('wp-earn-history').hidden = !history.length;
    if (history.length) {
      const table = node('table'), heading = table.createTHead().insertRow();
      for (const text of ['Ngày ghi', 'Đăng ký', 'Giờ', 'Shorts']) heading.append(node('th', text));
      const body = table.createTBody();
      for (const record of history) {
        const row = body.insertRow();
        row.insertCell().textContent = dayInVietnam.format(new Date(record.at)).split('-').reverse().join('/');
        for (const [key] of earnMetrics) row.insertCell().textContent = record[key] == null ? '—' : number.format(record[key]);
      }
      byId('wp-history-table').replaceChildren(table);
    } else byId('wp-history-table').replaceChildren();
    const fields = earnMetrics.map(([metric]) => earnForm.elements.namedItem(metric));
    if (syncInputs(fields, earnMetrics.map(([metric]) => earn?.[metric]), changed || forceForm === 'earn' || forceForm === 'all')) {
      earnForm.dataset.at = earn?.at || '';
    }
    const earnLink = byId('wp-open-earn');
    earnLink.href = channel.yt ? 'https://studio.youtube.com/channel/' + channel.yt + '/monetization' : 'https://studio.youtube.com/';
    earnLink.textContent = channel.yt ? 'Mở Kiếm tiền trong Studio ↗' : 'Mở Studio và chọn kênh ↗';
    forceForm = '';
  }

  async function save(action, values = {}) {
    if (!model || busy) return;
    const token = generation, channel = model.channel.id;
    const body = {action, channel, day: model.workplan.day, project: selected, ...values};
    busy = root.inert = true;
    try {
      const res = await fetch('/api/studio/control-room/workplan', {method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-Abyss-Client': '1'}, body: JSON.stringify(body)});
      if (!res.ok) throw Object.assign(new Error((await res.json()).error), {status: res.status});
      if (token !== generation) return;
      if (action === 'new-video') {
        selected = body.project; sessionStorage.setItem(key(), selected); byId('wp-create').reset(); byId('wp-add').open = false;
      }
      forceForm = action;
      await reload();
      if (token === generation) message.textContent = 'Đã lưu vào kế hoạch của ' + model.channel.title + '.';
    } catch (error) {
      if (token !== generation) return;
      for (const el of root.querySelectorAll('[data-signature]')) delete el.dataset.signature;
      show(model);
      message.textContent = error.message;
      if (error.status === 409) message.append(' ', actionButton('Đọc lại bản đã lưu', () => { forceForm = 'all'; return reload(true); }));
    } finally {
      if (token === generation) { busy = root.inert = false; }
    }
  }
  root.addEventListener('change', e => {
    const box = e.target;
    if (box.dataset.action === 'verify-link') return save('verify-link', {...current().links, done: box.checked});
    if (box.dataset.action) return save(box.dataset.action, {key: box.dataset.key, done: box.checked});
  });
  byId('wp-project').onchange = e => choose(e.target.value);
  byId('wp-jump-video').onclick = () => { byId('wp-videos').scrollIntoView({block: 'start'}); byId('wp-project').focus({preventScroll:true}); };
  byId('wp-today').onclick = () => changeDay('');
  byId('wp-date').onchange = e => {
    if (e.target.reportValidity()) changeDay(e.target.value === model.workplan.today ? '' : e.target.value);
  };
  function formAction(id, fn) { byId(id).onsubmit = e => { e.preventDefault(); fn(); }; }
  for (const [form, field, action] of [['wp-day-note', 'wp-day-text', 'day-note'], ['wp-video-note', 'wp-video-text', 'video-note'], ['wp-strategy', 'wp-strategy-text', 'strategy']]) {
    formAction(form, () => save(action, {value: byId(field).value, before: byId(field).defaultValue}));
  }
  formAction('wp-create', () => save('new-video', {project: 'p-' + crypto.randomUUID(), title: byId('wp-new-title').value}));
  formAction('wp-links', () => save('video-links', {long: byId('wp-long').value, short: byId('wp-short').value,
    before: {long: byId('wp-long').defaultValue, short: byId('wp-short').defaultValue}}));
  formAction('wp-earn-form', () => {
    const values = Object.fromEntries(earnMetrics.map(([metric]) => {
      const field = earnForm.elements.namedItem(metric);
      return [metric, field.value === '' ? null : field.valueAsNumber];
    }));
    save('earn', {values, before: earnForm.dataset.at || null});
  });
  return {show, clear};
}
