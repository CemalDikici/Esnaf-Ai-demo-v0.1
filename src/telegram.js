// Telegram Bot API istemcisi. Token asla loglanmaz/hata mesajına girmez.

export const MAX_TEXT = 4000; // Telegram sınırı 4096; pay bırakıldı

export function createTelegram(token, { fetchImpl = fetch } = {}) {
  async function call(method, params = {}, timeoutMs = 20_000) {
    let res;
    try {
      res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new Error(`Telegram ${method}: bağlantı hatası (${e.name})`);
    }
    const j = await res.json().catch(() => ({}));
    if (!j.ok) {
      const err = new Error(`Telegram ${method}: ${j.error_code || res.status} ${j.description || ''}`.trim());
      err.code = j.error_code || res.status;
      err.retryAfter = j.parameters?.retry_after;
      err.migrateTo = j.parameters?.migrate_to_chat_id;
      throw err;
    }
    return j.result;
  }

  return {
    call,
    async send(chatId, text, { replyTo, buttons } = {}) {
      const parts = splitText(text);
      let last;
      for (let i = 0; i < parts.length; i++) {
        const params = { chat_id: chatId, text: parts[i], link_preview_options: { is_disabled: true } };
        if (replyTo && i === 0) params.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true };
        if (buttons && i === parts.length - 1) params.reply_markup = { inline_keyboard: buttons };
        last = await call('sendMessage', params);
      }
      return last;
    },
    edit(chatId, messageId, text) {
      return call('editMessageText', { chat_id: chatId, message_id: messageId, text: splitText(text)[0], link_preview_options: { is_disabled: true } });
    },
    answerCallback(id, text) {
      return call('answerCallbackQuery', { callback_query_id: id, text: text || undefined });
    },
  };
}

export function splitText(text, max = MAX_TEXT) {
  const s = String(text);
  if (s.length <= max) return [s];
  const out = [];
  let cur = '';
  for (const line of s.split('\n')) {
    if ((cur + '\n' + line).length > max && cur) {
      out.push(cur);
      cur = line;
    } else {
      cur = cur ? cur + '\n' + line : line;
    }
    while (cur.length > max) {
      out.push(cur.slice(0, max));
      cur = cur.slice(max);
    }
  }
  if (cur) out.push(cur);
  return out;
}
