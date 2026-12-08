import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {data} from './config.js';

const localDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit'
});
const dayChecks = ['review', 'audience', 'decision'];
const videoChecks = ['question', 'packaging', 'opening', 'story', 'release', 'learning'];
const earnFields = ['subscribers', 'hours', 'shorts'];
const manualId = /^p-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const videoId = /^[\w-]{11}$/;
const noLinks = {long: '', short: ''};
const fail = (message, status = 400) => { throw Object.assign(new Error(message), {status}); };

function dayKey(value, today) {
  const key = value || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || !Number.isFinite(Date.parse(key)) ||
      new Date(key).toISOString().slice(0, 10) !== key) {
    fail('Chọn một ngày hợp lệ.');
  }
  return key;
}

function videoKey(value) {
  if (typeof value !== 'string') fail('Nhập ID hoặc đường dẫn YouTube.');
  const text = value.trim();
  if (text === '' || videoId.test(text)) return text;
  let url;
  try { url = new URL(text); } catch { fail('Đường dẫn video YouTube chưa đúng.'); }
  const host = url.hostname.toLowerCase().replace(/^(?:www\.|m\.)/, '');
  let id = '';
  if (url.protocol === 'https:' && host === 'youtu.be') id = url.pathname.slice(1);
  if (url.protocol === 'https:' && host === 'youtube.com') {
    id = url.pathname === '/watch' ? url.searchParams.get('v') : /^\/shorts\/([\w-]{11})\/?$/.exec(url.pathname)?.[1];
  }
  if (!id || !videoId.test(id)) fail('Nhập ID, link watch, Shorts hoặc youtu.be của video.');
  return id;
}

function textField(value, limit) {
  if (typeof value !== 'string' || value.trim().length > limit) fail('Nội dung vượt giới hạn cho phép.');
  return value.trim();
}

function expectUnchanged(original, current) {
  if (original !== current) fail('Dữ liệu đã được sửa ở cửa sổ khác. Đọc lại bản đã lưu trước khi ghi đè.', 409);
}

export function episodeProjects(checkpoint, episodes = []) {
  const projects = new Map();
  function add(id, title, context = '') {
    if (!/^(?:[A-Z]+\d+|S\d{2}E\d{2})$/.test(id || '') || !title) return;
    if (!projects.has(id)) projects.set(id, {id, title, context, links: {...noLinks}});
  }
  const released = episodes.some(ep => ep.id === checkpoint?.episode && ep.publication?.status === 'published');
  if (checkpoint && !released) add(checkpoint.episode, checkpoint.title, checkpoint.status);
  for (const item of checkpoint?.queue || []) {
    add(item.episode, item.title, item.status);
    if (/^day-count\/season-\d{2}\/episode-\d{2}\/proposal\.html$/.test(item.brief || '') && projects.has(item.episode)) {
      projects.get(item.episode).brief = '/production/channels/' + checkpoint.slug + '/' + item.brief;
    }
  }
  if (checkpoint) add(checkpoint.episode, checkpoint.title, checkpoint.status);
  for (const ep of episodes) {
    add(ep.id, ep.title);
    const project = projects.get(ep.id);
    if (!project) continue;
    if (ep.label) project.label = ep.label;
    if (ep.active_build?.upload_package) project.posting = '/fieldnotes?episode=' + ep.id;
    const long = ep.publication?.video_id;
    if (videoId.test(long || '')) project.links.long = long;
    const short = ep.short_review;
    if (long && short?.related_video_id === long && videoId.test(short.publication?.video_id || '')) {
      project.links.short = short.publication.video_id;
    }
  }
  return [...projects.values()];
}

export function videoResults(report) {
  if (!report) return null;
  const reach = {};
  for (const day of Object.keys(report.reach || {}).sort()) {
    for (const row of report.reach[day].rows || []) {
      reach[row.video] = {day, impressions: row.impressions, ctr: row.ctr == null ? null : row.ctr * 100};
    }
  }
  const activity = report.analytics;
  return {start: activity?.start, end: activity?.end, reach,
    videos: Object.fromEntries((activity?.videos || []).map(row => [row.video, {
      views: row.views, minutes: row.estimatedMinutesWatched, avd: row.averageViewDuration
    }]))};
}

export function createWorkplanStore(directory, clock = () => new Date()) {
  function file(channel) {
    if (!/^[\w-]{1,100}$/.test(channel)) fail('Mã kênh không hợp lệ.');
    return path.join(directory, channel + '.json');
  }
  function read(channel) {
    try {
      const doc = JSON.parse(fs.readFileSync(file(channel), 'utf8'));
      if (doc.channel !== channel || doc.schema !== 1) fail('Hồ sơ kế hoạch của kênh không hợp lệ.');
      return doc;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return {schema: 1, channel, days: {}, projects: {}, earn: null};
    }
  }
  function write(doc) {
    fs.mkdirSync(directory, {recursive: true});
    const target = file(doc.channel), tmp = target + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), {flag: 'wx'});
      fs.renameSync(tmp, target);
    } finally { fs.rmSync(tmp, {force: true}); }
  }
  function projects(doc, seeds) {
    const all = new Map(seeds.map(seed => [seed.id, seed]));
    for (const [id, saved] of Object.entries(doc.projects)) {
      if (!all.has(id)) all.set(id, {id, title: saved.title, context: '', links: noLinks});
    }
    return [...all.values()].map(seed => {
      const saved = doc.projects[seed.id] || {};
      const links = saved.links || seed.links || noLinks;
      const verified = saved.confirmation;
      const verifiedAt = verified?.long === links.long && verified?.short === links.short ? verified.at : null;
      return {...seed, links, verifiedAt, checks: saved.checks || {}, note: saved.note || ''};
    });
  }
  function view(channel, seeds, day) {
    const doc = read(channel), today = localDate.format(clock()), selected = dayKey(day, today);
    const earnHistory = Object.values(doc.earnHistory || (doc.earn ? {latest: doc.earn} : {}))
      .sort((a, b) => b.at.localeCompare(a.at)).slice(0, 10);
    return {today, day: selected, entry: doc.days[selected] || {checks: {}, note: ''},
      projects: projects(doc, seeds), earn: doc.earn, earnHistory, strategy: doc.strategy || ''};
  }
  function setCheck(row, input, allowed) {
    if (!allowed.includes(input.key) || typeof input.done !== 'boolean') fail('Việc cần đánh dấu không hợp lệ.');
    row.checks ||= {};
    if (input.done) row.checks[input.key] = true;
    else delete row.checks[input.key];
  }
  function setNote(row, input) {
    const value = textField(input.value, 1200);
    if ((row.note || '') !== value) expectUnchanged(input.before, row.note || '');
    row.note = value;
  }
  function save(channel, seeds, input) {
    const now = clock(), doc = read(channel);
    const day = dayKey(input.day, localDate.format(now));
    const all = projects(doc, seeds);
    if (input.action === 'day-check' || input.action === 'day-note') {
      const row = doc.days[day] ||= {checks: {}, note: ''};
      if (input.action === 'day-check') setCheck(row, input, dayChecks);
      else setNote(row, input);
    } else if (input.action === 'strategy') {
      const value = textField(input.value, 1200);
      if ((doc.strategy || '') !== value) expectUnchanged(input.before, doc.strategy || '');
      doc.strategy = value;
    } else if (input.action === 'new-video') {
      const title = textField(input.title, 180);
      if (!manualId.test(input.project) || !title) fail('Nhập tên video dài.');
      const existing = all.find(p => p.id === input.project);
      if (existing && existing.title !== title) fail('Mã kế hoạch đã được sử dụng.', 409);
      doc.projects[input.project] ||= {title};
    } else if (input.action === 'earn') {
      const values = Object.fromEntries(earnFields.map(key => {
        const n = input.values?.[key];
        if (n !== null && (!Number.isSafeInteger(n) || n < 0)) fail('Số liệu Kiếm tiền phải là số nguyên từ 0 trở lên.');
        return [key, n];
      }));
      expectUnchanged(input.before, doc.earn?.at || null);
      doc.earnHistory ||= {};
      if (doc.earn) doc.earnHistory[localDate.format(new Date(doc.earn.at))] = doc.earn;
      doc.earn = {...values, at: now.toISOString()};
      doc.earnHistory[localDate.format(now)] = doc.earn;
    } else {
      const project = all.find(p => p.id === input.project);
      if (!project) fail('Không tìm thấy video trong kế hoạch của kênh.', 404);
      const row = doc.projects[project.id] ||= {title: project.title};
      if (input.action === 'video-note') setNote(row, input);
      else if (input.action === 'video-check') setCheck(row, input, videoChecks);
      else if (input.action === 'video-links') {
        const links = {long: videoKey(input.long), short: videoKey(input.short)};
        if (links.long && links.long === links.short) fail('Chọn hai video khác nhau.');
        if (links.long !== project.links.long || links.short !== project.links.short) {
          expectUnchanged(input.before?.long, project.links.long);
          expectUnchanged(input.before?.short, project.links.short);
          row.links = links;
          delete row.confirmation;
        }
      } else if (input.action === 'verify-link') {
        if (!project.links.long || !project.links.short) fail('Lưu video dài và Short trước khi xác nhận.');
        expectUnchanged(input.long, project.links.long);
        expectUnchanged(input.short, project.links.short);
        if (typeof input.done !== 'boolean') fail('Trạng thái xác nhận không hợp lệ.');
        if (input.done && !project.verifiedAt) row.confirmation = {...project.links, at: now.toISOString()};
        if (!input.done) delete row.confirmation;
      } else fail('Thao tác kế hoạch không hợp lệ.');
    }
    write(doc);
    return {ok: true};
  }
  return {view, save};
}

export const workplans = createWorkplanStore(process.env.ABYSS_WORKPLAN_DIR || path.join(data, 'channel-workplans'));
