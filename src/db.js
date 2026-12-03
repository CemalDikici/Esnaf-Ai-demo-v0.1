// SQLite (Node'un yerleşik node:sqlite modülü; ek paket yok).
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { norm } from './text.js';

const SCHEMA_V1 = `
CREATE TABLE firms (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  norm TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  created_by TEXT
);
-- Hareketler hiç silinmez; silme = deleted_at doldurmak.
CREATE TABLE entries (
  no INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  firm_id INTEGER NOT NULL REFERENCES firms(id),
  kind TEXT NOT NULL CHECK (kind IN ('alim', 'odeme', 'bakiye')),
  amount_kurus INTEGER NOT NULL CHECK (amount_kurus >= 0),
  note TEXT,
  chat_id INTEGER NOT NULL,
  message_id INTEGER,
  user_id INTEGER,
  user_name TEXT,
  raw_text TEXT,
  source TEXT NOT NULL DEFAULT 'mesaj',
  created_at TEXT NOT NULL,
  deleted_at TEXT,
  deleted_by TEXT
);
CREATE INDEX entries_firm ON entries (firm_id, no);
CREATE INDEX entries_msg ON entries (chat_id, message_id);
-- "Yeni borç mu, toplam mı?" diye sorulan ve düğmeyle cevap bekleyen işlemler.
CREATE TABLE pending (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  chat_id INTEGER NOT NULL,
  message_id INTEGER,
  user_id INTEGER,
  user_name TEXT,
  raw_text TEXT,
  firm_id INTEGER NOT NULL REFERENCES firms(id),
  amount_kurus INTEGER NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolution TEXT,
  resolved_by TEXT,
  entry_no INTEGER
);
-- Aynı Telegram mesajı iki kez işlenmesin (yeniden başlatmada).
CREATE TABLE processed (
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, message_id)
);
CREATE TABLE ai_log (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  chat_id INTEGER,
  message_id INTEGER,
  model TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  reasoning_tokens INTEGER,
  cost_usd REAL,
  ok INTEGER NOT NULL,
  error TEXT,
  result_json TEXT
);
CREATE TABLE audit (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  action TEXT NOT NULL,
  user_name TEXT,
  detail_json TEXT
);
CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT);
`;

export function openDb(file, { now = () => new Date() } = {}) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const ver = db.prepare('PRAGMA user_version').get().user_version;
  if (ver < 1) {
    db.exec('BEGIN');
    db.exec(SCHEMA_V1);
    db.exec('PRAGMA user_version = 1');
    db.exec('COMMIT');
  }
  if (ver < 2) {
    db.exec('BEGIN');
    db.exec(`CREATE TABLE firm_days (
      firm_id INTEGER NOT NULL REFERENCES firms(id),
      weekday INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7), -- 1 = Pazartesi ... 7 = Pazar
      PRIMARY KEY (firm_id, weekday)
    )`);
    db.exec('PRAGMA user_version = 2');
    db.exec('COMMIT');
  }
  if (ver < 3) {
    db.exec('BEGIN');
    // teslim_gun: sipariş gününden kaç gün sonra mal gelir (0 aynı gün); odeme_zamani: 'siparis' | 'teslim'. NULL = bilinmiyor.
    db.exec('ALTER TABLE firms ADD COLUMN teslim_gun INTEGER CHECK (teslim_gun BETWEEN 0 AND 6)');
    db.exec("ALTER TABLE firms ADD COLUMN odeme_zamani TEXT CHECK (odeme_zamani IN ('siparis', 'teslim'))");
    db.exec('PRAGMA user_version = 3');
    db.exec('COMMIT');
  }
  if (ver < 4) {
    db.exec('BEGIN');
    db.exec('ALTER TABLE ai_log ADD COLUMN input_text TEXT'); // ne yazıldı / bot ne anladı karşılaştırması için
    db.exec('PRAGMA user_version = 4');
    db.exec('COMMIT');
  }
  if (ver < 5) {
    db.exec('BEGIN');
    // Botun sorduğu ve cevap beklediği sorular ("Hangi firma için not alayım?", eksik düzen sorusu...).
    // Cevap mesajı ön süzgece takılmadan bu bağlamla birlikte yapay zekâya gider.
    db.exec(`CREATE TABLE sorular (
      id INTEGER PRIMARY KEY,
      uid TEXT NOT NULL UNIQUE,
      chat_id INTEGER NOT NULL,
      user_id INTEGER,            -- soru kime soruldu; NULL = gruba (sabah mesajı)
      message_id INTEGER,         -- soruya yol açan kullanıcı mesajı
      bot_message_id INTEGER,     -- botun soru mesajı (Telegram'da "yanıtla" ile eşleşir)
      mesaj TEXT NOT NULL,        -- kullanıcının önceki mesajı ('' = yok)
      soru TEXT NOT NULL,
      islendi INTEGER NOT NULL DEFAULT 0, -- 1 = önceki bilgiler kaydedildi, yalnız eksik parça soruldu
      created_at TEXT NOT NULL,
      kapandi_at TEXT,
      cevap_message_id INTEGER
    )`);
    db.exec('CREATE INDEX sorular_sohbet ON sorular (chat_id, id)');
    db.exec('PRAGMA user_version = 5');
    db.exec('COMMIT');
  }
  return wrap(db, now);
}

function wrap(db, now) {
  const iso = () => now().toISOString();
  const q = (sql) => db.prepare(sql);

  const api = {
    raw: db,
    iso,

    tx(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const r = fn();
        db.exec('COMMIT');
        return r;
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch { /* zaten kapalı */ }
        throw e;
      }
    },

    // --- firmalar
    firms() {
      return q('SELECT id, uid, name, norm FROM firms ORDER BY name COLLATE NOCASE').all();
    },
    firmById(id) {
      return q('SELECT id, uid, name, norm FROM firms WHERE id = ?').get(id);
    },
    createFirm(name, by) {
      const n = norm(name);
      if (!n) throw new Error('Firma adı boş');
      const uid = randomUUID();
      const r = q('INSERT INTO firms (uid, name, norm, created_at, created_by) VALUES (?, ?, ?, ?, ?)')
        .run(uid, name, n, iso(), by ?? null);
      return { id: Number(r.lastInsertRowid), uid, name, norm: n };
    },
    renameFirm(id, name) {
      q('UPDATE firms SET name = ?, norm = ? WHERE id = ?').run(name, norm(name), id);
    },
    // from firmasının tüm hareketlerini to'ya taşır, from'u siler.
    mergeFirms(fromId, toId) {
      // hedefte düzen bilgisi yoksa kaynaktakini al
      q(`UPDATE firms SET teslim_gun = COALESCE(teslim_gun, (SELECT teslim_gun FROM firms WHERE id = ?)),
                          odeme_zamani = COALESCE(odeme_zamani, (SELECT odeme_zamani FROM firms WHERE id = ?)) WHERE id = ?`).run(fromId, fromId, toId);
      q('INSERT OR IGNORE INTO firm_days (firm_id, weekday) SELECT ?, weekday FROM firm_days WHERE firm_id = ?').run(toId, fromId);
      q('DELETE FROM firm_days WHERE firm_id = ?').run(fromId);
      q('UPDATE entries SET firm_id = ? WHERE firm_id = ?').run(toId, fromId);
      q('UPDATE pending SET firm_id = ? WHERE firm_id = ?').run(toId, fromId);
      q('DELETE FROM firms WHERE id = ?').run(fromId);
    },
    firmHasEntries(id) {
      return !!q('SELECT 1 FROM entries WHERE firm_id = ? AND deleted_at IS NULL LIMIT 1').get(id);
    },

    // --- hareketler
    addEntry(e) {
      const uid = randomUUID();
      const r = q(`INSERT INTO entries (uid, firm_id, kind, amount_kurus, note, chat_id, message_id, user_id, user_name, raw_text, source, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(uid, e.firmId, e.kind, e.amountKurus, e.note || null, e.chatId, e.messageId ?? null,
          e.userId ?? null, e.userName ?? null, e.rawText ?? null, e.source || 'mesaj', iso());
      return { no: Number(r.lastInsertRowid), uid };
    },
    entry(no) {
      return q(`SELECT e.*, f.name AS firm_name FROM entries e JOIN firms f ON f.id = e.firm_id WHERE e.no = ?`).get(no);
    },
    deleteEntry(no, by) {
      return q('UPDATE entries SET deleted_at = ?, deleted_by = ? WHERE no = ? AND deleted_at IS NULL').run(iso(), by ?? null, no).changes;
    },
    // Kullanıcının bu sohbetteki son kayıt mesajına ait (silinmemiş) hareketler.
    lastEntriesOfUser(chatId, userId) {
      const last = q(`SELECT message_id, source FROM entries WHERE chat_id = ? AND user_id = ? AND deleted_at IS NULL
                      ORDER BY no DESC LIMIT 1`).get(chatId, userId);
      if (!last) return [];
      if (last.message_id == null) {
        return q(`SELECT e.*, f.name AS firm_name FROM entries e JOIN firms f ON f.id = e.firm_id
                  WHERE e.chat_id = ? AND e.user_id = ? AND e.deleted_at IS NULL ORDER BY e.no DESC LIMIT 1`).all(chatId, userId);
      }
      return q(`SELECT e.*, f.name AS firm_name FROM entries e JOIN firms f ON f.id = e.firm_id
                WHERE e.chat_id = ? AND e.message_id = ? AND e.user_id = ? AND e.deleted_at IS NULL ORDER BY e.no`)
        .all(chatId, last.message_id, userId);
    },
    // Peşin alım çifti (aynı mesaj, aynı firma, source = 'pesin'); silinmemiş olanlar.
    pesinPair(e) {
      return q(`SELECT e.*, f.name AS firm_name FROM entries e JOIN firms f ON f.id = e.firm_id
                WHERE e.chat_id = ? AND e.message_id IS ? AND e.firm_id = ? AND e.source = 'pesin' AND e.deleted_at IS NULL ORDER BY e.no`)
        .all(e.chat_id, e.message_id, e.firm_id);
    },
    entriesOfMessage(chatId, messageId) {
      return q('SELECT no FROM entries WHERE chat_id = ? AND message_id = ? AND deleted_at IS NULL ORDER BY no').all(chatId, messageId);
    },
    history(firmId, limit = 10) {
      return q(`SELECT * FROM entries WHERE firm_id = ? AND deleted_at IS NULL ORDER BY no DESC LIMIT ?`).all(firmId, limit).reverse();
    },

    // Bakiye her seferinde hareketlerden hesaplanır (silme/birleştirme sonrası hep doğru kalsın).
    balanceOf(firmId) {
      const rows = q('SELECT kind, amount_kurus FROM entries WHERE firm_id = ? AND deleted_at IS NULL ORDER BY no').all(firmId);
      return computeBalance(rows);
    },
    balances() {
      const rows = q('SELECT firm_id, kind, amount_kurus FROM entries WHERE deleted_at IS NULL ORDER BY no').all();
      const by = new Map();
      for (const r of rows) {
        if (!by.has(r.firm_id)) by.set(r.firm_id, []);
        by.get(r.firm_id).push(r);
      }
      return api.firms().map((f) => ({ ...f, balance: computeBalance(by.get(f.id) || []), hasEntries: by.has(f.id) }));
    },

    // --- toptancıların geliş günleri (1 = Pazartesi ... 7 = Pazar)
    daysOf(firmId) {
      return q('SELECT weekday FROM firm_days WHERE firm_id = ? ORDER BY weekday').all(firmId).map((r) => r.weekday);
    },
    setDays(firmId, days) {
      q('DELETE FROM firm_days WHERE firm_id = ?').run(firmId);
      const ins = q('INSERT OR IGNORE INTO firm_days (firm_id, weekday) VALUES (?, ?)');
      for (const d of days) ins.run(firmId, d);
    },
    schedule() {
      const rows = q(`SELECT f.id, f.name, f.teslim_gun, f.odeme_zamani, d.weekday FROM firm_days d JOIN firms f ON f.id = d.firm_id
                      ORDER BY f.name COLLATE NOCASE, d.weekday`).all();
      const by = new Map();
      for (const r of rows) {
        if (!by.has(r.id)) by.set(r.id, { id: r.id, name: r.name, teslim: r.teslim_gun, odeme: r.odeme_zamani, days: [] });
        by.get(r.id).days.push(r.weekday);
      }
      return [...by.values()];
    },
    flowOf(firmId) {
      const r = q('SELECT teslim_gun, odeme_zamani FROM firms WHERE id = ?').get(firmId);
      return { teslim: r?.teslim_gun ?? null, odeme: r?.odeme_zamani ?? null };
    },
    // null verilen alan değişmez
    setFlow(firmId, { teslim = null, odeme = null }) {
      if (teslim !== null) q('UPDATE firms SET teslim_gun = ? WHERE id = ?').run(teslim, firmId);
      if (odeme !== null) q('UPDATE firms SET odeme_zamani = ? WHERE id = ?').run(odeme, firmId);
    },

    // --- bekleyen sorular
    addPending(p) {
      const uid = randomUUID();
      const r = q(`INSERT INTO pending (uid, chat_id, message_id, user_id, user_name, raw_text, firm_id, amount_kurus, note, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(uid, p.chatId, p.messageId ?? null, p.userId ?? null, p.userName ?? null, p.rawText ?? null,
          p.firmId, p.amountKurus, p.note || null, iso());
      return { id: Number(r.lastInsertRowid), uid };
    },
    pending(id) {
      return q('SELECT * FROM pending WHERE id = ?').get(id);
    },
    resolvePending(id, resolution, by, entryNo) {
      return q('UPDATE pending SET resolved_at = ?, resolution = ?, resolved_by = ?, entry_no = ? WHERE id = ? AND resolved_at IS NULL')
        .run(iso(), resolution, by ?? null, entryNo ?? null, id).changes;
    },

    // --- botun cevap beklediği sorular
    addQuestion(s) {
      // Aynı kişiye (ya da gruba) sorulmuş eski açık soru kapanır; geçerli olan en yenisidir.
      q('UPDATE sorular SET kapandi_at = ? WHERE chat_id = ? AND user_id IS ? AND kapandi_at IS NULL').run(iso(), s.chatId, s.userId ?? null);
      const uid = randomUUID();
      const r = q(`INSERT INTO sorular (uid, chat_id, user_id, message_id, bot_message_id, mesaj, soru, islendi, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(uid, s.chatId, s.userId ?? null, s.messageId ?? null, s.botMessageId ?? null, String(s.mesaj ?? ''), String(s.soru),
          s.islendi ? 1 : 0, iso());
      return { id: Number(r.lastInsertRowid), uid };
    },
    // Önce Telegram'da "yanıtla" ile cevaplanan soru; yoksa bu kişiye sorulmuş, sonra gruba sorulmuş son açık soru.
    openQuestion(chatId, { replyTo = null, replySince, userId = null, userSince, chatSince }) {
      if (replyTo != null) {
        const r = q('SELECT * FROM sorular WHERE chat_id = ? AND bot_message_id = ? AND kapandi_at IS NULL AND created_at >= ?')
          .get(chatId, replyTo, replySince);
        if (r) return r;
      }
      return q(`SELECT * FROM sorular WHERE chat_id = ? AND kapandi_at IS NULL
                  AND ((user_id = ? AND created_at >= ?) OR (user_id IS NULL AND created_at >= ?))
                ORDER BY (user_id IS NULL), id DESC LIMIT 1`).get(chatId, userId, userSince, chatSince);
    },
    closeQuestion(id, answerMessageId) {
      q('UPDATE sorular SET kapandi_at = ?, cevap_message_id = ? WHERE id = ? AND kapandi_at IS NULL').run(iso(), answerMessageId ?? null, id);
    },

    // --- işlenen mesajlar
    isProcessed(chatId, messageId) {
      return !!q('SELECT 1 FROM processed WHERE chat_id = ? AND message_id = ?').get(chatId, messageId);
    },
    markProcessed(chatId, messageId) {
      q('INSERT OR IGNORE INTO processed (chat_id, message_id, created_at) VALUES (?, ?, ?)').run(chatId, messageId, iso());
    },

    // --- kayıtlar
    logAi(r) {
      q(`INSERT INTO ai_log (uid, created_at, chat_id, message_id, model, input_tokens, output_tokens, reasoning_tokens, cost_usd, ok, error, result_json, input_text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), iso(), r.chatId ?? null, r.messageId ?? null, r.model ?? null, r.input ?? null, r.output ?? null,
          r.reasoning ?? null, r.cost ?? null, r.ok ? 1 : 0, r.error ?? null, r.result ? JSON.stringify(r.result) : null, r.inputText ?? null);
    },
    aiCostSince(isoDate) {
      return q('SELECT COUNT(*) AS n, COALESCE(SUM(cost_usd), 0) AS cost FROM ai_log WHERE created_at >= ?').get(isoDate);
    },
    audit(action, userName, detail) {
      q('INSERT INTO audit (uid, created_at, action, user_name, detail_json) VALUES (?, ?, ?, ?, ?)')
        .run(randomUUID(), iso(), action, userName ?? null, detail ? JSON.stringify(detail) : null);
    },
    kvGet(k) {
      return q('SELECT v FROM kv WHERE k = ?').get(k)?.v ?? null;
    },
    kvSet(k, v) {
      q('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, String(v));
    },

    backupTo(file) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (fs.existsSync(file)) fs.unlinkSync(file);
      db.prepare('VACUUM INTO ?').run(file);
    },
    close() {
      db.close();
    },
  };
  return api;
}

export function computeBalance(rows) {
  let b = 0;
  for (const r of rows) {
    if (r.kind === 'bakiye') b = r.amount_kurus;
    else if (r.kind === 'alim') b += r.amount_kurus;
    else if (r.kind === 'odeme') b -= r.amount_kurus;
  }
  return b;
}
