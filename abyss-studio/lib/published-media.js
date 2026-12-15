import path from 'node:path';
import fs from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {root, production} from './config.js';
import {readProductionJSON as read} from './production-index.js';

const run = promisify(execFile);
export async function publishedMedia(input) {
  const {channel, episode, video, confirm} = input;
  if (!/^[a-z0-9-]{1,90}$/.test(channel || '') || !/^[A-Z0-9]{2,16}$/.test(episode || '') ||
      !/^[\w-]{11}$/.test(video || '') || (confirm !== undefined && !/^[a-f0-9]{64}$/.test(confirm))) {
    throw Error('Chọn một tập đã đăng.');
  }
  const args = ['-X', 'utf8', path.join(root, 'scripts/published_media.py'), channel, episode, video];
  if (confirm) args.push('--confirm', confirm);
  try {
    const {stdout} = await run('python', args, {windowsHide:true, timeout:180000});
    return JSON.parse(stdout);
  } catch (error) {
    throw Error(error.stderr?.trim() || 'Chưa hoàn tất. Xem lại hồ sơ tập.');
  }
}

export function publicLibrary(channel, observation) {
  const folder = path.join(production, 'channels', channel.id);
  const videos = new Map((observation.videos || []).map(v => [v.id, v]));
  const name = channel.cp?.public_observations;
  if (/^evidence\/[\w-]+\.json$/.test(name || '')) {
    for (const v of read(path.join(folder, name), [])) {
      const old = videos.get(v.id);
      const latest = Date.parse(old?.seen || observation.at || '') || 0;
      if (channel.yt !== v.channel || Date.parse(v.checked) <= latest) continue;
      videos.set(v.id, {...old, id:v.id, title:v.title, views:v.views, seen:v.checked,
        publishedAt:new Date(v.published).toISOString(), status:'public', publicPage:true});
    }
  }
  const archive = path.join(folder, 'archive');
  for (const name of fs.existsSync(archive) ? fs.readdirSync(archive) : []) {
    if (!name.endsWith('.json')) continue;
    const r = read(path.join(archive, name));
    if (!r || r.status !== 'archived' || r.channel !== channel.id || r.publicVideo?.channelId !== channel.yt) continue;
    const old = videos.get(r.videoId);
    videos.set(r.videoId, {...(old || {id:r.videoId, episode:r.episode, title:r.publicVideo.title,
      publishedAt:r.publicVideo.published, status:'archived', seen:r.publicVideo.checked}),
      localArchived:r.archivedAt});
  }
  return {...observation, videos:[...videos.values()]};
}
