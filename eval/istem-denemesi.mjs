// Gerçek OpenAI ile istem denemesi: eval/vakalar.json'daki mesajları ayrıştırır, beklenenle karşılaştırır.
// ÜCRETLİDİR (~0,002 $/mesaj). İstemi (src/ai.js) değiştirdikten sonra çalıştırın.
// Sunucuda:
//   cd /docker/manav-borc && docker compose build -q && docker run --rm --user 1000 \
//     -v $PWD/secrets:/run/secrets:ro -v $PWD/eval:/app/eval:ro manav-borc:1 node eval/istem-denemesi.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAi } from '../src/ai.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const keyFile = process.env.OPENAI_API_KEY_FILE || '/run/secrets/openai_key';
const ai = createAi({
  apiKey: process.env.OPENAI_API_KEY || fs.readFileSync(keyFile, 'utf8').trim(),
  model: process.env.OPENAI_MODEL || 'gpt-5.4-mini',
  reasoning: process.env.OPENAI_REASONING === 'none' ? null : (process.env.OPENAI_REASONING || 'low'),
  priceInPer1M: Number(process.env.PRICE_INPUT_PER_1M || 0.75),
  priceOutPer1M: Number(process.env.PRICE_OUTPUT_PER_1M || 4.5),
});
const { firmalar, vakalar } = JSON.parse(fs.readFileSync(path.join(here, 'vakalar.json'), 'utf8'));
const G = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];

export function ozet(r) {
  if (r.tip === 'kayit') {
    return r.islemler.map((i) => `${i.tur} ${i.firma} ${i.tutar}${i.aciklama ? ` (${i.aciklama})` : ''}`).join(' + ');
  }
  if (r.tip === 'sorgu') return `sorgu ${r.sorgu.tur} [${r.sorgu.firmalar.join(', ')}]`;
  if (r.tip === 'takvim') {
    return 'takvim ' + r.takvim.map((t) => [t.islem, t.firma, t.gunler.map((g) => G[g - 1]).join(','),
      t.teslim !== null ? `t${t.teslim}` : '', t.odeme || ''].filter(Boolean).join(' ')).join(' + ');
  }
  return r.tip; // belirsiz / ilgisiz (sorulan soru karşılaştırılmaz)
}

let cost = 0;
const sonuc = await Promise.all(vakalar.map(async (v) => {
  try {
    const r = await ai.parse(v.mesaj, firmalar, v.onceki || null);
    cost += r.usage.cost;
    return { ...v, cevap: ozet(r.result) + (v.onceki && r.result.onceki_ile ? ' ·önceki' : ''), soru: r.result.soru };
  } catch (e) {
    return { ...v, cevap: `HATA ${e.message}` };
  }
}));

// Botun sorusuna cevap vakalarında önceki konuşma da gösterilir.
const etiket = (v) => (v.onceki ? `[önceki: ${v.onceki.mesaj || '—'} | soru: ${v.onceki.soru.split('\n').pop()}] ` : '') + v.mesaj;

let birebir = 0;
let kabulEdilen = 0;
const yanlis = [];
for (const v of sonuc) {
  if (v.cevap === v.beklenen) birebir++;
  else if ((v.kabul || []).includes(v.cevap)) {
    kabulEdilen++;
    console.log(`~ ${etiket(v)}\n    → ${v.cevap} (kabul edilebilir)`);
  } else {
    yanlis.push(v);
    console.log(`✗ ${etiket(v)}\n    → ${v.cevap}${v.soru ? ` | soru: ${v.soru}` : ''}\n    beklenen: ${v.beklenen}`);
  }
}
console.log(`\n${sonuc.length} vaka: ${birebir} birebir, ${kabulEdilen} kabul edilebilir, ${yanlis.length} yanlış · maliyet ${cost.toFixed(4)} $`);
process.exit(yanlis.length ? 1 : 0);
