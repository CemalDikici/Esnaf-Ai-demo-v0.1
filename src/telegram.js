// Telegram Bot API istemcisi. Token asla loglanmaz/hata mesajına girmez.

export const MAX_TEXT = 4000; // Telegram sınırı 4096; pay bırakıldı

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Geçici hata: bağlantı koptu/zaman aşımı, Telegram tarafında 5xx ya da kısa bekleme isteyen 429.
const isTransient = (e) => e.network === true || e.code >= 500 || (e.code === 429 && (e.retryAfter ?? 0) <= 30);

export function createTelegram(token, { fetchImpl = fetch, retryDelaysMs = [1000, 3000] } = {}) {
  const hide = (s) => (token ? String(s).split(token).join('***') : String(s));

  async function callOnce(method, params, timeoutMs) {
    let res;
    try {
      res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      // Node fetch ağ hatalarında yalnız "TypeError: fetch failed" verir; asıl neden e.cause içindedir.
      const cause = e.cause?.code || e.cause?.message || '';
      const err = new Error(hide(`Telegram ${method}: bağlantı hatası (${e.name}${cause ? `: ${cause}` : ''})`));
      err.network = true;
      throw err;
    }
    const j = (await res.json().catch(() => null)) || {}; // 502 gibi durumlarda gövde HTML olur
    if (!j.ok) {
      const err = new Error(hide(`Telegram ${method}: ${j.error_code || res.status} ${j.description || ''}`.trim()));
      err.code = j.error_code || res.status;
      err.retryAfter = j.parameters?.retry_after;
      err.migrateTo = j.parameters?.migrate_to_chat_id;
      throw err;
    }
    return j.result;
  }

  // retry: true → geçici hatada retryDelaysMs kadar bekleyip yeniden dener (cevap mesajı kaybolmasın).
  // getUpdates kendi döngüsünde yeniden denendiği için varsayılan kapalı.
  async function call(method, params = {}, timeoutMs = 20_000, { retry = false } = {}) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await callOnce(method, params, timeoutMs);
      } catch (e) {
        if (!retry || !isTransient(e) || attempt >= retryDelaysMs.length) throw e;
        await sleep(e.code === 429 && e.retryAfter ? e.retryAfter * 1000 : retryDelaysMs[attempt]);
      }
    }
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
        last = await call('sendMessage', params, 20_000, { retry: true });
      }
      return last;
    },
    edit(chatId, messageId, text) {
      return call('editMessageText', { chat_id: chatId, message_id: messageId, text: splitText(text)[0], link_preview_options: { is_disabled: true } },
        20_000, { retry: true });
    },
    answerCallback(id, text) {
      return call('answerCallbackQuery', { callback_query_id: id, text: text || undefined }, 20_000, { retry: true });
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
