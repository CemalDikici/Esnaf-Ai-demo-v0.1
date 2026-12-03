import fs from 'node:fs';

// Gizli değerler dosyadan okunur (X_FILE); dosya yoksa ortam değişkeninden.
function secret(env, name) {
  const file = env[`${name}_FILE`];
  if (file) return fs.readFileSync(file, 'utf8').trim();
  return String(env[name] || '').trim();
}

export function loadConfig(env = process.env) {
  const cfg = {
    telegramToken: secret(env, 'TELEGRAM_BOT_TOKEN'),
    openaiKey: secret(env, 'OPENAI_API_KEY'),
    model: env.OPENAI_MODEL || 'gpt-5.4-mini',
    reasoning: env.OPENAI_REASONING === 'none' ? null : (env.OPENAI_REASONING || 'low'),
    // gpt-5.4-mini, 1M token başına $ (AME ayarlarıyla aynı kaynak). Model değişirse güncelle.
    priceInPer1M: Number(env.PRICE_INPUT_PER_1M || 0.75),
    priceOutPer1M: Number(env.PRICE_OUTPUT_PER_1M || 4.5),
    allowedChatIds: String(env.ALLOWED_CHAT_IDS || '')
      .split(',').map((s) => s.trim()).filter(Boolean).map(Number).filter(Number.isFinite),
    dbPath: env.DB_PATH || '/data/borc.sqlite',
    backupDir: env.BACKUP_DIR || '/data/yedek',
    backupKeep: Number(env.BACKUP_KEEP || 30),
    backupHour: Number(env.BACKUP_HOUR || 3), // İstanbul saatiyle
    morningHour: env.MORNING_HOUR === 'off' ? null : Number(env.MORNING_HOUR || 8), // sabah mesajı saati (İstanbul)
  };
  const missing = [];
  if (!cfg.telegramToken) missing.push('TELEGRAM_BOT_TOKEN');
  if (!cfg.openaiKey) missing.push('OPENAI_API_KEY');
  if (missing.length) throw new Error(`Eksik ayar: ${missing.join(', ')}`);
  return cfg;
}
