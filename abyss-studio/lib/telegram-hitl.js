import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function defaultTelegramConfigPath() {
  if (process.env.ABYSS_TELEGRAM_CONFIG) return path.resolve(process.env.ABYSS_TELEGRAM_CONFIG);
  const base = process.env.LOCALAPPDATA || os.homedir();
  return path.join(base, 'AbyssStudio', 'Fleet', 'telegram.json');
}

export function loadTelegramConfig(configPath = defaultTelegramConfigPath()) {
  const envToken = (process.env.ABYSS_TELEGRAM_BOT_TOKEN || '').trim();
  const envOwner = (process.env.ABYSS_TELEGRAM_OWNER_ID || '').trim();
  if (envToken && envOwner) {
    return {enabled: true, botToken: envToken, ownerId: String(envOwner), apiBase: (process.env.ABYSS_TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '')};
  }
  try {
    const doc = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (doc.bot_token && doc.owner_id) {
      return {
        enabled: true,
        botToken: String(doc.bot_token).trim(),
        ownerId: String(doc.owner_id).trim(),
        apiBase: String(doc.api_base || 'https://api.telegram.org').replace(/\/+$/, ''),
      };
    }
  } catch {}
  return {enabled: false, botToken: '', ownerId: '', apiBase: 'https://api.telegram.org'};
}

export function createTelegramHITL({config = loadTelegramConfig(), onDecision = null, onStatusQuery = null, fetchImpl = fetch} = {}) {
  let offset = 0;
  let polling = false;
  let timer = null;

  async function api(method, body) {
    if (!config.enabled) return {ok: false, skipped: true};
    const res = await fetchImpl(`${config.apiBase}/bot${config.botToken}/${method}`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const parsed = await res.json();
    if (!res.ok || !parsed.ok) throw new Error(parsed.description || `Telegram API error (${res.status})`);
    return parsed;
  }

  function status() {
    return {
      enabled: config.enabled,
      owner_locked: Boolean(config.ownerId),
      polling,
      config_path: defaultTelegramConfigPath(),
    };
  }

  async function sendAlert(kind, message) {
    if (!config.enabled) return {sent: false, reason: 'disabled'};
    const badge = {
      gpu_thermal: '🌡️ CẢNH BÁO NHIỆT GPU',
      disk_low: '💾 CẢNH BÁO Ổ ĐĨA',
      oauth_expired: '🔑 HẾT HẠN GOOGLE OAUTH',
      muse_502: '🎬 CẢNH BÁO MUSE',
      qa_retry_cap: '🛑 QA CHẠM TRẦN 3 VÒNG',
      budget_80: '💸 NGÂN SÁCH 80%',
      budget_100: '🚫 NGẮT CỨNG NGÂN SÁCH 100%',
    }[kind] || '🔔 ABYSS STUDIO';
    const res = await api('sendMessage', {
      chat_id: config.ownerId,
      text: `${badge}\n${message}`,
    });
    return {sent: true, message_id: res.result?.message_id || null};
  }

  async function sendApprovalRequest(approval) {
    if (!config.enabled) return {sent: false, reason: 'disabled'};
    const gateLabel = {
      brief_hook: 'Gate 1 · Brief & Hook',
      master: 'Gate 2 · Master cuối',
      pickup: 'Yêu cầu Pickup',
      delete_mp4: 'Duyệt dọn MP4',
      budget_unlock: 'Mở khóa ngân sách',
    }[approval.gate_kind] || approval.gate_kind;
    const id = approval.approval_id;
    const lines = [
      `🎬 [${approval.channel || approval.channel_slug} · ${approval.episode}] ${gateLabel}`,
      approval.title || '',
      approval.summary || '',
      approval.preview_url ? `Phòng xem: ${approval.preview_url}` : '',
    ].filter(Boolean).join('\n');

    const res = await api('sendMessage', {
      chat_id: config.ownerId,
      text: lines,
      reply_markup: {
        inline_keyboard: [[
          {text: '✅ Duyệt', callback_data: `approve:${id}`},
          {text: '🔁 Sửa / Pickup', callback_data: `revise:${id}`},
          {text: '❌ Từ chối', callback_data: `reject:${id}`},
        ]],
      },
    });
    return {sent: true, message_id: res.result?.message_id || null};
  }

  async function handleUpdate(update) {
    if (!config.enabled) return {ignored: true, reason: 'disabled'};
    const cb = update.callback_query;
    if (cb) {
      const fromId = String(cb.from?.id ?? '');
      if (fromId !== config.ownerId) {
        return {ignored: true, reason: 'unauthorized_sender', fromId};
      }
      const match = /^(approve|reject|revise):([a-zA-Z0-9_-]{4,64})$/.exec(cb.data || '');
      if (!match) return {ignored: true, reason: 'invalid_callback'};
      const decisionMap = {approve: 'approved', reject: 'rejected', revise: 'revised'};
      const decision = decisionMap[match[1]];
      const approvalId = match[2];
      let replyText = `Đã ghi nhận: ${decision}`;
      if (onDecision) {
        try {
          await onDecision({approval_id: approvalId, decision, decided_by: `telegram:${fromId}`});
        } catch (error) {
          replyText = `Lỗi cập nhật: ${error.message}`;
        }
      }
      await api('answerCallbackQuery', {callback_query_id: cb.id, text: replyText}).catch(() => {});
      return {handled: true, approval_id: approvalId, decision};
    }

    const msg = update.message;
    if (msg) {
      const fromId = String(msg.from?.id ?? '');
      if (fromId !== config.ownerId) {
        return {ignored: true, reason: 'unauthorized_sender', fromId};
      }
      const text = String(msg.text || '').trim();
      if (/^\/(status|nodes|pending)\b/i.test(text) && onStatusQuery) {
        const summary = await onStatusQuery(text.split(/\s+/)[0].slice(1).toLowerCase());
        await api('sendMessage', {chat_id: config.ownerId, text: summary}).catch(() => {});
        return {handled: true, command: text};
      }
    }
    return {ignored: true, reason: 'unhandled_update'};
  }

  async function pollOnce() {
    if (!config.enabled) return [];
    const res = await api('getUpdates', {offset, timeout: 0, allowed_updates: ['message', 'callback_query']});
    const results = [];
    for (const upd of res.result || []) {
      offset = Math.max(offset, Number(upd.update_id || 0) + 1);
      results.push(await handleUpdate(upd));
    }
    return results;
  }

  function startPolling(intervalMs = 5000) {
    if (!config.enabled || polling) return false;
    polling = true;
    timer = setInterval(() => { pollOnce().catch(() => {}); }, Math.max(2000, intervalMs));
    timer.unref();
    return true;
  }

  function stopPolling() {
    polling = false;
    if (timer) { clearInterval(timer); timer = null; }
  }

  return {status, sendAlert, sendApprovalRequest, handleUpdate, pollOnce, startPolling, stopPolling};
}
