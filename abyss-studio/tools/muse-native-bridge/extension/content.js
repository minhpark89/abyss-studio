/* A narrow Muse DOM adapter. It only answers the local extension, never page messages. */
(() => {
  if (globalThis.__abyssMuseAdapter) return;
  globalThis.__abyssMuseAdapter = true;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const plain = text => String(text || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
  const press = node => {
    const bounds = node.getBoundingClientRect();
    const properties = {bubbles:true,cancelable:true,button:0,buttons:1,clientX:bounds.x+bounds.width/2,clientY:bounds.y+bounds.height/2,pointerId:1,pointerType:'mouse',isPrimary:true};
    node.dispatchEvent(new PointerEvent('pointerdown',properties));
    node.dispatchEvent(new MouseEvent('mousedown',properties));
    node.dispatchEvent(new PointerEvent('pointerup',{...properties,buttons:0}));
    node.dispatchEvent(new MouseEvent('mouseup',{...properties,buttons:0}));
    node.click();
  };
  const visible = node => !!node && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
  const all = (selector, parent = document) => [...parent.querySelectorAll(selector)];
  const editor = () => all('textarea,[contenteditable="true"][role="textbox"]').find(visible);
  const value = element => element?.tagName === 'TEXTAREA' ? element.value : element?.innerText || '';
  const label = node => [node.innerText, node.getAttribute('aria-label'), node.getAttribute('data-testid')].filter(Boolean).join(' ').trim();
  const bubbles = () => all('div[class*="hatch-agent-bubble-bg"]');
  const sendButton = () => all('button', editor()?.closest('form') || document).find(node => visible(node) && /(\bsend\b|hatch-composer-send|gửi|发送)/i.test(label(node)));
  const threadUrl = () => /^https:\/\/muse\.ai\/thread\/(?!new(?:$|[?#]))[^/?#]+/.test(location.href) ? location.origin + location.pathname : null;
  const mediaAllowed = url => {
    if (url.startsWith('blob:https://muse.ai/')) return true;
    try {
      const u = new URL(url);
      return u.protocol === 'https:' && !u.username && !u.password &&
        ['muse.ai', 'metaaivm.com', 'fbcdn.net', 'fbsbx.com'].some(host => u.hostname === host || u.hostname.endsWith('.' + host));
    } catch { return false; }
  };
  const sha = async text => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(n => n.toString(16).padStart(2, '0')).join('');

  function inspect(marker = '') {
    const input = editor();
    const agentNodes = bubbles();
    const bodyText = document.body?.innerText || '';
    // Muse may use a separate bubble for each paragraph of one reply. Reading
    // only the last paragraph can hide the refusal before its closing sentence.
    const agentText = [...new Set(agentNodes.map(node => node.innerText).filter(Boolean))].join('\n\n').slice(-9000);
    const media = new Map();
    // Only agent replies, never arbitrary page links or the attached reference image.
    for (const node of agentNodes) {
      for (const video of all('video', node)) {
        for (const url of [video.currentSrc, video.src, ...all('source', video).map(s => s.src)]) {
          if (url && mediaAllowed(url)) media.set(url, {url, kind: 'video', duration: Number.isFinite(video.duration) ? video.duration : null});
        }
      }
      for (const link of all('a[href]', node)) {
        if (/\.(mp4|webm|mov)(?:[?#]|$)|\/media\/raw\//i.test(link.href) && mediaAllowed(link.href)) media.set(link.href, {url: link.href, kind: 'attachment'});
      }
    }
    // Attachments are siblings of prose bubbles in the current Muse thread.
    // Exclude circular avatar players; require a real landscape video and this job's marker.
    if (marker && bodyText.includes(marker) && threadUrl()) {
      for (const video of all('video')) {
        const url=video.currentSrc||video.src;
        if (video.closest('.hatch-chat-groupable-bubble') && video.videoWidth>=640 && video.videoHeight>=360 && video.videoWidth/video.videoHeight>1.4 && video.duration>=2 && !video.closest('[class*="rounded-full"]') && mediaAllowed(url)) {
          media.set(url,{url,kind:'thread-video-attachment',duration:video.duration,width:video.videoWidth,height:video.videoHeight});
        }
      }
    }
    return {
      adapter_version: 9,
      page_state: {title: document.title, ready: document.readyState, text_length: bodyText.length, html_lang: document.documentElement.lang,
        editors: all('textarea,[contenteditable="true"][role="textbox"]').map(n=>({tag:n.tagName,visible:visible(n),placeholder:n.getAttribute('placeholder'),disabled:!!n.disabled})),
        settings_controls: all('button').filter(n=>/settings|cai dat|usage|muc su dung|luong su dung/.test(plain(label(n)))).map(n=>({label:label(n).slice(0,100),visible:visible(n)})).slice(0,12),
        new_chat_controls: all('button,a').filter(n=>/new chat|new side|new thread|doan chat phu moi|new conversation/.test(plain(label(n)))).map(n=>({label:label(n).slice(0,120),testid:n.getAttribute('data-testid'),visible:visible(n)})).slice(0,8),
        notices: bodyText.split('\n').filter(s=>/something went wrong|failed to|please wait|loading|dang tai|da xay ra loi|khong the tai|reload|tai lai/.test(plain(s))).map(s=>s.slice(0,160)).slice(0,10)},
      url: location.origin + location.pathname, thread_url: threadUrl(),
      composer_ready: !!input && !input.disabled, input_empty: !value(input).trim(),
      send_enabled: !!sendButton() && !sendButton().disabled,
      agent_count: agentNodes.length, marker_present: !!marker && bodyText.includes(marker),
      busy: all('button[aria-label="Stop" i],button[data-testid="hatch-composer-stop-button"]').some(visible),
      approval: all('[data-testid="hatch-inline-approval-card"]').some(visible),
      login_required: all('input[type="email"],input[type="tel"],input[autocomplete="username"]').some(visible) || (!input && /sign in to|log in to|đăng nhập/i.test(bodyText)),
      challenge: all('iframe[src*="captcha"],iframe[src*="challenge"]').some(visible) || /verify you are human|unusual traffic|xác minh bạn là con người/i.test(bodyText),
      agent_text: agentText, media: [...media.values()],
      attachment_debug: {
        script_paths: all('script[src]').map(n=>n.src.split('?')[0]).filter(s=>s.startsWith('https://muse.ai/')),
        media_resource_paths: performance.getEntriesByType('resource').map(n=>{try{const u=new URL(n.name);return {origin:u.origin,path:u.pathname,query_keys:[...u.searchParams.keys()]};}catch{return null;}}).filter(n=>n&&/media|raw|download|file|grant/.test(n.path)).slice(-25),
        links: all('a[href]').map(n=>({text:(n.innerText||n.getAttribute('aria-label')||'').slice(0,120),path:n.href.split('?')[0].split('#')[0]})).filter(n=>/mp4|video|media|download|attachment|artifact|sandbox/i.test(n.text+' '+n.path)).slice(-25),
        videos: all('video').map(n=>({src:(n.currentSrc||n.src||'').split('?')[0],parent:n.parentElement?.className,duration:n.duration,width:n.videoWidth,height:n.videoHeight,controls:n.controls,ancestors:[n.parentElement,n.parentElement?.parentElement,n.parentElement?.parentElement?.parentElement].filter(Boolean).map(p=>({tag:p.tagName,cls:p.className,testid:p.getAttribute('data-testid'),text:(p.innerText||'').slice(0,150)}))})).slice(-10),
      },
    };
  }

  async function usage() {
    const initial = inspect();
    if (initial.login_required || initial.challenge) return {...initial, quota: null};
    const steps = [];
    const quotaPattern = /tokens?|weekly limit|gioi han.*tuan|han muc.*tuan|muc su dung|usage|dat lai|resets|goi mien phi|free plan/;
    const quotaLines = () => {
      const text = (document.querySelector('[role="dialog"]') || document.body).innerText || '';
      const lines = text.split('\n').map(s => s.trim());
      return lines.filter((s,i) => quotaPattern.test(plain(s)) || /\d+\s*%/.test(s) || (/^[\d.,]+\s*[BKMGT]?$/i.test(s) && quotaPattern.test(plain(lines[i-1]+' '+lines[i+1])))).slice(0, 24);
    };
    let lines = quotaLines();
    if (!lines.some(s => /tokens? left|weekly limit/i.test(s))) {
      if (!all('[role="dialog"]').some(visible)) {
        const settings = all('button').find(n => visible(n) && /^(settings|cai dat)(?:\s|$)/.test(plain(label(n))));
        if (settings) { press(settings); steps.push('settings-button'); await wait(700); }
        // Never click the original settings button again: that closes its menu.
        const item = all('[role="menuitem"]').find(n => visible(n) && /^(settings|cai dat)(?:\s|$)/.test(plain(n.innerText || n.getAttribute('aria-label')).trim()));
        if (item) { press(item); steps.push('settings-menuitem'); await wait(700); }
      }
      const dialog = all('[role="dialog"]').find(visible);
      const usageTab = all('button,[role="tab"],a,span,div', dialog || document).filter(visible).find(n => n.children.length === 0 && /^(usage|muc su dung|luong su dung|su dung)$/.test(plain(n.innerText).trim()));
      if (usageTab) { press(usageTab); steps.push('usage-tab'); await wait(1300); }
      lines = quotaLines();
    }
    for (let attempt=0;attempt<24&&!lines.some(s=>/tokens?.*(left|con|bo sung)|(?:con|bo sung).*tokens?|weekly limit|gioi han.*tuan|han muc.*tuan/.test(plain(s)));attempt++) {
      await wait(400);lines=quotaLines();
    }
    // This is a disposable bridge-owned probe tab; no user tab is changed.
    const dialog = all('[role="dialog"]').find(visible);
    const controls = dialog ? all('button,[role="tab"]', dialog).filter(visible).map(n=>label(n).slice(0,100)).slice(0,24) : [];
    return {...inspect(), usage_debug: {steps, dialog_present: !!dialog, dialog_controls: controls, menu_items: all('[role="menuitem"]').filter(visible).map(n=>label(n).slice(0,100)).slice(0,16)}, quota: {observed_at: new Date().toISOString(), lines, verified: lines.some(s => /tokens?.*(left|con|bo sung)|(?:con|bo sung).*tokens?|weekly limit|gioi han.*tuan|han muc.*tuan/.test(plain(s)))}};
  }

  async function freshDraft() {
    // /thread/new can restore a previous conversation after hydration. Use the
    // app's own new-conversation control; never erase or reuse that conversation.
    for (let n = 0; n < 60; n++) {
      const snap = inspect();
      if (snap.login_required || snap.challenge || snap.approval || snap.busy) throw new Error('Muse requires attention before opening a new draft');
      if (!snap.thread_url && snap.agent_count === 0 && snap.composer_ready && snap.input_empty) {
        await wait(1200);
        const stable = inspect();
        if (!stable.thread_url && stable.agent_count === 0 && stable.composer_ready && stable.input_empty && !stable.busy) return {...stable, fresh_draft: true};
      }
      const compose = document.querySelector('button[data-testid="hatch-chat-compose"]');
      if (snap.composer_ready && compose && visible(compose)) {
        if (!snap.input_empty) throw new Error('Existing text in this owned tab; refusing to overwrite a draft');
        press(compose);
        for (let attempt = 0; attempt < 40; attempt++) {
          await wait(300);
          const after = inspect();
          if (!after.thread_url && after.agent_count === 0 && after.composer_ready && after.input_empty) {
            await wait(500);
            const stable = inspect();
            if (!stable.thread_url && stable.agent_count === 0 && stable.input_empty) return {...stable, fresh_draft: true};
          }
        }
        throw new Error('New conversation did not reach a verified empty draft');
      }
      await wait(500);
    }
    throw new Error('Muse new-conversation control did not become ready');
  }

  async function prepare(command) {
    if (!/^Abyss D\d{3} M\d\d native-pc-v[1-9]\d*(?: pc-chrome-(?:default|profile-\d+))?$/.test(command.marker || '') || !command.prompt?.includes(command.marker)) throw new Error('Invalid versioned episode job marker');
    if (await sha(command.prompt) !== command.prompt_sha256) throw new Error('Prompt digest mismatch');
    const before = inspect(command.marker);
    if (before.login_required || before.challenge || before.approval) throw new Error('Muse requires owner attention');
    if (before.agent_count || !before.input_empty || before.thread_url || !before.composer_ready) throw new Error('Fresh empty composer required; refusing to change an existing conversation');
    const input = editor();
    if (command.reference) {
      const ref = command.reference;
      if (ref.mime !== 'image/png' || ref.base64.length > 28_000_000) throw new Error('Unsupported reference');
      const bytes = Uint8Array.from(atob(ref.base64), c => c.charCodeAt(0));
      const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(n => n.toString(16).padStart(2, '0')).join('');
      if (digest !== ref.sha256) throw new Error('Reference digest mismatch');
      let upload = all('input[type="file"]').find(n => !n.accept || /image|png|\*/i.test(n.accept));
      if (!upload) {
        const attach = all('button').find(n => visible(n) && /attach|upload|add files|đính kèm/i.test(label(n)));
        if (attach) { attach.click(); await wait(350); }
        upload = all('input[type="file"]').find(n => !n.accept || /image|png|\*/i.test(n.accept));
      }
      if (!upload) throw new Error('Image attachment control not found; no prompt sent');
      const composerBefore = input.closest('form') || input.parentElement?.parentElement?.parentElement;
      const imagesBefore = new Set(composerBefore ? all('img', composerBefore).map(image => image.currentSrc || image.src) : []);
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], 'D002-barreleye-reference.png', {type: ref.mime}));
      upload.files = transfer.files;
      upload.dispatchEvent(new Event('change', {bubbles: true}));
      let attached = false;
      for (let n = 0; n < 60; n++) {
        await wait(500);
        const composer = editor()?.closest('form') || editor()?.parentElement?.parentElement?.parentElement;
        const images = composer ? all('img', composer).filter(image => visible(image) && !imagesBefore.has(image.currentSrc || image.src)) : [];
        const busy = composer && all('[role="progressbar"],[aria-busy="true"]', composer).some(visible);
        const refName = composer?.innerText?.includes('D002-barreleye-reference');
        if (!busy && (images.length || refName)) { attached = true; break; }
      }
      if (!attached) throw new Error('Reference upload could not be verified; no prompt sent');
    }
    input.focus({preventScroll: true});
    if (input.tagName === 'TEXTAREA') {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, command.prompt);
      input.dispatchEvent(new Event('input', {bubbles: true}));
    } else {
      input.textContent = command.prompt;
      input.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: command.prompt}));
    }
    for (let n = 0; n < 30; n++) {
      await wait(300);
      if (value(editor()).trim() === command.prompt.trim() && sendButton() && !sendButton().disabled) return {prepared: true, prompt_sha256: await sha(value(editor()).trim()), reference_verified: !!command.reference};
    }
    throw new Error('Prompt/send state could not be verified; no prompt sent');
  }

  async function submit(command) {
    const snapshot = inspect(command.marker);
    if (snapshot.login_required || snapshot.challenge || snapshot.approval || snapshot.agent_count || snapshot.thread_url) throw new Error('Composer state changed before submit; no click');
    if (await sha(value(editor()).trim()) !== command.prompt_sha256) throw new Error('Composer does not match this job; no click');
    const button = sendButton();
    if (!button || button.disabled) throw new Error('Send not ready; no click');
    // The worker and background script both persist an attempt before this point.
    button.click();
    for (let n = 0; n < 40; n++) {
      await wait(500);
      const after = inspect(command.marker);
      if (after.thread_url && after.marker_present && after.input_empty) return {...after, submitted: true};
    }
    return {...inspect(command.marker), submitted: false, ambiguous: true};
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || message?.namespace !== 'abyss-native-muse') return;
    const operations = {inspect: () => inspect(message.marker), usage, 'fresh-draft': freshDraft, prepare: () => prepare(message), submit: () => submit(message)};
    if (!Object.hasOwn(operations, message.action)) return;
    Promise.resolve().then(operations[message.action]).then(result => reply({ok: true, result}), error => reply({ok: false, error: String(error.message || error)}));
    return true;
  });
})();
