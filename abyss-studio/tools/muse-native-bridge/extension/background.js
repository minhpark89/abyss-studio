/* Local authenticated queue; explicit owner-authorized API session import only. */
importScripts('local-config.js');
let socket = null;
let keepalive = null;
let connected = false;
let lastError = '';
let commandChain = Promise.resolve();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function jobInfo(id) {
  if (id === 'probe') return {profile: ABYSS_LOCAL.profile_key || 'pc-chrome-profile-30', marker: ''};
  if (/^M(?:0[1-9]|10)$/.test(id || '')) return {episode:'D002',scene:id,version:'native-pc-v1',profile:'pc-chrome-profile-30',marker:`Abyss D002 ${id} native-pc-v1`};
  const match = /^(D\d{3}):(M(?:0[1-9]|[1-9]\d)):(native-pc-v[1-9]\d*):(pc-chrome-(?:default|profile-\d+))$/.exec(id || '');
  if (!match) return null;
  const [,episode,scene,version,profile] = match;
  return {episode,scene,version,profile,marker:`Abyss ${episode} ${scene} ${version} ${profile}`};
}
const jobId = id => !!jobInfo(id);
const museTab = url => { try { return new URL(url).origin === 'https://muse.ai'; } catch { return false; } };
function mediaAllowed(raw) {
  if (raw.startsWith('blob:https://muse.ai/')) return true;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password &&
      ['muse.ai', 'metaaivm.com', 'fbcdn.net', 'fbsbx.com'].some(host => url.hostname === host || url.hostname.endsWith('.' + host));
  } catch { return false; }
}

async function getOwnedTab(id, create = false) {
  if (!jobId(id)) throw new Error('Unknown D002 job');
  const state = await chrome.storage.local.get(['ownedTabs']);
  const ownedTabs = state.ownedTabs || {};
  if (ownedTabs[id]) {
    try {
      const tab = await chrome.tabs.get(ownedTabs[id]);
      if (museTab(tab.url || tab.pendingUrl)) return tab;
      throw new Error('Owned tab navigated away; owner attention required');
    } catch (error) {
      if (!create || !String(error.message).includes('No tab')) throw error;
    }
  }
  if (!create) throw new Error('Owned Muse tab missing; no automatic job resend');
  const tab = await chrome.tabs.create({url: 'https://muse.ai/thread/new', active: true});
  ownedTabs[id] = tab.id;
  await chrome.storage.local.set({ownedTabs});
  return tab;
}

async function relay(id, command, waitReady = false) {
  const tab = await getOwnedTab(id);
  for (let n = 0; n < (waitReady ? 45 : 1); n++) {
    try {
      const result = await chrome.tabs.sendMessage(tab.id, {namespace: 'abyss-native-muse', ...command});
      if (!result?.ok) throw new Error(result?.error || 'Empty DOM response');
      if (waitReady && command.action === 'inspect' && !result.result.composer_ready && !result.result.login_required && !result.result.challenge && n < 44) { await pause(500); continue; }
      return result.result;
    } catch (error) {
      // Retry connection readiness only. A mutation is NEVER replayed.
      if (!waitReady || command.action !== 'inspect' || n === 44) throw error;
      await pause(500);
    }
  }
}

async function command(message) {
  const {action, job} = message;
  if (!jobId(job)) throw new Error('Invalid job ID');
  const info = jobInfo(job);
  const profile = ABYSS_LOCAL.profile_key || 'pc-chrome-profile-30';
  if (info.profile !== profile || (message.profile_key && message.profile_key !== profile)) throw new Error('Job belongs to a different Chrome profile');
  if (action === 'export-api-session') {
    if (job !== 'probe' || profile !== 'pc-chrome-profile-30' || message.authorization !== 'owner-approved-20261116') throw new Error('Session import is not authorized for this profile');
    if (!chrome.cookies || !(await chrome.permissions.contains({permissions:['cookies']}))) throw new Error('Reload the owner-authorized extension to enable local session import');
    const entries = await chrome.cookies.getAll({url:'https://muse.ai/'});
    const cookies = {}, expires = {};
    for (const item of entries) {
      if (!['muse.ai','.muse.ai'].includes(item.domain)) continue;
      cookies[item.name] = item.value;
      if (item.expirationDate) expires[item.name] = Math.floor(item.expirationDate);
    }
    if (!cookies.hatch_sess || !cookies.hatch_vml) throw new Error('Selected Muse session is missing required authentication cookies');
    // Returned only to the authenticated loopback worker, never storage/log/UI.
    return {profile_key:profile,cookies,expires};
  }
  if (action === 'discard-completed') {
    if (job !== 'probe') throw new Error('Maintenance uses the probe only');
    const {ownedTabs={},downloads={}}=await chrome.storage.local.get(['ownedTabs','downloads']);
    const discarded=[];
    for(const item of message.completed||[]){
      const ident=jobInfo(item.key);
      if(!ident||ident.profile!==profile||!ownedTabs[item.key]||!downloads[item.key])continue;
      try{
        const tab=await chrome.tabs.get(ownedTabs[item.key]);
        if(tab.active||tab.audible||tab.discarded||tab.url?.split('?')[0]!==item.thread_url)continue;
        const [download]=await chrome.downloads.search({id:downloads[item.key]});
        if(download?.state!=='complete')continue;
        await chrome.tabs.discard(tab.id);discarded.push(item.key);
      }catch{/* A user may have already closed the recorded tab. */}
    }
    return {discarded,closed_tabs:0,attempt_records_untouched:true};
  }
  if (action === 'open') {
    const tab = await getOwnedTab(job, true);
    await chrome.windows.update(tab.windowId, {state:'maximized', focused:true});
    await chrome.tabs.update(tab.id, {active: true});
    const {attempts = {}} = await chrome.storage.local.get('attempts');
    let snapshot = await relay(job, {action: 'inspect', marker: message.marker}, true);
    if (!attempts[job]) snapshot = await relay(job, {action: 'fresh-draft'});
    return {tab_id: tab.id, snapshot};
  }
  if (action === 'close-probe') {
    if (job !== 'probe') throw new Error('Only the disposable probe may be closed');
    const tab = await getOwnedTab(job);
    // A bridge tab may be the last tab in this native profile. Closing it unloads
    // the profile and kills the connection. Keep it open without stealing focus.
    return {kept_open: true, tab_id: tab.id};
  }
  if (action === 'refresh-probe') {
    if (job !== 'probe') throw new Error('Only the probe may be refreshed');
    const tab = await getOwnedTab(job, true);
    await chrome.windows.update(tab.windowId, {state:'maximized', focused:true});
    await chrome.tabs.update(tab.id, {active:true});
    await chrome.tabs.reload(tab.id);
    await pause(500);
    return {tab_id: tab.id, snapshot: await relay(job, {action: 'inspect'}, true)};
  }
  if (action === 'refresh-owned') {
    if (job === 'probe') throw new Error('Use the probe operation');
    const tab = await getOwnedTab(job);
    if (message.thread_url !== tab.url?.split('?')[0]) throw new Error('Recorded thread and owned tab differ');
    await chrome.windows.update(tab.windowId, {state:'maximized',focused:true});
    await chrome.tabs.update(tab.id, {active:true});
    await chrome.tabs.reload(tab.id);
    await pause(800);
    return relay(job, {action:'inspect',marker:message.marker}, true);
  }
  if (action === 'reload-extension') {
    if (job !== 'probe') throw new Error('Maintenance uses the probe only');
    setTimeout(() => chrome.runtime.reload(), 300);
    return {reloading: true};
  }
  if (['inspect', 'usage'].includes(action)) return relay(job, {action, marker: message.marker});
  if (['prepare', 'submit'].includes(action)) {
    if (job === 'probe' || message.marker !== info.marker) throw new Error('Marker does not match job');
    const {attempts = {}} = await chrome.storage.local.get('attempts');
    if (attempts[job]) throw new Error('This job already has an attempt; inspect its existing thread, do not resend');
    if (action === 'submit') {
      attempts[job] = {at: new Date().toISOString(), marker: message.marker, prompt_sha256: message.prompt_sha256};
      await chrome.storage.local.set({attempts});
    }
    return relay(job, {action, marker: message.marker, prompt: message.prompt, prompt_sha256: message.prompt_sha256, reference: message.reference});
  }
  if (action === 'download') {
    if (job === 'probe' || !mediaAllowed(message.url || '')) throw new Error('Media URL outside the permitted Muse delivery hosts');
    const {downloads = {}} = await chrome.storage.local.get('downloads');
    if (downloads[job]) return {download_id: downloads[job]};
    const id = await chrome.downloads.download({url: message.url, filename: `Abyss-${info.episode}-native/${info.scene}-${info.version}-${info.profile}.mp4`, saveAs: false, conflictAction: 'uniquify'});
    downloads[job] = id;
    await chrome.storage.local.set({downloads});
    return {download_id: id};
  }
  if (action === 'download-status') {
    const {downloads = {}} = await chrome.storage.local.get('downloads');
    if (!downloads[job]) throw new Error('No owned download for this scene');
    const [item] = await chrome.downloads.search({id: downloads[job]});
    if (!item) throw new Error('Owned download is missing');
    return {id: item.id, state: item.state, error: item.error || null, filename: item.filename, bytes: item.fileSize, exists: item.exists, mime: item.mime, danger: item.danger};
  }
  throw new Error('Unsupported bridge operation');
}

function disconnect() {
  connected = false;
  clearInterval(keepalive);
  keepalive = null;
  const old = socket;
  socket = null;
  old?.close();
}

async function connect() {
  const {enabled, profileConfirmed} = await chrome.storage.local.get(['enabled', 'profileConfirmed']);
  if (!enabled || !profileConfirmed || socket) return;
  await chrome.alarms.create('abyss-reconnect', {periodInMinutes:0.5});
  const ws = new WebSocket(ABYSS_LOCAL.ws);
  socket = ws;
  ws.onopen = () => ws.send(JSON.stringify({type: 'hello', token: ABYSS_LOCAL.token, profile_key: ABYSS_LOCAL.profile_key || 'pc-chrome-profile-30', profile_confirmed_by_owner: ABYSS_LOCAL.profile_directory || 'Profile 30', version: chrome.runtime.getManifest().version}));
  ws.onmessage = event => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.type === 'hello-ok') {
      connected = true;
      lastError = '';
      keepalive = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type: 'ping'})); }, 20000);
      return;
    }
    if (message.type !== 'command' || !connected || typeof message.id !== 'string') return;
    commandChain = commandChain.then(async () => {
      if (!(await chrome.storage.local.get('enabled')).enabled) throw new Error('Bridge disabled by owner');
      const result = await command(message);
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type: 'result', id: message.id, ok: true, result}));
    }).catch(error => {
      lastError = String(error.message || error).slice(0, 500);
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type: 'result', id: message.id, ok: false, error: lastError}));
    });
  };
  ws.onerror = () => { lastError = 'Local worker is not connected at 127.0.0.1:4332'; };
  ws.onclose = () => { if (socket === ws) disconnect(); };
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  // Popup controls only. Web pages and content scripts cannot enable the bridge.
  if (sender.url !== chrome.runtime.getURL('popup.html')) return;
  const respond = async () => {
    if (message.type === 'bridge-enable') {
      await chrome.storage.local.set({enabled: true, profileConfirmed: true, enabledAt: new Date().toISOString()});
      await chrome.alarms.create('abyss-reconnect', {periodInMinutes: 0.5});
      await connect();
    } else if (message.type === 'bridge-disable') {
      await chrome.storage.local.set({enabled: false});
      await chrome.alarms.clear('abyss-reconnect');
      disconnect();
    } else if (message.type !== 'bridge-status') throw new Error('Unknown popup action');
    return {connected, lastError, enabled: !!(await chrome.storage.local.get('enabled')).enabled};
  };
  respond().then(reply, error => reply({connected: false, lastError: String(error.message)}));
  return true;
});
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === 'abyss-reconnect') connect(); });
chrome.runtime.onStartup.addListener(connect);
connect();
