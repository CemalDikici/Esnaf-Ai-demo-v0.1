// Bot mantığı: Telegram güncellemesini alır, kaydeder/cevaplar.
// Bağımlılıklar (db, tg, ai) dışarıdan verilir; testlerde sahteleri kullanılır.
import { matchFirm, displayName, norm } from './text.js';
import { toKurus, formatTL, MAX_TL } from './money.js';

// Yapay zekâya yalnız borç/ödeme ile ilgili olabilecek mesajlar gider (gereksiz maliyet olmasın).
const RELEVANT = /\d|bor[çc]|[öo]de|kaç|kac|ne kadar|toplam|kalan|hesap|\bbin\b|milyon|fatura|havale|eft|\bçek\b|senet|bakiye|hareket|mal ald|alacak|pazartesi|sal[ıi]|[çc]ar[şs]amba|per[şs]embe|cuma|pazar|her g[üu]n|hafta i[çc]i|gelir\b|gelmiyor|u[ğg]rar|sipari[şs]|teslim|getir|pe[şs]in/i;

// Botun sorusuna verilen cevap ("Hangi firma?" → "belli") ön süzgece takılmaz, önceki mesajla birlikte yorumlanır:
// soruyu soranın SORU_SURESI_DK içindeki mesajları, sabah mesajındaki soruya gruptan herkesin SABAH_SORUSU_SAAT
// içindeki mesajları ve Telegram'da soruya "Yanıtla" ile yazılan mesaj (YANIT_SURESI_SAAT).
const SORU_SURESI_DK = 15;
const SABAH_SORUSU_SAAT = 3;
const YANIT_SURESI_SAAT = 24;

export const GUN_ADLARI = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
const GUN_NORM = ['pazartesi', 'sali', 'carsamba', 'persembe', 'cuma', 'cumartesi', 'pazar'];
export function flowText(f) {
  const parts = [];
  if (f.teslim === 0) parts.push('mal aynı gün');
  else if (f.teslim === 1) parts.push('mal ertesi gün');
  else if (f.teslim > 1) parts.push(`mal ${f.teslim} gün sonra`);
  if (f.odeme === 'siparis') parts.push('ödeme siparişte');
  else if (f.odeme === 'teslim') parts.push('ödeme teslimde');
  return parts.join(', ');
}
// Düzeni eksik firma için yalnız eksik parçayı soran cümle.
export function missingFlowQuestion(f) {
  const n = f.name;
  if (f.teslim == null && f.odeme == null) return `${n} malı kaç gün sonra getiriyor, parayı ne zaman alıyor? Örnek: "${n} siparişi yazıp ertesi gün getirir, parayı teslimde alır"`;
  if (f.teslim == null) return `${n} malı aynı gün mü, ertesi gün mü getiriyor? Örnek: "${n} malı ertesi gün getirir"`;
  if (f.odeme == null) return `${n} parayı siparişte mi, malı bırakınca mı alıyor? Örnek: "${n} parayı teslimde alır"`;
  return '';
}

function pesinNote(aciklama) {
  const a = String(aciklama || '').trim();
  return !a || norm(a) === 'pesin' ? 'peşin' : `peşin, ${a}`;
}

const daysText = (days) => days.length ? days.map((d) => GUN_ADLARI[d - 1]).join(', ') : 'gün yok';

// İstanbul saatine göre haftanın günü: 1 = Pazartesi ... 7 = Pazar
export function istanbulWeekday(date) {
  const w = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Istanbul', weekday: 'short' }).format(date);
  return { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[w];
}

const DATE_FMT = new Intl.DateTimeFormat('tr-TR', {
  timeZone: 'Europe/Istanbul', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});
const fmtDate = (iso) => DATE_FMT.format(new Date(iso));

export const HELP = `📒 Borç defteri botu

Gruba normal yazmanız yeterli, örnekler:
• "Algida'ya 3 bin ödedik"
• "Pınar'dan 2.500 TL'lik mal aldık"
• "Eti'ye toplam borcumuz 12.000"  (borcu bu rakama eşitler)
• "Algida'ya 5000 borç var"  (eklensin mi, toplam mı diye düğmeyle sorarım)
• "Algida'ya ne kadar borcumuz var?" / "Toplam borç ne kadar?"
• "Algida hareketleri"
• "Algida her salı ve cuma gelir" / "Eti cumartesi de gelir" / "Coca-Cola artık gelmiyor"
• "Pınar siparişi yazıp ertesi gün getirir, parayı teslimde alır" / "Eti siparişte peşin alır, malı ertesi gün getirir"

Her sabah 08.00'de bugün kimin sipariş alacağını, mal getireceğini, ödeme alacağını ve güncel borçları gruba yazarım.

Komutlar:
/ozet — bütün firmalar ve toplam borç
/firma Algida — tek firmanın borcu ve son hareketleri
/geri — son yazdığınız mesajdaki kayıtları siler
/sil 12 — 12 numaralı kaydı siler
/adlandir Eski ad > Yeni ad — firma adını düzeltir
/birlestir Yanlış ad > Doğru ad — aynı firmanın iki kaydını birleştirir
/gunler — toptancıların sipariş günleri ve düzenleri
/gun Algida salı cuma — geliş günlerini ayarlar (/gun Algida yok → siler)
/sabah — sabah mesajını şimdi gösterir
/maliyet — bu ayki yapay zekâ maliyeti
/yardim — bu mesaj

Silinen kayıtlar tamamen yok olmaz, iz olarak saklanır.`;

export function createBot({ db, tg, ai, cfg, log = () => {}, now = () => new Date() }) {
  let username = cfg.botUsername || '';
  // Yetkili gruplar: .env'deki liste + grup süper gruba dönüşünce kendiliğinden eklenen yeni numaralar.
  const migrated = () => JSON.parse(db.kvGet('tasinan_gruplar') || '[]');
  const allowedChats = () => [...new Set([...cfg.allowedChatIds, ...migrated()])];
  const allowed = (chatId) => allowedChats().includes(Number(chatId));
  const warnedChats = new Set();

  async function reply(msg, text, opts = {}) {
    return tg.send(msg.chat.id, text, { replyTo: msg.message_id, ...opts });
  }

  async function handleUpdate(u) {
    if (u.message) return handleMessage(u.message);
    if (u.edited_message) return handleEdit(u.edited_message);
    if (u.callback_query) return handleCallback(u.callback_query);
    if (u.my_chat_member) return handleMembership(u.my_chat_member);
  }

  // ---------------------------------------------------------------- mesaj
  async function handleMessage(msg) {
    const chatId = msg.chat?.id;
    if (msg.migrate_to_chat_id || msg.migrate_from_chat_id) {
      const eski = msg.migrate_to_chat_id ? chatId : msg.migrate_from_chat_id;
      const yeni = msg.migrate_to_chat_id || chatId;
      if (allowed(eski) && !allowed(yeni)) {
        db.kvSet('tasinan_gruplar', JSON.stringify([...migrated(), Number(yeni)]));
        db.audit('grup_numarasi_degisti', null, { eski, yeni });
      }
      log('grup_numarasi_degisti', { eski, yeni, yetkili: allowed(yeni) });
      return;
    }
    if (msg.from?.is_bot) return;
    const text = String(msg.text ?? msg.caption ?? '').trim();
    if (!text) return;
    const cmd = parseCommand(text, username);
    if (cmd === false) return; // başka bir bota yazılmış komut

    if (!allowed(chatId)) {
      if (cmd?.name === 'kimlik') await reply(msg, `Bu sohbetin numarası: ${chatId}`);
      if (!warnedChats.has(chatId)) {
        warnedChats.add(chatId);
        log('yetkisiz_sohbet', { chatId, tur: msg.chat?.type, baslik: msg.chat?.title || null });
      }
      return;
    }
    if (db.isProcessed(chatId, msg.message_id)) return;
    try {
      if (cmd) await handleCommand(msg, cmd);
      else await handleFreeText(msg, text);
    } finally {
      db.markProcessed(chatId, msg.message_id);
    }
  }

  async function handleFreeText(msg, text) {
    const firms = db.firms();
    const acik = openQuestionFor(msg); // botun bu mesajdan cevap beklediği soru
    if (!acik) {
      const n = norm(text);
      const mentionsFirm = firms.some((f) => f.norm.length >= 3 && n.includes(f.norm));
      if (!RELEVANT.test(text) && !mentionsFirm) return;
    }
    const onceki = acik ? { mesaj: acik.mesaj, soru: acik.soru, islendi: !!acik.islendi } : null;
    const inputText = onceki ? `${onceki.mesaj ? `[önceki mesaj: ${onceki.mesaj}] ` : ''}[botun sorusu: ${onceki.soru}] ${text}` : text;

    let parsed;
    try {
      const r = await ai.parse(text, firms.map((f) => f.name), onceki);
      parsed = r.result;
      db.logAi({ chatId: msg.chat.id, messageId: msg.message_id, model: ai.model, ...r.usage, ok: true, result: parsed, inputText });
    } catch (e) {
      db.logAi({ chatId: msg.chat.id, messageId: msg.message_id, model: ai.model, ok: false, error: e.message, inputText });
      log('yapay_zeka_hatasi', { messageId: msg.message_id, hata: e.message });
      await reply(msg, '⚠️ Bu mesajı şu an işleyemedim (yapay zekâ cevap vermedi), KAYDEDİLMEDİ. Birazdan tekrar yazar mısınız?');
      return;
    }

    let rawText = text;
    if (acik) {
      const cevap = parsed.onceki_ile === true;
      // Soru kapanır: mesaj sorunun cevabıysa ya da soruyu soran kişi başka bir işe geçtiyse (eski bağlam sonraki mesajlara karışmasın).
      if (cevap || (acik.user_id != null && acik.user_id === msg.from?.id && parsed.tip !== 'ilgisiz')) db.closeQuestion(acik.id, msg.message_id);
      if (cevap && onceki.mesaj) rawText = `${onceki.mesaj}\n↳ ${text}`;
      log('soru_cevabi', { soruUid: acik.uid, messageId: msg.message_id, cevap, tip: parsed.tip });
    }

    if (parsed.tip === 'ilgisiz') return;
    if (parsed.tip === 'belirsiz' || (parsed.tip === 'kayit' && !parsed.islemler.length)) {
      const soru = parsed.soru || 'Tam anlayamadım. Firma ve tutarı yazar mısınız? Örnek: "Algida\'ya 3.000 TL ödedik"';
      const sent = await reply(msg, `🤔 ${soru}`);
      remember(msg, sent, { mesaj: rawText, soru, islendi: false });
      return;
    }
    if (parsed.tip === 'sorgu') {
      await reply(msg, answerQuery(parsed.sorgu));
      return;
    }
    if (parsed.tip === 'takvim') {
      await replySchedule(msg, parsed.takvim, rawText);
      return;
    }
    await record(msg, rawText, parsed.islemler);
  }

  // ---------------------------------------------------------------- botun soruları
  function openQuestionFor(msg) {
    const t = now().getTime();
    const ago = (ms) => new Date(t - ms).toISOString();
    return db.openQuestion(msg.chat.id, {
      replyTo: msg.reply_to_message?.message_id ?? null,
      replySince: ago(YANIT_SURESI_SAAT * 3600_000),
      userId: msg.from?.id ?? null,
      userSince: ago(SORU_SURESI_DK * 60_000),
      chatSince: ago(SABAH_SORUSU_SAAT * 3600_000),
    });
  }

  function remember(msg, sent, { mesaj, soru, islendi }) {
    const s = db.addQuestion({
      chatId: msg.chat.id, userId: msg.from?.id ?? null, messageId: msg.message_id,
      botMessageId: sent?.message_id ?? null, mesaj, soru, islendi,
    });
    log('soru_soruldu', { soruUid: s.uid, messageId: msg.message_id });
  }

  async function record(msg, text, ops) {
    const user = userName(msg.from);
    const lines = [];
    const warnings = [];
    const asks = [];
    db.tx(() => {
      // 1. geçiş: doğrula ve firmayı bul/oluştur
      const items = [];
      for (const op of ops) {
        const name = op.firma;
        const amount = toKurus(op.tutar);
        if (!name) {
          warnings.push('⚠️ Bir işlemde firma adı anlaşılmadı, kaydetmedim.');
          continue;
        }
        const zeroOk = op.tur === 'bakiye';
        if (!Number.isFinite(amount) || amount < 0 || amount > MAX_TL * 100 || (amount === 0 && !zeroOk)) {
          warnings.push(`⚠️ ${name}: tutar anlaşılmadı, kaydetmedim.`);
          continue;
        }
        if (!['alim', 'odeme', 'bakiye', 'borc_belirsiz'].includes(op.tur)) {
          warnings.push(`⚠️ ${name}: işlem türü anlaşılmadı, kaydetmedim.`);
          continue;
        }
        let firm = matchFirm(name, db.firms());
        let isNew = false;
        if (!firm) {
          firm = db.createFirm(displayName(name), user);
          isNew = true;
          db.audit('firma_olusturuldu', user, { firma: firm.name, uid: firm.uid });
        }
        items.push({ op, firm, isNew, amount });
      }
      const opsPerFirm = new Map();
      for (const it of items) opsPerFirm.set(it.firm.id, (opsPerFirm.get(it.firm.id) || 0) + 1);

      // 2. geçiş: kaydet
      const base = { chatId: msg.chat.id, messageId: msg.message_id, userId: msg.from?.id, userName: user, rawText: text };
      for (const { op, firm, isNew, amount } of items) {
        let kind = op.tur;
        if (kind === 'borc_belirsiz') {
          // Hiç hareketi olmayan firmada "ekle" ile "toplam" aynı sonucu verir; sormaya gerek yok.
          if (db.firmHasEntries(firm.id)) {
            const p = db.addPending({ ...base, firmId: firm.id, amountKurus: amount, note: op.aciklama });
            asks.push({ id: p.id, firm, amount, balance: db.balanceOf(firm.id) });
            continue;
          }
          kind = 'alim';
        }
        const before = db.balanceOf(firm.id);
        // Kayıtlı borcu olmayan firmaya tek başına gelen ödeme: mal parası aynı anda ödenmiş (peşin alım).
        // Alım + ödeme olarak yazılır, borç değişmez ("alacaklıyız" görünmesin).
        if (kind === 'odeme' && before <= 0 && opsPerFirm.get(firm.id) === 1) {
          const note = pesinNote(op.aciklama);
          const a = db.addEntry({ ...base, firmId: firm.id, kind: 'alim', amountKurus: amount, note, source: 'pesin' });
          const b = db.addEntry({ ...base, firmId: firm.id, kind: 'odeme', amountKurus: amount, note, source: 'pesin' });
          log('kayit', { no: [a.no, b.no], uid: [a.uid, b.uid], firmaUid: firm.uid, tur: 'pesin', kurus: amount });
          lines.push(`• #${a.no}+#${b.no} ${firm.name}${isNew ? ' 🆕' : ''} — peşin alım ${formatTL(amount)}${op.aciklama && note !== 'peşin' ? ` (${op.aciklama})` : ''}: kayıtlı borç yoktu, mal + ödeme olarak yazdım → ${afterWords(db.balanceOf(firm.id))}`);
          continue;
        }
        const e = db.addEntry({ ...base, firmId: firm.id, kind, amountKurus: amount, note: op.aciklama });
        const after = db.balanceOf(firm.id);
        log('kayit', { no: e.no, uid: e.uid, firmaUid: firm.uid, tur: kind, kurus: amount });
        lines.push(entryLine(e.no, firm.name, isNew, kind, amount, before, after, op.aciklama));
      }
      db.markProcessed(msg.chat.id, msg.message_id);
    });

    const parts = [];
    if (lines.length) parts.push(`✅ Kaydettim (${user}):\n${lines.join('\n')}`);
    if (warnings.length) parts.push(warnings.join('\n'));
    if (lines.length) parts.push('Yanlışsa: /geri (bu mesajdaki kayıtları siler) ya da /sil <no>');
    if (parts.length) await reply(msg, parts.join('\n\n'));

    for (const a of asks) {
      const plus = formatTL(a.balance + a.amount);
      await reply(msg,
        `❓ ${a.firm.name} için ${formatTL(a.amount)}: yeni borç mu eklendi, yoksa toplam borcumuz artık bu mu?\nŞu anki borç: ${formatTL(a.balance)}`,
        {
          buttons: [
            [
              { text: `➕ Ekle (${plus} olur)`, callback_data: `p:${a.id}:e` },
              { text: `🟰 Toplam ${formatTL(a.amount)}`, callback_data: `p:${a.id}:t` },
            ],
            [{ text: '✖️ Vazgeç', callback_data: `p:${a.id}:x` }],
          ],
        });
    }
  }

  // ---------------------------------------------------------------- geliş günleri ve sipariş/teslim/ödeme düzeni
  // Cevabı yazar; içinde soru/uyarı varsa (eksik düzen, anlaşılmayan gün) cevabı beklenen soru olarak saklar.
  async function replySchedule(msg, items, mesaj) {
    const r = applySchedule(msg, items);
    const sent = await reply(msg, r.text);
    if (r.soru) remember(msg, sent, { mesaj, soru: r.soru, islendi: r.islendi });
    return sent;
  }

  function applySchedule(msg, items) {
    const user = userName(msg.from);
    const lines = [];
    const missing = [];
    let applied = 0;
    db.tx(() => {
      for (const t of items) {
        if (!t.firma) continue;
        const teslim = t.teslim ?? null;
        const odeme = t.odeme ?? null;
        if (t.islem === 'yalniz_akis' && teslim === null && odeme === null) {
          lines.push(`⚠️ ${t.firma}: sipariş/teslim/ödeme düzeni anlaşılmadı.`);
          continue;
        }
        if ((t.islem === 'ayarla' || t.islem === 'ekle') && !t.gunler.length) {
          lines.push(`⚠️ ${t.firma}: hangi günler geldiği anlaşılmadı.`);
          continue;
        }
        let firm = matchFirm(t.firma, db.firms());
        let isNew = false;
        if (!firm) {
          if (t.islem === 'kaldir') { lines.push(`"${t.firma}" adında kayıtlı firma yok.`); continue; }
          firm = db.createFirm(displayName(t.firma), user);
          isNew = true;
          db.audit('firma_olusturuldu', user, { firma: firm.name, uid: firm.uid });
        }
        const eski = db.daysOf(firm.id);
        if (t.islem !== 'yalniz_akis') {
          const yeni = t.islem === 'kaldir' ? [] : t.islem === 'ekle' ? [...new Set([...eski, ...t.gunler])].sort() : t.gunler;
          db.setDays(firm.id, yeni);
          db.audit('gunler_degisti', user, { firmaUid: firm.uid, eski, yeni });
        }
        if (teslim !== null || odeme !== null) {
          const once = db.flowOf(firm.id);
          db.setFlow(firm.id, { teslim, odeme });
          db.audit('duzen_degisti', user, { firmaUid: firm.uid, once, sonra: db.flowOf(firm.id) });
        }
        applied++;
        const days = db.daysOf(firm.id);
        const fl = db.flowOf(firm.id);
        const flow = flowText(fl);
        if (t.islem === 'kaldir') lines.push(`📅 ${firm.name}: artık sabah listesinde yok`);
        else {
          lines.push(`📅 ${firm.name}${isNew ? ' 🆕' : ''}: ${days.length ? daysText(days) : 'geliş günü girilmedi'}${flow ? ' · ' + flow : ''}`);
          if (days.length && (fl.teslim == null || fl.odeme == null)) missing.push({ name: firm.name, ...fl });
        }
      }
    });
    if (missing.length) lines.push(`❓ ${missingFlowQuestion(missing[0])}`);
    if (!lines.length) {
      const s = '🤔 Hangi toptancının hangi gün geldiğini anlayamadım. Örnek: "Algida her salı ve cuma gelir"';
      return { text: s, soru: s, islendi: false };
    }
    const text = lines.join('\n');
    const soruVar = lines.some((l) => l.startsWith('❓') || l.startsWith('⚠️'));
    return { text, soru: soruVar ? text : '', islendi: applied > 0 };
  }

  function scheduleText() {
    const sch = db.schedule();
    if (!sch.length) return 'Henüz toptancı günü girilmedi. Örnek: "Algida her salı ve cuma gelir" yazın.';
    const lines = ['📅 Toptancıların sipariş günleri:'];
    for (let d = 1; d <= 7; d++) {
      const names = sch.filter((f) => f.days.includes(d)).map((f) => f.name);
      if (names.length) lines.push(`• ${GUN_ADLARI[d - 1]}: ${names.join(', ')}`);
    }
    lines.push('', '🔁 Düzenleri:');
    for (const f of sch) lines.push(`• ${f.name}: ${flowText(f) || 'düzen girilmedi (sipariş/teslim/ödeme)'}`);
    return lines.join('\n');
  }

  // Bugün her firma için ne olacağını hesaplar.
  function todayPlan(wd) {
    const plan = [];
    for (const f of db.schedule()) {
      const orderToday = f.days.includes(wd);
      const off = f.teslim;
      const deliveryToday = off !== null && off > 0 && f.days.some((d) => ((d - 1 + off) % 7) + 1 === wd);
      if (!orderToday && !deliveryToday) continue;
      const pay = (f.odeme === 'siparis' && orderToday) || (f.odeme === 'teslim' && ((off === 0 && orderToday) || deliveryToday));
      const parts = [];
      if (orderToday && off === 0) parts.push('sipariş + mal');
      else if (orderToday) parts.push('sipariş alacak');
      if (deliveryToday) parts.push('malı getirecek');
      if (pay) parts.push('ödeme alacak');
      const notes = [];
      if (orderToday && off > 0) notes.push(`mal ${off === 1 ? 'yarın' : off + ' gün sonra'}`);
      if (!pay && f.odeme === 'teslim' && orderToday && off > 0) notes.push('ödeme teslimde');
      if (!pay && f.odeme === 'siparis' && deliveryToday) notes.push('ödemesi siparişte yapıldı');
      plan.push({ ...f, pay, text: parts.join(', ') || 'gelecek', notes, unknown: off === null || f.odeme === null });
    }
    return plan;
  }

  // Sabah mesajı: { text, soru } — soru, bugün gelecek ve düzeni eksik ilk firma için sorulan cümle ('' = yok).
  function morning(date = now()) {
    const wd = istanbulWeekday(date);
    const title = new Intl.DateTimeFormat('tr-TR', { timeZone: 'Europe/Istanbul', day: 'numeric', month: 'long', weekday: 'long' }).format(date);
    const lines = [`☀️ Günaydın! ${title}`, '', '🚚 Bugün gelecek toptancılar:'];
    const plan = todayPlan(wd);
    let soru = '';
    if (plan.length) {
      let cash = 0;
      for (const p of plan) {
        const b = db.balanceOf(p.id);
        const debt = p.pay || p.unknown ? ` — ${balanceWords(b)}` : '';
        if (p.pay && b > 0) cash += b;
        lines.push(`• ${p.name}: ${p.text}${p.notes.length ? ` (${p.notes.join(', ')})` : ''}${debt}`);
      }
      if (plan.some((p) => p.pay)) lines.push('', `💰 Bugün ödeme alacaklara toplam borç: ${formatTL(cash)}`);
      const unknown = plan.filter((p) => p.unknown);
      if (unknown.length) {
        soru = missingFlowQuestion(unknown[0]);
        lines.push(`ℹ️ Düzeni eksik: ${unknown.map((p) => p.name).join(', ')}. ${soru}`);
      }
    } else if (!db.schedule().length) {
      lines.push('Henüz toptancı günü girilmedi. Örnek: "Algida her salı ve cuma gelir" yazın.');
    } else {
      lines.push('Bugün için kayıtlı toptancı yok.');
    }
    lines.push('', ...summaryLines('📒 Güncel borçlar:'));
    return { text: lines.join('\n'), soru };
  }

  const morningText = (date) => morning(date).text;

  // Zamanlayıcının gruba attığı sabah mesajı; içindeki soruya gruptan herkes cevap verebilir.
  async function sendMorning(chatId, date = now()) {
    const { text, soru } = morning(date);
    const sent = await tg.send(chatId, text);
    if (soru) {
      const s = db.addQuestion({ chatId, userId: null, botMessageId: sent?.message_id ?? null, mesaj: '', soru, islendi: true });
      log('soru_soruldu', { soruUid: s.uid, sabah: true });
    }
    return sent;
  }

  // ---------------------------------------------------------------- sorgu
  function answerQuery({ firmalar, tur }) {
    if (!firmalar.length) return summaryText();
    const firms = db.firms();
    const out = [];
    for (const name of firmalar) {
      const f = matchFirm(name, firms);
      if (!f) {
        out.push(`"${name}" adında kayıtlı firma yok.${firms.length ? ' Kayıtlı firmalar: ' + firms.map((x) => x.name).join(', ') : ''}`);
        continue;
      }
      out.push(tur === 'hareketler' ? historyText(f) : `${f.name}: ${balanceWords(db.balanceOf(f.id))}`);
    }
    return out.join('\n\n');
  }

  function summaryText() {
    return summaryLines(`📒 Borç durumu (${fmtDate(now().toISOString())})`).join('\n');
  }

  function summaryLines(header) {
    const all = db.balances().filter((f) => f.hasEntries);
    if (!all.length) return [header, 'Henüz hiç borç kaydı yok.'];
    const debts = all.filter((f) => f.balance > 0).sort((a, b) => b.balance - a.balance);
    const credits = all.filter((f) => f.balance < 0);
    const zero = all.filter((f) => f.balance === 0);
    const total = debts.reduce((s, f) => s + f.balance, 0);
    const lines = [header];
    for (const f of debts) lines.push(`• ${f.name}: ${formatTL(f.balance)}`);
    if (!debts.length) lines.push('Hiçbir firmaya borç yok ✅');
    lines.push('', `Toplam borç: ${formatTL(total)}`);
    if (credits.length) lines.push(`Fazla ödenen (alacaklıyız): ${credits.map((f) => `${f.name} ${formatTL(-f.balance)}`).join(', ')}`);
    if (zero.length) lines.push(`Borcu olmayan: ${zero.map((f) => f.name).join(', ')}`);
    return lines;
  }

  function historyText(f, limit = 10) {
    const rows = db.history(f.id, limit);
    const lines = [`📜 ${f.name} — son ${rows.length} hareket`];
    for (const r of rows) {
      const sign = r.kind === 'alim' ? `alım +${formatTL(r.amount_kurus)}`
        : r.kind === 'odeme' ? `ödeme −${formatTL(r.amount_kurus)}`
          : `toplam borç = ${formatTL(r.amount_kurus)}`;
      lines.push(`#${r.no} ${fmtDate(r.created_at)} · ${r.user_name || '?'} · ${sign}${r.note ? ` (${r.note})` : ''}`);
    }
    if (!rows.length) lines.push('Hareket yok.');
    lines.push(`Şu an: ${balanceWords(db.balanceOf(f.id))}`);
    return lines.join('\n');
  }

  // ---------------------------------------------------------------- komutlar
  async function handleCommand(msg, { name, args }) {
    const user = userName(msg.from);
    switch (name) {
      case 'start':
      case 'help':
      case 'yardim':
        return reply(msg, HELP);
      case 'kimlik':
        return reply(msg, `Bu sohbetin numarası: ${msg.chat.id}`);
      case 'ozet':
      case 'borclar':
        return reply(msg, summaryText());
      case 'firma': {
        if (!args) return reply(msg, 'Kullanım: /firma Algida');
        const f = matchFirm(args, db.firms());
        return reply(msg, f ? historyText(f, 15) : `"${args}" adında kayıtlı firma yok.`);
      }
      case 'sil': {
        const no = Number(String(args).replace(/^#/, ''));
        if (!Number.isInteger(no) || no <= 0) return reply(msg, 'Kullanım: /sil 12');
        const e = db.entry(no);
        if (!e || e.chat_id !== msg.chat.id) return reply(msg, `#${no} numaralı kayıt bulunamadı.`);
        if (e.deleted_at) return reply(msg, `#${no} zaten silinmiş.`);
        // Peşin alım iki kayıttır (alım + ödeme); biri silinirse diğeri de silinir, borç bozulmasın.
        const rows = e.source === 'pesin' ? db.pesinPair(e) : [e];
        db.tx(() => {
          for (const r of rows) {
            db.deleteEntry(r.no, user);
            db.audit('kayit_silindi', user, { no: r.no, uid: r.uid });
          }
        });
        log('kayit_silindi', { nolar: rows.map((r) => r.no) });
        return reply(msg, `🗑 Silindi: ${rows.map(entrySummary).join(' + ')}\n${e.firm_name}: ${balanceWords(db.balanceOf(e.firm_id))}`);
      }
      case 'geri': {
        const rows = db.lastEntriesOfUser(msg.chat.id, msg.from?.id);
        if (!rows.length) return reply(msg, 'Silinecek kaydınız yok.');
        db.tx(() => {
          for (const e of rows) {
            db.deleteEntry(e.no, user);
            db.audit('kayit_silindi', user, { no: e.no, uid: e.uid, komut: 'geri' });
          }
        });
        log('geri_alindi', { nolar: rows.map((e) => e.no) });
        const firmIds = [...new Set(rows.map((e) => e.firm_id))];
        const after = firmIds.map((id) => `${db.firmById(id).name}: ${balanceWords(db.balanceOf(id))}`);
        return reply(msg, `↩️ Geri alındı:\n${rows.map((e) => '• ' + entrySummary(e)).join('\n')}\n\n${after.join('\n')}`);
      }
      case 'adlandir': {
        const [a, b] = splitArrow(args);
        if (!a || !b) return reply(msg, 'Kullanım: /adlandir Eski ad > Yeni ad');
        const firms = db.firms();
        const f = matchFirm(a, firms);
        if (!f) return reply(msg, `"${a}" adında kayıtlı firma yok.`);
        const clash = firms.find((x) => x.id !== f.id && x.norm === norm(b));
        if (clash) return reply(msg, `"${clash.name}" zaten kayıtlı. İkisini birleştirmek için: /birlestir ${f.name} > ${clash.name}`);
        const newName = displayName(b);
        db.tx(() => {
          db.renameFirm(f.id, newName);
          db.audit('firma_adlandirildi', user, { uid: f.uid, eski: f.name, yeni: newName });
        });
        return reply(msg, `✏️ "${f.name}" artık "${newName}".`);
      }
      case 'birlestir': {
        const [a, b] = splitArrow(args);
        if (!a || !b) return reply(msg, 'Kullanım: /birlestir Yanlış ad > Doğru ad');
        const firms = db.firms();
        const from = matchFirm(a, firms);
        const to = matchFirm(b, firms);
        if (!from) return reply(msg, `"${a}" adında kayıtlı firma yok.`);
        if (!to) return reply(msg, `"${b}" adında kayıtlı firma yok.`);
        if (from.id === to.id) return reply(msg, 'İkisi zaten aynı firma.');
        db.tx(() => {
          db.mergeFirms(from.id, to.id);
          db.audit('firma_birlestirildi', user, { kaynak: from.uid, kaynakAd: from.name, hedef: to.uid, hedefAd: to.name });
        });
        return reply(msg, `🔗 "${from.name}" kayıtları "${to.name}" altına taşındı.\n${to.name}: ${balanceWords(db.balanceOf(to.id))}`);
      }
      case 'gunler':
        return reply(msg, scheduleText());
      case 'sabah': {
        const { text, soru } = morning();
        const sent = await reply(msg, text);
        if (soru) remember(msg, sent, { mesaj: '', soru, islendi: true });
        return sent;
      }
      case 'gun': {
        const words = args.split(/\s+/).filter(Boolean);
        const days = [];
        let clear = false;
        while (words.length) {
          const two = words.length >= 2 ? norm(words.slice(-2).join('')) : '';
          if (two === 'haftaici' || two === 'hergun') {
            days.unshift(...(two === 'hergun' ? [1, 2, 3, 4, 5, 6, 7] : [1, 2, 3, 4, 5]));
            words.splice(-2);
            continue;
          }
          const w = norm(words[words.length - 1]);
          const i = GUN_NORM.indexOf(w.replace(/(leri|lari|ları|leri)$/, ''));
          if (i >= 0) days.unshift(i + 1);
          else if (w === 'hergun') days.unshift(1, 2, 3, 4, 5, 6, 7);
          else if (w === 'haftaici') days.unshift(1, 2, 3, 4, 5);
          else if (w === 'yok' || w === 'sil') clear = true;
          else break;
          words.pop();
        }
        const name = words.join(' ');
        if (!name || (!days.length && !clear)) return reply(msg, 'Kullanım: /gun Algida salı cuma  (silmek için: /gun Algida yok)');
        return replySchedule(msg, [{ firma: name, gunler: [...new Set(days)].sort(), islem: clear ? 'kaldir' : 'ayarla' }], String(msg.text || ''));
      }
      case 'maliyet': {
        const d = now();
        const monthStart = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
        const c = db.aiCostSince(monthStart);
        return reply(msg, `Bu ay yapay zekâ: ${c.n} mesaj, yaklaşık ${c.cost.toFixed(4)} $`);
      }
      default:
        return undefined; // bilinmeyen komut: sessiz kal
    }
  }

  // ---------------------------------------------------------------- düzenleme / düğme / üyelik
  async function handleEdit(msg) {
    if (!allowed(msg.chat?.id)) return;
    const rows = db.entriesOfMessage(msg.chat.id, msg.message_id);
    if (!rows.length) return;
    await reply(msg, `✏️ Bu mesaj düzenlendi ama kayıtlar (${rows.map((r) => '#' + r.no).join(', ')}) eski hâliyle duruyor. Değiştirmek için /geri ya da /sil ile silip yeniden yazın.`);
  }

  async function handleCallback(cq) {
    const chatId = cq.message?.chat?.id;
    const m = /^p:(\d+):([etx])$/.exec(cq.data || '');
    if (!allowed(chatId) || !m) return tg.answerCallback(cq.id);
    const id = Number(m[1]);
    const choice = m[2];
    const p = db.pending(id);
    if (!p || p.chat_id !== chatId) return tg.answerCallback(cq.id, 'Bu soru bulunamadı.');
    if (p.resolved_at) return tg.answerCallback(cq.id, 'Bu soru zaten cevaplandı.');
    const user = userName(cq.from);
    const firm = db.firmById(p.firm_id);
    let text;
    db.tx(() => {
      if (choice === 'x') {
        db.resolvePending(id, 'iptal', user, null);
        text = `✖️ Vazgeçildi (${user}): ${firm.name} ${formatTL(p.amount_kurus)} kaydedilmedi.`;
        return;
      }
      const kind = choice === 'e' ? 'alim' : 'bakiye';
      const before = db.balanceOf(firm.id);
      const e = db.addEntry({
        firmId: firm.id, kind, amountKurus: p.amount_kurus, note: p.note, chatId, messageId: p.message_id,
        userId: p.user_id, userName: p.user_name, rawText: p.raw_text, source: 'dugme',
      });
      db.resolvePending(id, kind, user, e.no);
      const after = db.balanceOf(firm.id);
      log('kayit', { no: e.no, uid: e.uid, firmaUid: firm.uid, tur: kind, kurus: p.amount_kurus, dugme: user });
      text = `✅ Kaydettim (${user} seçti):\n${entryLine(e.no, firm.name, false, kind, p.amount_kurus, before, after, p.note)}\n\nYanlışsa: /sil ${e.no}`;
    });
    await tg.answerCallback(cq.id, 'Tamam');
    try {
      await tg.edit(chatId, cq.message.message_id, text);
    } catch {
      await tg.send(chatId, text);
    }
  }

  async function handleMembership(upd) {
    const st = upd.new_chat_member?.status;
    const chat = upd.chat;
    log('bot_uyelik', { chatId: chat?.id, baslik: chat?.title || null, durum: st, yetkili: allowed(chat?.id) });
    if ((st === 'member' || st === 'administrator') && !allowed(chat?.id) && chat?.id) {
      await tg.send(chat.id, `Merhaba! Bu grup henüz yetkili değil. Kurulumu yapan kişiye şu numarayı verin: ${chat.id}`);
    }
  }

  return {
    handleUpdate,
    morningText,
    sendMorning,
    allowedChats,
    setUsername(u) { username = u; },
  };
}

// ---------------------------------------------------------------- yardımcılar
export function parseCommand(text, botUsername) {
  const m = /^\/([A-Za-zÇĞİÖŞÜçğıöşü_]+)(?:@(\w+))?(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return null;
  if (m[2] && botUsername && m[2].toLowerCase() !== botUsername.toLowerCase()) return false;
  return { name: norm(m[1]), args: (m[3] || '').trim() };
}

function splitArrow(s) {
  const i = String(s).indexOf('>');
  if (i < 0) return [null, null];
  return [s.slice(0, i).trim(), s.slice(i + 1).trim()];
}

export function userName(from) {
  if (!from) return '?';
  const n = [from.first_name, from.last_name].filter(Boolean).join(' ').trim();
  return n || from.username || String(from.id);
}

export function balanceWords(kurus) {
  if (kurus > 0) return `borç ${formatTL(kurus)}`;
  if (kurus < 0) return `borç yok, fazla ödeme ${formatTL(-kurus)} (alacaklıyız)`;
  return 'borç yok ✅';
}

function afterWords(kurus) {
  if (kurus > 0) return `kalan borç ${formatTL(kurus)}`;
  if (kurus < 0) return `fazla ödeme ${formatTL(-kurus)} (alacaklıyız)`;
  return 'borç kalmadı ✅';
}

export function entryLine(no, firm, isNew, kind, amount, before, after, note) {
  const tag = isNew ? ' 🆕' : '';
  const n = note ? ` (${note})` : '';
  if (kind === 'alim') return `• #${no} ${firm}${tag} — borç eklendi +${formatTL(amount)}${n} → toplam borç ${formatTL(after)}`;
  if (kind === 'odeme') return `• #${no} ${firm}${tag} — ödeme ${formatTL(amount)}${n} → ${afterWords(after)}`;
  return `• #${no} ${firm}${tag} — toplam borç ${formatTL(amount)} olarak güncellendi${n} (önceki: ${formatTL(before)})`;
}

function entrySummary(e) {
  const k = e.kind === 'alim' ? 'alım' : e.kind === 'odeme' ? 'ödeme' : 'toplam borç';
  return `#${e.no} ${e.firm_name} ${k} ${formatTL(e.amount_kurus)}`;
}
