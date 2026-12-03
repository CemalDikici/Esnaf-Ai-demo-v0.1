// Giriş noktası: Telegram'dan uzun sorgulama (long polling) ile mesajları çeker.
// Dışarıya port açmaz; webhook kullanmaz.
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createTelegram } from './telegram.js';
import { createAi } from './ai.js';
import { createBot } from './bot.js';

function log(event, data = {}) {
  console.log(JSON.stringify({ zaman: new Date().toISOString(), olay: event, ...data }));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let stopping = false;

async function main() {
  const cfg = loadConfig();
  const db = openDb(cfg.dbPath);
  const tg = createTelegram(cfg.telegramToken);
  const ai = createAi({
    apiKey: cfg.openaiKey, model: cfg.model, reasoning: cfg.reasoning,
    priceInPer1M: cfg.priceInPer1M, priceOutPer1M: cfg.priceOutPer1M,
  });
  const bot = createBot({ db, tg, ai, cfg, log });

  const me = await tg.call('getMe');
  bot.setUsername(me.username);
  log('basladi', { bot: me.username, model: cfg.model, yetkiliSohbetler: cfg.allowedChatIds.length });

  const onStop = () => { stopping = true; log('durduruluyor'); };
  process.on('SIGTERM', onStop);
  process.on('SIGINT', onStop);

  const backupTimer = setInterval(() => dailyBackup(db, cfg), 10 * 60 * 1000);
  dailyBackup(db, cfg);
  const morningTimer = setInterval(() => morning(db, tg, bot, cfg), 30 * 1000);

  let offset = Number(db.kvGet('telegram_offset') || 0);
  while (!stopping) {
    let updates;
    try {
      updates = await tg.call('getUpdates', {
        offset, timeout: 25,
        allowed_updates: ['message', 'edited_message', 'callback_query', 'my_chat_member'],
      }, 40_000);
    } catch (e) {
      log('telegram_hatasi', { hata: e.message });
      await sleep(e.retryAfter ? e.retryAfter * 1000 : 5000);
      continue;
    }
    for (const u of updates) {
      if (stopping) break;
      try {
        await bot.handleUpdate(u);
      } catch (e) {
        log('isleme_hatasi', { updateId: u.update_id, hata: e.message });
        const chatId = u.message?.chat?.id;
        if (chatId && bot.allowedChats().includes(chatId)) {
          await tg.send(chatId, '⚠️ Bu mesajı işlerken bir hata oldu; kaydedildiğinden emin değilseniz /ozet ile kontrol edin.',
            { replyTo: u.message.message_id }).catch(() => {});
        }
      }
      offset = u.update_id + 1;
      db.kvSet('telegram_offset', offset);
    }
  }
  clearInterval(backupTimer);
  clearInterval(morningTimer);
  db.close();
  log('durdu');
}

function istanbulNow() {
  return Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map((p) => [p.type, p.value]));
}

// Her gün MORNING_HOUR'da (İstanbul) yetkili gruplara sabah mesajı; bot o saatte kapalıysa 2 saat içinde telafi eder.
let morningBusy = false;
async function morning(db, tg, bot, cfg) {
  const chats = bot.allowedChats();
  if (cfg.morningHour == null || morningBusy || !chats.length) return;
  const t = istanbulNow();
  const hour = Number(t.hour);
  if (hour < cfg.morningHour || hour >= cfg.morningHour + 2) return; // 2 saatten geç kalınırsa o gün atlanır
  const day = `${t.year}-${t.month}-${t.day}`;
  if (db.kvGet('sabah_mesaji') === day) return;
  morningBusy = true;
  try {
    const text = bot.morningText(new Date());
    for (const chatId of chats) {
      const key = `sabah_mesaji_${chatId}`;
      if (db.kvGet(key) === day) continue;
      await tg.send(chatId, text);
      db.kvSet(key, day);
    }
    db.kvSet('sabah_mesaji', day);
    log('sabah_mesaji_gonderildi', { gun: day });
  } catch (e) {
    log('sabah_mesaji_hatasi', { hata: e.message });
  } finally {
    morningBusy = false;
  }
}

// İstanbul saatiyle her gün BACKUP_HOUR'dan sonra bir kez yedek alır; en yeni BACKUP_KEEP tanesini tutar.
function dailyBackup(db, cfg) {
  try {
    const parts = istanbulNow();
    if (Number(parts.hour) < cfg.backupHour) return;
    const day = `${parts.year}-${parts.month}-${parts.day}`;
    if (db.kvGet('son_yedek') === day) return;
    const file = path.join(cfg.backupDir, `borc-${day}.sqlite`);
    db.backupTo(file);
    db.kvSet('son_yedek', day);
    const files = fs.readdirSync(cfg.backupDir).filter((f) => /^borc-\d{4}-\d{2}-\d{2}\.sqlite$/.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - cfg.backupKeep))) fs.unlinkSync(path.join(cfg.backupDir, f));
    log('yedek_alindi', { dosya: path.basename(file) });
  } catch (e) {
    log('yedek_hatasi', { hata: e.message });
  }
}

main().catch((e) => {
  log('baslatma_hatasi', { hata: e.message });
  process.exit(1);
});
