import { test } from 'node:test';
import assert from 'node:assert/strict';
import { norm, matchFirm, displayName } from '../src/text.js';
import { toKurus, formatTL } from '../src/money.js';
import { computeBalance } from '../src/db.js';
import { parseCommand } from '../src/bot.js';
import { splitText } from '../src/telegram.js';
import { validate, createAi, buildUserPrompt } from '../src/ai.js';

test('norm: Türkçe harfler ve işaretler', () => {
  assert.equal(norm("Pınar'dan"), 'pinardan');
  assert.equal(norm('ŞÖLEN Çikolata'), 'solencikolata');
  assert.equal(norm('İçim'), 'icim');
  assert.equal(norm('ALGIDA'), 'algida');
});

test('matchFirm: birebir, ekli yazım, yanlış eşleşme yok', () => {
  const firms = [
    { id: 1, name: 'Algida', norm: 'algida' },
    { id: 2, name: 'Pınar', norm: 'pinar' },
    { id: 3, name: 'Pınar Süt', norm: 'pinarsut' },
    { id: 4, name: 'Eti', norm: 'eti' },
  ];
  assert.equal(matchFirm('algida', firms).id, 1);
  assert.equal(matchFirm("Algida'ya", firms).id, 1);
  assert.equal(matchFirm('algidadan', firms).id, 1);
  assert.equal(matchFirm("pınar'a", firms).id, 2);
  assert.equal(matchFirm('pınar süte', firms).id, 3);
  assert.equal(matchFirm('Pınar Et', firms), null); // "Pınar" + "et" eki değil
  assert.equal(matchFirm('etiye', firms).id, 4);
  assert.equal(matchFirm('Ülker', firms), null);
  assert.equal(matchFirm('', firms), null);
});

test('displayName', () => {
  assert.equal(displayName('  ülker   bisküvi '), 'Ülker bisküvi');
  assert.equal(displayName('içim'), 'İçim');
});

test('para: kuruş ve biçim', () => {
  assert.equal(toKurus(2500), 250000);
  assert.equal(toKurus(1250.5), 125050);
  assert.equal(toKurus(0.1 + 0.2), 30);
  assert.equal(formatTL(250000), '2.500 TL');
  assert.equal(formatTL(125050), '1.250,50 TL');
  assert.equal(formatTL(150000000), '1.500.000 TL');
  assert.equal(formatTL(-5000), '-50 TL');
  assert.equal(formatTL(0), '0 TL');
});

test('bakiye: alım/ödeme/toplam sırası', () => {
  assert.equal(computeBalance([
    { kind: 'alim', amount_kurus: 500 },
    { kind: 'odeme', amount_kurus: 200 },
    { kind: 'bakiye', amount_kurus: 1000 },
    { kind: 'alim', amount_kurus: 50 },
  ]), 1050);
  assert.equal(computeBalance([]), 0);
  assert.equal(computeBalance([{ kind: 'odeme', amount_kurus: 300 }]), -300);
});

test('parseCommand', () => {
  assert.deepEqual(parseCommand('/ozet', 'BorcBot'), { name: 'ozet', args: '' });
  assert.deepEqual(parseCommand('/ozet@BorcBot', 'BorcBot'), { name: 'ozet', args: '' });
  assert.equal(parseCommand('/ozet@BaskaBot', 'BorcBot'), false);
  assert.deepEqual(parseCommand('/sil 12', 'B'), { name: 'sil', args: '12' });
  assert.deepEqual(parseCommand('/yardım', 'B'), { name: 'yardim', args: '' });
  assert.deepEqual(parseCommand('/birlestir Algidaa > Algida', 'B'), { name: 'birlestir', args: 'Algidaa > Algida' });
  assert.equal(parseCommand('algidaya 3000', 'B'), null);
});

test('splitText uzun mesajı böler', () => {
  const long = Array.from({ length: 500 }, (_, i) => `satır ${i} ${'x'.repeat(20)}`).join('\n');
  const parts = splitText(long, 4000);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length <= 4000));
  assert.equal(parts.join('\n'), long);
});

test('validate: bozuk cevabı reddeder, eksikleri tamamlar', () => {
  assert.throws(() => validate({ tip: 'x' }));
  const v = validate({ tip: 'kayit', islemler: [{ tur: 'odeme', firma: ' Algida ', tutar: '3000', aciklama: null }] });
  assert.equal(v.islemler[0].firma, 'Algida');
  assert.equal(v.islemler[0].tutar, 3000);
  assert.deepEqual(v.sorgu, { firmalar: [], tur: 'bakiye' });
  const w = validate({ tip: 'kayit', islemler: [
    { tur: 'alim', firma: 'Eti', tutar: 1, aciklama: 'Fatura geldi' },
    { tur: 'bakiye', firma: 'Eti', tutar: 1, aciklama: 'güncel bakiye' },
    { tur: 'odeme', firma: 'Eti', tutar: 1, aciklama: 'havale' },
  ] });
  assert.deepEqual(w.islemler.map((i) => i.aciklama), ['', '', 'havale']);
});

test('ai: Responses API cevabını okur, maliyeti hesaplar, 500 hatasını tekrar dener', async () => {
  let calls = 0;
  const body = {
    status: 'completed',
    output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ tip: 'ilgisiz', islemler: [], sorgu: { firmalar: [], tur: 'bakiye' }, soru: '' }) }] }],
    usage: { input_tokens: 1000, output_tokens: 100, output_tokens_details: { reasoning_tokens: 40 } },
  };
  const fetchImpl = async (url, opts) => {
    calls++;
    const sent = JSON.parse(opts.body);
    assert.equal(sent.text.format.type, 'json_schema');
    assert.equal(sent.reasoning.effort, 'low');
    if (calls === 1) return { ok: false, status: 500, json: async () => ({ error: { message: 'x' } }) };
    return { ok: true, status: 200, json: async () => body };
  };
  const ai = createAi({ apiKey: 'k', model: 'm', reasoning: 'low', priceInPer1M: 0.75, priceOutPer1M: 4.5, fetchImpl, sleep: async () => {} });
  const r = await ai.parse('merhaba', []);
  assert.equal(calls, 2);
  assert.equal(r.result.tip, 'ilgisiz');
  assert.equal(r.usage.cost, 0.0012);
  assert.equal(r.usage.reasoning, 40);
});

test('ai: 400 hatasını tekrar denemez', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: false, status: 400, json: async () => ({ error: { message: 'bad model' } }) }; };
  const ai = createAi({ apiKey: 'k', model: 'm', reasoning: null, priceInPer1M: 1, priceOutPer1M: 1, fetchImpl, sleep: async () => {} });
  await assert.rejects(ai.parse('x', []), /400/);
  assert.equal(calls, 1);
});

test('buildUserPrompt: botun sorusu varsa önceki konuşma bölümü eklenir', () => {
  assert.equal(buildUserPrompt('x', []), 'Kayıtlı firmalar: (henüz kayıtlı firma yok)\n\nMesaj:\nx');
  assert.equal(
    buildUserPrompt('belli', ['Algida'], { mesaj: 'perşembe geliyor', soru: 'Hangi firma?', islendi: false }),
    'Kayıtlı firmalar: Algida\n\nÖnceki konuşma:\nKullanıcının önceki mesajı: perşembe geliyor\nSenin sorun: Hangi firma?\n'
      + 'Durum: önceki mesaj eksik olduğu için KAYDEDİLMEDİ.\n\nYeni mesaj:\nbelli');
  assert.match(buildUserPrompt('ertesi gün', [], { mesaj: '', soru: 'Doritos?', islendi: true }),
    /\n\nÖnceki konuşma:\nSenin sorun: Doritos\?\nDurum: önceki bilgiler kaydedildi; yalnız eksik bilgi soruldu\.\n\nYeni mesaj:\nertesi gün$/);
  assert.equal(validate({ tip: 'ilgisiz' }).onceki_ile, false);
  assert.equal(validate({ tip: 'ilgisiz', onceki_ile: true }).onceki_ile, true);
});
