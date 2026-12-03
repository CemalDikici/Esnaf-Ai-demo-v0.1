import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createBot } from '../src/bot.js';

const CHAT = -1001;
const OTHER = -2002;
const CEMAL = { id: 11, first_name: 'Cemal' };
const ORTAK = { id: 22, first_name: 'Ortak' };

let db, sent, edits, answers, aiQueue, aiCalls, bot, msgId;

function fakeTg() {
  return {
    async send(chatId, text, opts = {}) { sent.push({ chatId, text, ...opts }); return { message_id: 900 + sent.length }; },
    async edit(chatId, messageId, text) { edits.push({ chatId, messageId, text }); },
    async answerCallback(id, text) { answers.push({ id, text }); },
  };
}
function fakeAi() {
  return {
    model: 'test-model',
    async parse(text, firms, onceki = null) {
      aiCalls.push({ text, firms, onceki });
      const next = aiQueue.shift();
      if (next instanceof Error) throw next;
      if (!next) throw new Error('beklenmeyen yapay zekâ çağrısı: ' + text);
      return { result: next, usage: { input: 10, output: 5, reasoning: 0, cost: 0.0001 } };
    },
  };
}
const kayit = (...islemler) => ({ tip: 'kayit', islemler, sorgu: { firmalar: [], tur: 'bakiye' }, soru: '' });
const op = (tur, firma, tutar, aciklama = '') => ({ tur, firma, tutar, aciklama });
const sorgu = (firmalar, tur = 'bakiye') => ({ tip: 'sorgu', islemler: [], sorgu: { firmalar, tur }, takvim: [], soru: '' });

function msg(text, from = CEMAL, chat = CHAT) {
  return { message: { message_id: ++msgId, chat: { id: chat, type: 'supergroup' }, from, text } };
}
const last = () => sent[sent.length - 1].text;
const noQ = () => last().split('\n❓')[0]; // eksik düzen sorusu olmadan

beforeEach(() => {
  db = openDb(':memory:');
  sent = []; edits = []; answers = []; aiQueue = []; aiCalls = []; msgId = 0;
  bot = createBot({ db, tg: fakeTg(), ai: fakeAi(), cfg: { allowedChatIds: [CHAT], botUsername: 'BorcBot' } });
});

test('ödeme ve alım kaydı, bakiye doğru', async () => {
  aiQueue.push(kayit(op('alim', 'Algida', 5000)));
  await bot.handleUpdate(msg("Algida'dan 5000'lik mal aldık"));
  assert.match(last(), /#1 Algida 🆕 — borç eklendi \+5\.000 TL → toplam borç 5\.000 TL/);

  aiQueue.push(kayit(op('odeme', 'Algida', 3000, 'havale')));
  await bot.handleUpdate(msg('algidaya 3 bin ödedik havale', ORTAK));
  assert.match(last(), /Kaydettim \(Ortak\)/);
  assert.match(last(), /#2 Algida — ödeme 3\.000 TL \(havale\) → kalan borç 2\.000 TL/);
  assert.deepEqual(aiCalls[1].firms, ['Algida']);
});

test('bir mesajda iki işlem; ekli firma adı aynı firmaya bağlanır', async () => {
  aiQueue.push(kayit(op('alim', 'Pınar', 2000)));
  await bot.handleUpdate(msg('pınardan 2000 mal'));
  aiQueue.push(kayit(op('odeme', "pınar'a", 500), op('alim', 'Eti', 1250.5)));
  await bot.handleUpdate(msg("pınar'a 500 ödedik, etiden 1.250,50 mal"));
  assert.match(last(), /#2 Pınar — ödeme 500 TL → kalan borç 1\.500 TL/);
  assert.match(last(), /#3 Eti 🆕 — borç eklendi \+1\.250,50 TL/);
  assert.equal(db.firms().length, 2);
});

test('toplam borç (bakiye) eşitler, 0 kabul edilir', async () => {
  aiQueue.push(kayit(op('alim', 'Algida', 5000)));
  await bot.handleUpdate(msg('algida 5000 mal'));
  aiQueue.push(kayit(op('bakiye', 'Algida', 12000)));
  await bot.handleUpdate(msg('algidaya toplam borcumuz 12000'));
  assert.match(last(), /toplam borç 12\.000 TL olarak güncellendi \(önceki: 5\.000 TL\)/);
  aiQueue.push(kayit(op('bakiye', 'Algida', 0)));
  await bot.handleUpdate(msg('algidaya borcumuz kalmadı'));
  assert.match(last(), /toplam borç 0 TL olarak güncellendi/);
});

test('belirsiz borç: yeni firmada sormadan ekler', async () => {
  aiQueue.push(kayit(op('borc_belirsiz', 'Ülker', 4000)));
  await bot.handleUpdate(msg("ülker'e 4000 borç var"));
  assert.match(last(), /#1 Ülker 🆕 — borç eklendi \+4\.000 TL/);
  assert.equal(sent.at(-1).buttons, undefined);
});

test('belirsiz borç: kayıtlı firmada düğmeyle sorar; Ekle ve Toplam çalışır; ikinci basış etkisiz', async () => {
  aiQueue.push(kayit(op('alim', 'Algida', 9000)));
  await bot.handleUpdate(msg('algida 9000 mal'));
  aiQueue.push(kayit(op('borc_belirsiz', 'Algida', 5000)));
  await bot.handleUpdate(msg("algida'ya 5000 borç var"));
  const ask = sent.at(-1);
  assert.match(ask.text, /yeni borç mu eklendi, yoksa toplam borcumuz artık bu mu\?\nŞu anki borç: 9\.000 TL/);
  assert.equal(ask.buttons[0][0].text, '➕ Ekle (14.000 TL olur)');
  const [, , cbAdd] = ask.buttons[0][0].callback_data.split(':');
  assert.equal(cbAdd, 'e');

  const cb = (data, from = ORTAK) => ({ callback_query: { id: 'q' + data, from, data, message: { message_id: 77, chat: { id: CHAT } } } });
  await bot.handleUpdate(cb(ask.buttons[0][1].callback_data)); // Toplam
  assert.match(edits.at(-1).text, /Kaydettim \(Ortak seçti\)/);
  assert.match(edits.at(-1).text, /toplam borç 5\.000 TL olarak güncellendi \(önceki: 9\.000 TL\)/);
  assert.equal(db.balanceOf(db.firms()[0].id), 500000);

  await bot.handleUpdate(cb(ask.buttons[0][0].callback_data)); // ikinci basış
  assert.equal(answers.at(-1).text, 'Bu soru zaten cevaplandı.');
  assert.equal(db.balanceOf(db.firms()[0].id), 500000);

  aiQueue.push(kayit(op('borc_belirsiz', 'Algida', 1000)));
  await bot.handleUpdate(msg('algidaya 1000 borç var'));
  await bot.handleUpdate(cb(sent.at(-1).buttons[0][0].callback_data)); // Ekle
  assert.equal(db.balanceOf(db.firms()[0].id), 600000);

  aiQueue.push(kayit(op('borc_belirsiz', 'Algida', 7)));
  await bot.handleUpdate(msg('algidaya 7 borç var'));
  await bot.handleUpdate(cb(sent.at(-1).buttons[1][0].callback_data)); // Vazgeç
  assert.match(edits.at(-1).text, /Vazgeçildi/);
  assert.equal(db.balanceOf(db.firms()[0].id), 600000);
});

test('sorgu: tek firma, hepsi, hareketler, olmayan firma', async () => {
  aiQueue.push(kayit(op('alim', 'Algida', 9000), op('alim', 'Pınar', 2500), op('alim', 'Eti', 100)));
  await bot.handleUpdate(msg('ilk kayıtlar 9000 2500 100'));
  aiQueue.push(kayit(op('odeme', 'Eti', 300)));
  await bot.handleUpdate(msg('etiye 300 ödedik'));

  aiQueue.push(sorgu(['Algida']));
  await bot.handleUpdate(msg('algidaya ne kadar borcumuz var'));
  assert.equal(last(), 'Algida: borç 9.000 TL');

  aiQueue.push(sorgu([]));
  await bot.handleUpdate(msg('toplam borç ne kadar'));
  assert.match(last(), /• Algida: 9\.000 TL\n• Pınar: 2\.500 TL/);
  assert.match(last(), /Toplam borç: 11\.500 TL/);
  assert.match(last(), /Fazla ödenen \(alacaklıyız\): Eti 200 TL/);

  aiQueue.push(sorgu(['Eti'], 'hareketler'));
  await bot.handleUpdate(msg('eti hareketleri'));
  assert.match(last(), /📜 Eti — son 2 hareket/);
  assert.match(last(), /ödeme −300 TL/);

  aiQueue.push(sorgu(['Torku']));
  await bot.handleUpdate(msg('torkuya ne kadar borç var'));
  assert.match(last(), /"Torku" adında kayıtlı firma yok/);
});

test('ilgisiz sohbet yapay zekâya gitmez; ilgisiz cevapta sessiz kalır', async () => {
  await bot.handleUpdate(msg('günaydın, dükkanı açtım'));
  assert.equal(aiCalls.length, 0);
  assert.equal(sent.length, 0);
  aiQueue.push({ tip: 'ilgisiz', islemler: [], sorgu: { firmalar: [], tur: 'bakiye' }, soru: '' });
  await bot.handleUpdate(msg('maç 2-1 bitti'));
  assert.equal(aiCalls.length, 1);
  assert.equal(sent.length, 0);
});

test('kayıtlı firma adı geçen mesaj rakamsız da olsa yapay zekâya gider', async () => {
  aiQueue.push(kayit(op('alim', 'Algida', 10)));
  await bot.handleUpdate(msg('algida 10'));
  aiQueue.push({ tip: 'belirsiz', islemler: [], sorgu: { firmalar: [], tur: 'bakiye' }, soru: 'Algida için tutar nedir?' });
  await bot.handleUpdate(msg('algidacı geldi'));
  assert.equal(last(), '🤔 Algida için tutar nedir?');
});

test('geçersiz tutar kaydedilmez', async () => {
  aiQueue.push(kayit(op('odeme', 'Algida', 0), op('alim', 'Pınar', -5), op('alim', 'Eti', 1e12)));
  await bot.handleUpdate(msg('saçma tutarlar 0'));
  assert.equal(db.firms().length, 0);
  assert.match(last(), /Algida: tutar anlaşılmadı/);
  assert.doesNotMatch(last(), /Kaydettim/);
});

test('yapay zekâ hatası: kullanıcıya söylenir, kayıt yok, log var', async () => {
  aiQueue.push(new Error('OpenAI HTTP 503'));
  await bot.handleUpdate(msg('algidaya 3000 ödedik'));
  assert.match(last(), /KAYDEDİLMEDİ/);
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM entries').get().n, 0);
  assert.equal(db.raw.prepare('SELECT ok, error FROM ai_log').get().error, 'OpenAI HTTP 503');
});

test('/geri yalnız kendi son mesajını siler; /sil numarayla siler', async () => {
  aiQueue.push(kayit(op('alim', 'Algida', 1000), op('alim', 'Pınar', 200)));
  await bot.handleUpdate(msg('algida 1000 pınar 200'));
  aiQueue.push(kayit(op('alim', 'Algida', 50)));
  await bot.handleUpdate(msg('algida 50', ORTAK));

  await bot.handleUpdate(msg('/geri'));
  assert.match(last(), /↩️ Geri alındı:\n• #1 Algida alım 1\.000 TL\n• #2 Pınar alım 200 TL/);
  assert.match(last(), /Algida: borç 50 TL/);

  await bot.handleUpdate(msg('/sil 3'));
  assert.match(last(), /🗑 Silindi: #3 Algida alım 50 TL\nAlgida: borç yok ✅/);
  await bot.handleUpdate(msg('/sil 3'));
  assert.match(last(), /zaten silinmiş/);
  await bot.handleUpdate(msg('/sil 99'));
  assert.match(last(), /bulunamadı/);
  // silinen kayıt veritabanında iz olarak duruyor
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM entries WHERE deleted_at IS NOT NULL').get().n, 3);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = 'kayit_silindi'").get().n, 3);
});

test('/birlestir ve /adlandir', async () => {
  aiQueue.push(kayit(op('alim', 'Algida', 1000), op('alim', 'Algda', 500)));
  await bot.handleUpdate(msg('algida 1000 algda 500'));
  assert.equal(db.firms().length, 2); // yazım hatası ayrı firma oldu
  await bot.handleUpdate(msg('/adlandir Algda > algida'));
  assert.match(last(), /zaten kayıtlı.*\/birlestir Algda > Algida/s);
  await bot.handleUpdate(msg('/birlestir Algda > Algida'));
  assert.match(last(), /taşındı\.\nAlgida: borç 1\.500 TL/);
  assert.equal(db.firms().length, 1);
  await bot.handleUpdate(msg('/adlandir Algida > Algida Unilever'));
  assert.match(last(), /"Algida" artık "Algida Unilever"/);
  // ekli yazım ("Algidaa") yeni firma açmaz
  aiQueue.push(kayit(op('alim', 'Algida Unilevera', 1)));
  await bot.handleUpdate(msg('algida unilevera 1'));
  assert.equal(db.firms().length, 1);
});

test('/ozet ve /firma komutları yapay zekâsız çalışır', async () => {
  aiQueue.push(kayit(op('alim', 'Algida', 1000)));
  await bot.handleUpdate(msg('algida 1000'));
  await bot.handleUpdate(msg('/ozet@BorcBot'));
  assert.match(last(), /Toplam borç: 1\.000 TL/);
  await bot.handleUpdate(msg('/firma algidaya'));
  assert.match(last(), /📜 Algida/);
  await bot.handleUpdate(msg('/ozet@BaskaBot'));
  assert.equal(aiCalls.length, 1);
});

test('yetkisiz grup: yalnız /kimlik cevaplanır, kayıt yapılmaz', async () => {
  await bot.handleUpdate(msg('algidaya 3000 ödedik', CEMAL, OTHER));
  assert.equal(aiCalls.length, 0);
  assert.equal(sent.length, 0);
  await bot.handleUpdate(msg('/kimlik', CEMAL, OTHER));
  assert.equal(last(), 'Bu sohbetin numarası: -2002');
  const cb = { callback_query: { id: 'x', from: CEMAL, data: 'p:1:e', message: { message_id: 1, chat: { id: OTHER } } } };
  await bot.handleUpdate(cb);
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM entries').get().n, 0);
});

test('aynı mesaj iki kez gelirse bir kez işlenir', async () => {
  aiQueue.push(kayit(op('alim', 'Algida', 1000)));
  const m = msg('algida 1000');
  await bot.handleUpdate(m);
  await bot.handleUpdate(m);
  assert.equal(aiCalls.length, 1);
  assert.equal(db.balanceOf(db.firms()[0].id), 100000);
});

test('kayıtlı mesaj düzenlenince uyarır', async () => {
  aiQueue.push(kayit(op('alim', 'Algida', 1000)));
  const m = msg('algida 1000');
  await bot.handleUpdate(m);
  await bot.handleUpdate({ edited_message: { ...m.message, text: 'algida 2000' } });
  assert.match(last(), /düzenlendi ama kayıtlar \(#1\) eski hâliyle duruyor/);
});

test('bot başka bir gruba eklenince numarasını söyler', async () => {
  await bot.handleUpdate({ my_chat_member: { chat: { id: OTHER, title: 'X' }, new_chat_member: { status: 'member' } } });
  assert.match(last(), /-2002/);
});

// ---------------------------------------------------------------- geliş günleri ve sabah mesajı
const takvim = (...items) => ({ tip: 'takvim', islemler: [], sorgu: { firmalar: [], tur: 'bakiye' }, takvim: items, soru: '' });

test('takvim mesajı: ayarla, ekle, kaldır; /gunler listeler', async () => {
  aiQueue.push(kayit(op('alim', 'Algida', 9000)));
  await bot.handleUpdate(msg('algida 9000 mal'));
  aiQueue.push(takvim({ firma: 'Algida', gunler: [2, 5], islem: 'ayarla' }, { firma: 'Pınar', gunler: [4], islem: 'ayarla' }));
  await bot.handleUpdate(msg('algida her salı ve cuma gelir, pınar perşembe'));
  assert.equal(noQ(), '📅 Algida: Salı, Cuma\n📅 Pınar 🆕: Perşembe');
  aiQueue.push(takvim({ firma: 'Pınar', gunler: [6], islem: 'ekle' }));
  await bot.handleUpdate(msg('pınar cumartesi de gelir'));
  assert.equal(noQ(), '📅 Pınar: Perşembe, Cumartesi');
  await bot.handleUpdate(msg('/gunler'));
  assert.equal(noQ(), '📅 Toptancıların sipariş günleri:\n• Salı: Algida\n• Perşembe: Pınar\n• Cuma: Algida\n• Cumartesi: Pınar\n\n🔁 Düzenleri:\n• Algida: düzen girilmedi (sipariş/teslim/ödeme)\n• Pınar: düzen girilmedi (sipariş/teslim/ödeme)');
  aiQueue.push(takvim({ firma: 'Pınar', gunler: [], islem: 'kaldir' }));
  await bot.handleUpdate(msg('pınar artık gelmiyor'));
  assert.equal(noQ(), '📅 Pınar: artık sabah listesinde yok');
  aiQueue.push(takvim({ firma: 'Eti', gunler: [], islem: 'ayarla' }));
  await bot.handleUpdate(msg('eti gelir'));
  assert.match(last(), /Eti: hangi günler geldiği anlaşılmadı/);
});

test('/gun komutu yapay zekâsız çalışır', async () => {
  await bot.handleUpdate(msg('/gun Coca Cola salı cumaları'));
  assert.equal(noQ(), '📅 Coca Cola 🆕: Salı, Cuma');
  await bot.handleUpdate(msg('/gun coca cola hafta içi'));
  assert.equal(noQ(), '📅 Coca Cola: Pazartesi, Salı, Çarşamba, Perşembe, Cuma');
  await bot.handleUpdate(msg('/gun coca cola her gün'));
  assert.match(last(), /Pazartesi, Salı, Çarşamba, Perşembe, Cuma, Cumartesi, Pazar/);
  await bot.handleUpdate(msg('/gun Coca Cola yok'));
  assert.equal(noQ(), '📅 Coca Cola: artık sabah listesinde yok');
  await bot.handleUpdate(msg('/gun Algida'));
  assert.match(last(), /Kullanım/);
  assert.equal(aiCalls.length, 0);
});

test('dört düzen: sabah mesajı kimin ne yapacağını ve hazırlanacak parayı söyler', async () => {
  aiQueue.push(kayit(op('alim', 'Algida', 9000), op('alim', 'Pınar', 2500), op('alim', 'Eti', 400), op('alim', 'Ülker', 1000)));
  await bot.handleUpdate(msg('ilk 9000 2500 400 1000'));
  aiQueue.push(takvim(
    { firma: 'Algida', gunler: [1], islem: 'ayarla', teslim: 1, odeme: 'siparis' }, // A: siparişte öder, mal ertesi gün
    { firma: 'Pınar', gunler: [1], islem: 'ayarla', teslim: 1, odeme: 'teslim' }, // B: sipariş, ertesi gün mal + ödeme
    { firma: 'Eti', gunler: [2], islem: 'ayarla', teslim: 0, odeme: 'teslim' }, // C: hepsi aynı gün
    { firma: 'Ülker', gunler: [7], islem: 'ayarla', teslim: 2, odeme: 'teslim' }, // D: 2 gün sonra mal + ödeme (Pazar → Salı)
  ));
  await bot.handleUpdate(msg('düzenler: siparişler, teslim, ödeme'));
  assert.equal(last(), [
    '📅 Algida: Pazartesi · mal ertesi gün, ödeme siparişte',
    '📅 Pınar: Pazartesi · mal ertesi gün, ödeme teslimde',
    '📅 Eti: Salı · mal aynı gün, ödeme teslimde',
    '📅 Ülker: Pazar · mal 2 gün sonra, ödeme teslimde',
  ].join('\n'));
  await bot.handleUpdate(msg('/gun Torku salı')); // düzeni bilinmeyen

  // 8 Aralık 2026 Salı 08.00 İstanbul
  const sali = bot.morningText(new Date('2026-12-08T05:00:00Z'));
  assert.match(sali, /^☀️ Günaydın! 8 Aralık Salı\n/);
  assert.match(sali, new RegExp([
    '🚚 Bugün gelecek toptancılar:',
    '• Algida: malı getirecek \\(ödemesi siparişte yapıldı\\)',
    '• Eti: sipariş \\+ mal, ödeme alacak — borç 400 TL',
    '• Pınar: malı getirecek, ödeme alacak — borç 2\\.500 TL',
    '• Torku: sipariş alacak — borç yok ✅',
    '• Ülker: malı getirecek, ödeme alacak — borç 1\\.000 TL',
    '',
    '💰 Bugün ödeme alacaklara toplam borç: 3\\.900 TL',
    'ℹ️ Düzeni eksik: Torku\\.',
  ].join('\n')));
  assert.match(sali, /📒 Güncel borçlar:\n• Algida: 9\.000 TL/);

  // 7 Aralık 2026 Pazartesi
  const pzt = bot.morningText(new Date('2026-12-07T05:00:00Z'));
  assert.match(pzt, new RegExp([
    '🚚 Bugün gelecek toptancılar:',
    '• Algida: sipariş alacak, ödeme alacak \\(mal yarın\\) — borç 9\\.000 TL',
    '• Pınar: sipariş alacak \\(mal yarın, ödeme teslimde\\)',
    '',
    '💰 Bugün ödeme alacaklara toplam borç: 9\\.000 TL',
  ].join('\n')));
  assert.doesNotMatch(pzt.split('📒')[0], /Ülker|Eti:|Düzeni eksik/);

  // Çarşamba: kimse yok
  assert.match(bot.morningText(new Date('2026-12-09T05:00:00Z')), /Bugün için kayıtlı toptancı yok\./);

  // yalnız düzen değiştirme, günler aynı kalır
  aiQueue.push(takvim({ firma: 'Pınar', gunler: [], islem: 'yalniz_akis', teslim: null, odeme: 'siparis' }));
  await bot.handleUpdate(msg('pınar artık siparişte peşin alıyor'));
  assert.equal(noQ(), '📅 Pınar: Pazartesi · mal ertesi gün, ödeme siparişte');
});

test('sabah mesajı: hiç gün girilmemişse nasıl girileceğini söyler', async () => {
  const t = bot.morningText(new Date('2026-12-08T05:00:00Z'));
  assert.match(t, /Henüz toptancı günü girilmedi/);
  assert.match(t, /Henüz hiç borç kaydı yok/);
});

test('birleştirmede geliş günleri de taşınır', async () => {
  await bot.handleUpdate(msg('/gun Algda salı'));
  await bot.handleUpdate(msg('/gun Algida cuma'));
  await bot.handleUpdate(msg('/birlestir Algda > Algida'));
  await bot.handleUpdate(msg('/gunler'));
  assert.match(last(), /^📅 Toptancıların sipariş günleri:\n• Salı: Algida\n• Cuma: Algida\n/);
});

test('grup süper gruba dönüşünce yeni numara kendiliğinden yetkili olur', async () => {
  const NEW = -1009999;
  await bot.handleUpdate({ message: { message_id: 500, chat: { id: CHAT, type: 'group' }, migrate_to_chat_id: NEW } });
  await bot.handleUpdate({ message: { message_id: 1, chat: { id: NEW, type: 'supergroup' }, migrate_from_chat_id: CHAT } });
  assert.deepEqual(bot.allowedChats(), [CHAT, NEW]);
  aiQueue.push(kayit(op('alim', 'Algida', 1000)));
  await bot.handleUpdate(msg('algida 1000', CEMAL, NEW));
  assert.match(last(), /Kaydettim/);
  // yetkisiz bir grubun taşınması yetki vermez
  await bot.handleUpdate({ message: { message_id: 2, chat: { id: OTHER, type: 'group' }, migrate_to_chat_id: -1008888 } });
  assert.deepEqual(bot.allowedChats(), [CHAT, NEW]);
});


// ---------------------------------------------------------------- peşin alım, eksik düzen sorusu, mesaj kaydı
test('borcu olmayan firmaya tek ödeme: peşin alım (mal + ödeme), borç değişmez; /sil ikisini birden siler', async () => {
  aiQueue.push(kayit(op('odeme', 'Haribo', 1500)));
  await bot.handleUpdate(msg("Haribo'ya 1500 ödedik"));
  assert.match(last(), /• #1\+#2 Haribo 🆕 — peşin alım 1\.500 TL: kayıtlı borç yoktu, mal \+ ödeme olarak yazdım → borç kalmadı ✅/);
  const h = db.firms()[0];
  assert.equal(db.balanceOf(h.id), 0);
  await bot.handleUpdate(msg('/firma haribo'));
  assert.match(last(), /#1 .* alım \+1\.500 TL \(peşin\)\n#2 .* ödeme −1\.500 TL \(peşin\)/);
  await bot.handleUpdate(msg('/sil 2'));
  assert.match(last(), /🗑 Silindi: #1 Haribo alım 1\.500 TL \+ #2 Haribo ödeme 1\.500 TL\nHaribo: borç yok ✅/);
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM entries WHERE deleted_at IS NULL').get().n, 0);
});

test('peşin ödemede açıklama korunur', async () => {
  aiQueue.push(kayit(op('odeme', 'Doritos', 2000, 'havale')));
  await bot.handleUpdate(msg("doritos'a 2000 havale"));
  assert.match(last(), /peşin alım 2\.000 TL \(havale\)/);
  assert.equal(db.raw.prepare("SELECT note FROM entries WHERE no = 1").get().note, 'peşin, havale');
});

test('borç varken ödeme normal; aynı mesajda alım + ödeme peşine çevrilmez; ödeme + kalan borç doğru', async () => {
  aiQueue.push(kayit(op('alim', 'Algida', 5000)));
  await bot.handleUpdate(msg('algida 5000 mal'));
  aiQueue.push(kayit(op('odeme', 'Algida', 2000)));
  await bot.handleUpdate(msg('algidaya 2000 ödedik'));
  assert.match(last(), /#2 Algida — ödeme 2\.000 TL → kalan borç 3\.000 TL/);

  aiQueue.push(kayit(op('alim', 'Şölen', 2500), op('odeme', 'Şölen', 2500)));
  await bot.handleUpdate(msg('şölen 2500 mal bıraktı parasını verdik'));
  assert.match(last(), /Şölen 🆕 — borç eklendi \+2\.500 TL → toplam borç 2\.500 TL\n• #\d+ Şölen — ödeme 2\.500 TL → borç kalmadı ✅/);

  aiQueue.push(kayit(op('odeme', 'Pınar', 2000), op('bakiye', 'Pınar', 4000)));
  await bot.handleUpdate(msg('pınara 2 bin ödedik kalan borç 4 bin'));
  const p = db.firms().find((f) => f.name === 'Pınar');
  assert.equal(db.balanceOf(p.id), 400000);
  assert.doesNotMatch(last(), /peşin/);
});

test('takvimde eksik düzen varsa yalnız eksik parçayı sorar', async () => {
  aiQueue.push(takvim({ firma: 'Doritos', gunler: [4], islem: 'ayarla', teslim: null, odeme: 'siparis' }));
  await bot.handleUpdate(msg('doritos perşembe gelir siparişte parayı alır'));
  assert.equal(last(), '📅 Doritos 🆕: Perşembe · ödeme siparişte\n❓ Doritos malı aynı gün mü, ertesi gün mü getiriyor? Örnek: "Doritos malı ertesi gün getirir"');
  aiQueue.push(takvim({ firma: 'Doritos', gunler: [], islem: 'yalniz_akis', teslim: 1, odeme: null }));
  await bot.handleUpdate(msg('doritos malı ertesi gün getirir'));
  assert.equal(last(), '📅 Doritos: Perşembe · mal ertesi gün, ödeme siparişte');
  await bot.handleUpdate(msg('/gun Torku cuma'));
  assert.match(last(), /❓ Torku malı kaç gün sonra getiriyor, parayı ne zaman alıyor\?/);
  // 4 Aralık 2026 Cuma: sabah mesajında da eksik parça sorulur
  assert.match(bot.morningText(new Date('2026-12-04T05:00:00Z')), /ℹ️ Düzeni eksik: Torku\. Torku malı kaç gün sonra getiriyor/);
});

test('yapay zekâ kaydında mesaj metni saklanır', async () => {
  aiQueue.push(kayit(op('alim', 'Algida', 10)));
  await bot.handleUpdate(msg('algida 10 liralık mal'));
  assert.equal(db.raw.prepare('SELECT input_text FROM ai_log').get().input_text, 'algida 10 liralık mal');
});

// ---------------------------------------------------------------- botun sorusuna cevap
const belirsiz = (soru) => ({ tip: 'belirsiz', islemler: [], sorgu: { firmalar: [], tur: 'bakiye' }, takvim: [], soru });
const ILGISIZ = { tip: 'ilgisiz', islemler: [], sorgu: { firmalar: [], tur: 'bakiye' }, takvim: [], soru: '' };
const cevap = (r) => ({ ...r, onceki_ile: true }); // yapay zekâ: "mesaj soruya cevap, önceki mesajla birlikte yorumladım"
const yanit = (text, from, replyTo) => {
  const m = msg(text, from);
  m.message.reply_to_message = { message_id: replyTo, from: { id: 999, is_bot: true } };
  return m;
};
const BELLI = 'belli perşembe geliyor siparişi yazıyor cumartesi günü malı indirip ödemeyi alıyor';

// Saati elle ilerletilen bot (süre testleri için)
function saatli(baslangic) {
  let t = Date.parse(baslangic);
  const clock = () => new Date(t);
  db = openDb(':memory:', { now: clock });
  bot = createBot({ db, tg: fakeTg(), ai: fakeAi(), cfg: { allowedChatIds: [CHAT], botUsername: 'BorcBot' }, now: clock });
  return (dk) => { t += dk * 60_000; };
}

test('botun sorusuna kısa cevap ("belli") süzgece takılmaz, önceki mesajla birlikte yorumlanır', async () => {
  aiQueue.push(belirsiz('Hangi firma için not alayım?'));
  await bot.handleUpdate(msg(BELLI));
  assert.equal(last(), '🤔 Hangi firma için not alayım?');

  aiQueue.push(cevap(takvim({ firma: 'Belli', gunler: [4], islem: 'ayarla', teslim: 2, odeme: 'teslim' })));
  await bot.handleUpdate(msg('belli'));
  assert.deepEqual(aiCalls[1].onceki, { mesaj: BELLI, soru: 'Hangi firma için not alayım?', islendi: false });
  assert.equal(last(), '📅 Belli 🆕: Perşembe · mal 2 gün sonra, ödeme teslimde');
  assert.equal(db.raw.prepare('SELECT input_text FROM ai_log ORDER BY id DESC').get().input_text,
    `[önceki mesaj: ${BELLI}] [botun sorusu: Hangi firma için not alayım?] belli`);

  // soru kapandı: sıradan sohbet yine yapay zekâya gitmez
  await bot.handleUpdate(msg('tamam'));
  assert.equal(aiCalls.length, 2);
  // 5 Aralık Cumartesi sabahı: Belli malı getirip parayı alacak
  assert.match(bot.morningText(new Date('2026-12-05T05:00:00Z')), /• Belli: malı getirecek, ödeme alacak — borç yok ✅/);
});

test('Telegram\'da soruya "Yanıtla" ile başkası cevap verse de bağlanır; kayıtta önceki mesaj da saklanır', async () => {
  aiQueue.push(kayit(op('alim', 'Algida', 9000)));
  await bot.handleUpdate(msg('algida 9000 mal'));
  aiQueue.push(belirsiz("Algida'ya ne kadar ödediniz?"));
  await bot.handleUpdate(msg('algidaya ödeme yaptık'));
  const soruNo = 900 + sent.length; // sahte Telegram'ın soru mesajına verdiği numara

  aiQueue.push(cevap(kayit(op('odeme', 'Algida', 3000))));
  await bot.handleUpdate(yanit('3 bin', ORTAK, soruNo));
  assert.equal(aiCalls[2].onceki.soru, "Algida'ya ne kadar ödediniz?");
  assert.match(last(), /Kaydettim \(Ortak\):\n• #2 Algida — ödeme 3\.000 TL → kalan borç 6\.000 TL/);
  assert.equal(db.raw.prepare('SELECT raw_text FROM entries WHERE no = 2').get().raw_text, 'algidaya ödeme yaptık\n↳ 3 bin');
  // soru kapandı: aynı soruya ikinci yanıt bağlanmaz
  await bot.handleUpdate(yanit('tamam', ORTAK, soruNo));
  assert.equal(aiCalls.length, 3);
});

test('soru yalnız sorulan kişinin mesajına bağlanır; 15 dakika sonra süzgeç yine çalışır', async () => {
  const ileri = saatli('2026-12-03T09:00:00Z');
  aiQueue.push(belirsiz('Hangi firma için not alayım?'));
  await bot.handleUpdate(msg('perşembe geliyor siparişi yazıyor'));
  await bot.handleUpdate(msg('tamam', ORTAK)); // başkasının sohbeti
  assert.equal(aiCalls.length, 1);
  ileri(16);
  await bot.handleUpdate(msg('belli')); // süre geçti
  assert.equal(aiCalls.length, 1);
});

test('cevap olmayan sohbet soruyu kapatmaz; soran kişi başka işe geçince soru kapanır', async () => {
  aiQueue.push(belirsiz('Hangi firma için not alayım?'));
  await bot.handleUpdate(msg('perşembe geliyor siparişi yazıyor'));
  aiQueue.push(ILGISIZ);
  await bot.handleUpdate(msg('bir dakika'));
  assert.equal(sent.length, 1); // sessiz kaldı
  aiQueue.push(kayit(op('alim', 'Pınar', 2000))); // soruyla ilgisiz, kendi başına tam kayıt
  await bot.handleUpdate(msg('pınardan 2000 mal aldık'));
  assert.ok(aiCalls[2].onceki);
  assert.equal(db.raw.prepare('SELECT raw_text FROM entries').get().raw_text, 'pınardan 2000 mal aldık');
  await bot.handleUpdate(msg('tamam'));
  assert.equal(aiCalls.length, 3);
});

test('eksik düzen sorusuna "ertesi gün" cevabı firmaya bağlanır', async () => {
  aiQueue.push(takvim({ firma: 'Doritos', gunler: [4], islem: 'ayarla', teslim: null, odeme: 'siparis' }));
  await bot.handleUpdate(msg('doritos perşembe gelir siparişte parayı alır'));
  aiQueue.push(cevap(takvim({ firma: 'Doritos', gunler: [], islem: 'yalniz_akis', teslim: 1, odeme: null })));
  await bot.handleUpdate(msg('ertesi gün'));
  assert.equal(aiCalls[1].onceki.islendi, true);
  assert.match(aiCalls[1].onceki.soru, /❓ Doritos malı aynı gün mü, ertesi gün mü getiriyor\?/);
  assert.equal(last(), '📅 Doritos: Perşembe · mal ertesi gün, ödeme siparişte');
});

test('sabah mesajındaki eksik düzen sorusuna gruptan herkes 3 saat içinde cevap verebilir', async () => {
  const ileri = saatli('2026-12-10T04:30:00Z'); // 10 Aralık Perşembe 07.30
  await bot.handleUpdate(msg('/gun Doritos perşembe'));
  ileri(30); // 08.00 — Cemal'e sorulan sorunun süresi doldu
  await bot.sendMorning(CHAT);
  assert.match(last(), /ℹ️ Düzeni eksik: Doritos\. Doritos malı kaç gün sonra getiriyor/);
  ileri(60);
  aiQueue.push(cevap(takvim({ firma: 'Doritos', gunler: [], islem: 'yalniz_akis', teslim: 1, odeme: 'teslim' })));
  await bot.handleUpdate(msg('ertesi gün getiriyor parayı teslimde alıyor', ORTAK));
  assert.deepEqual(aiCalls[0].onceki, {
    mesaj: '', islendi: true,
    soru: 'Doritos malı kaç gün sonra getiriyor, parayı ne zaman alıyor? Örnek: "Doritos siparişi yazıp ertesi gün getirir, parayı teslimde alır"',
  });
  assert.equal(last(), '📅 Doritos: Perşembe · mal ertesi gün, ödeme teslimde');
  await bot.handleUpdate(msg('tamam', ORTAK)); // soru kapandı
  assert.equal(aiCalls.length, 1);
});
