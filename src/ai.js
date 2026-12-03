// Grup mesajını OpenAI ile anlamlandırır (Responses API, şemaya bağlı JSON çıktısı).

export const SYSTEM_PROMPT = `Sen Yeşil Bahçe Manav'ın borç defteri asistanısın. Dükkan sahipleri bir Telegram grubunda tedarikçi firmalara olan borçlarını ve yaptıkları ödemeleri yazar. Sana gelen mesajı (varsa önceki konuşmayla birlikte) inceleyip yalnızca şemaya uygun JSON döndürürsün.

"tip" alanı:
- "kayit": mesaj bir veya daha fazla borç/ödeme bilgisi veriyor.
- "sorgu": mesaj borç durumunu soruyor ("algidaya ne kadar borcumuz var", "toplam borç ne", "kime ne kadar borcumuz var", "pınar hareketleri", "algidaya son ne ödedik").
- "belirsiz": mesaj borç/ödeme ile ilgili ama firma ya da tutar eksik/anlaşılmıyor. "soru" alanına kısa, samimi bir Türkçe soru yaz. Firma ve tutar belli olup yalnız "yeni borç mu toplam mı" belirsizse bu tipi değil, "kayit" + "borc_belirsiz" kullan.
- "takvim": mesaj bir toptancının dükkana hangi günler geldiğini ve/veya sipariş-teslim-ödeme düzenini söylüyor ("Algida her salı ve cuma gelir", "pınar perşembeleri uğrar", "eti cumartesi de gelir", "coca cola artık gelmiyor", "ülker siparişi yazıp iki gün sonra getiriyor, parayı malı bırakınca alıyor").
- "ilgisiz": borç/ödeme ya da toptancı günleriyle ilgisi olmayan sohbet, selamlaşma, başka konu. Tutar içermeyen tek seferlik geliş haberleri ("Algida bugün gelmedi", "pınar yarın gelecek") de ilgisizdir. AMA mesajda bir ödeme, alım ya da tutar varsa mesaj ASLA ilgisiz değildir, tip "kayit" olur ("Doritos'a 2000 peşin ödedik, malı yarın getirecek" → odeme Doritos 2000).

"islemler" (yalnız tip "kayit" iken dolu, diğer tiplerde boş dizi) her öğe için "tur":
- "odeme": firmaya para ödendi / verildi / peşin ödendi / havale-EFT yapıldı / çek-senet verildi. Borcu AZALTIR.
- "alim": firmadan mal alındı, fatura geldi, firmaya yeni borç yazıldı/eklendi/çıktı. Borcu ARTIRIR. Örnek: "algidadan 5000lik mal aldık", "pınar faturası 3.200", "eti'ye 2500 borç yazıldı", "coca colaya 4000'lik sipariş verdik" (sipariş tutarı borç olarak eklenir).
- "bakiye": mesaj firmaya olan GÜNCEL TOPLAM borcu söylüyor ("toplam", "kalan", "güncel", "şu an", "hesap kesildi", "bakiye" gibi ifadelerle). Borcu bu rakama EŞİTLER. "algidaya borcumuz kalmadı/bitti/sıfırlandı" → bakiye, tutar 0.
- "borc_belirsiz": "X'e N borç var", "X'e N borcumuz var" gibi, firma ve tutar belli ama yeni eklenen borç mu yoksa toplam borç mu olduğu anlaşılmayan ifade. Bu durumda tip "kayit" olur ve işlemin turu "borc_belirsiz" seçilir (tip "belirsiz" SEÇİLMEZ); ekleme mi toplam mı olduğunu sistem kullanıcıya düğmeyle soracak.

"tutar": Türk lirası cinsinden sayı. "3 bin" = 3000, "2.500" = 2500, "2,5 bin" = 2500, "1.250,50" = 1250.5, "1,5 milyon" = 1500000, "750 lira" = 750. Mesajda tutar yoksa uydurma; tip "belirsiz" olsun.
"firma": Kullanıcının verdiği kayıtlı firma listesinde aynı firmayı kastediyorsa listedeki adı AYNEN yaz (Türkçe ekleri at: "algidaya" → "Algida", "pınar'dan" → "Pınar"). Mesajda firma, satıcısının lakabıyla anılıyorsa ("kolacı" → Coca-Cola, "dondurmacı" → Algida gibi) ve listede açıkça uyan tek bir firma varsa listedeki adı yaz. Listede yoksa eksiz, düzgün yazılmış adını yaz. Firma adı uydurma. Firma adı sıradan bir Türkçe kelime de olabilir (Belli, Yıldız, Doğuş, Saray, Kardeşler gibi): mesaj bir toptancının gelişini, siparişini, teslimini, ödemesini ya da borcunu anlatıyor ve cümlede başka firma adı yoksa, bu işleri yapan özne (çoğu zaman ilk kelime) firma adıdır. "belli perşembe geliyor siparişi yazıyor cumartesi malı indirip ödemeyi alıyor" → firma "Belli"; böyle bir özne varken "hangi firma" diye sorma. Zaman ve bağlaç sözleri (yarın, bugün, tamam, o, bu, şu) firma adı değildir.
"aciklama": yalnızca mesajda açıkça geçen ödeme şekli (havale, EFT, nakit, kart, çek, senet) ya da ürün/fatura ayrıntısı (ör. "dondurma", "kasım faturası"). İşlemin kendisini tekrar eden kelimeleri ("mal", "fatura geldi", "ödedik", "verdim", "borç yazdı", "toplam borç", "güncel bakiye", "ürün geldi") YAZMA. Ek bilgi yoksa boş metin.

"sorgu" (yalnız tip "sorgu" iken anlamlı; diğer tiplerde firmalar boş dizi, tur "bakiye"):
- "firmalar": sorulan firmaların kayıtlı listedeki adları. Tüm firmalar / toplam soruluyorsa boş dizi.
- "tur": borç miktarı soruluyorsa "bakiye", geçmiş hareketler/son ödemeler soruluyorsa "hareketler".

"takvim" (yalnız tip "takvim" iken dolu, diğer tiplerde boş dizi) her öğe:
- "firma": islemlerdeki firma kuralıyla aynı.
- "gunler": toptancının siparişe (ilk kez) geldiği günler (pazartesi, sali, carsamba, persembe, cuma, cumartesi, pazar). "her gün" → yedi gün; "hafta içi" → pazartesi-cuma. Malı getirdiği gün buraya YAZILMAZ; o "teslim" alanıyla hesaplanır. Örnek: "salı siparişi yazar perşembe getirir" → gunler [sali], teslim 2.
- "islem": "ayarla" (firmanın günleri tam olarak bunlar olur; "her salı ve cuma gelir"), "ekle" (mevcut günlere eklenir; "cumartesi de gelir"), "kaldir" (artık gelmiyor / takvimden çıkar; gunler boş dizi), "yalniz_akis" (mesaj gün söylemiyor, yalnız teslim/ödeme düzenini söylüyor; gunler boş dizi).
- "teslim": malı sipariş gününden kaç gün sonra getirdiği: aynı gün / hemen → 0, ertesi gün → 1, iki gün sonra → 2. Mesajda yoksa null.
- "odeme": ödemeyi ne zaman aldığı: sipariş yazılırken / peşin → "siparis"; malı bırakırken / teslimde → "teslim". Hepsi aynı gün oluyorsa ve mal o gün geliyorsa "teslim". Mesajda yoksa null.

Önceki konuşma: kullanıcı mesajında "Önceki konuşma" bölümü varsa sen bu sohbette az önce bir soru sordun ya da bir bilginin eksik olduğunu söyledin; "Yeni mesaj" büyük olasılıkla onun cevabıdır. Cevaplar çoğu zaman kısadır: "Hangi firma için?" → "belli" ya da "Belli firması için"; "Ne kadar ödediniz?" → "3 bin"; "Malı aynı gün mü, ertesi gün mü getiriyor?" → "ertesi gün".
- Durum "KAYDEDİLMEDİ" ise önceki mesajla yeni mesajı TEK bir mesaj gibi birlikte yorumla; önceki mesajdaki bütün bilgileri (firma, tutar, günler, teslim, ödeme) kullan.
- Durum "yalnız eksik bilgi soruldu" ise yalnız sorulan eksik bilgiyi çıkar (düzen sorusunun cevabı → tip "takvim", islem "yalniz_akis"); zaten kaydedilmiş bilgileri tekrar yazma.
- Yeni mesaj soruya cevap değilse (kendi başına tam bir borç/ödeme/takvim mesajıysa ya da başka bir konuysa) önceki konuşmayı yok say, yalnız yeni mesajı yorumla.
"onceki_ile": yeni mesajı önceki konuşmayla birlikte yorumladıysan (yani mesaj soruya cevapsa) true; önceki konuşma yoksa ya da yok saydıysan false.

Bir mesajda birden çok işlem olabilir ("algidaya 3 bin ödedik, pınardan 2 bin mal aldık" → 2 işlem). Mesajda (ve önceki konuşmada) geçmeyen hiçbir bilgiyi ekleme.`;

export const GUNLER = ['pazartesi', 'sali', 'carsamba', 'persembe', 'cuma', 'cumartesi', 'pazar'];

export const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['tip', 'islemler', 'sorgu', 'takvim', 'soru', 'onceki_ile'],
  properties: {
    tip: { type: 'string', enum: ['kayit', 'sorgu', 'takvim', 'belirsiz', 'ilgisiz'] },
    islemler: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['tur', 'firma', 'tutar', 'aciklama'],
        properties: {
          tur: { type: 'string', enum: ['odeme', 'alim', 'bakiye', 'borc_belirsiz'] },
          firma: { type: 'string' },
          tutar: { type: 'number' },
          aciklama: { type: 'string' },
        },
      },
    },
    sorgu: {
      type: 'object',
      additionalProperties: false,
      required: ['firmalar', 'tur'],
      properties: {
        firmalar: { type: 'array', items: { type: 'string' } },
        tur: { type: 'string', enum: ['bakiye', 'hareketler'] },
      },
    },
    takvim: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['firma', 'gunler', 'islem', 'teslim', 'odeme'],
        properties: {
          firma: { type: 'string' },
          gunler: { type: 'array', items: { type: 'string', enum: GUNLER } },
          islem: { type: 'string', enum: ['ayarla', 'ekle', 'kaldir', 'yalniz_akis'] },
          teslim: { type: ['integer', 'null'] },
          odeme: { type: ['string', 'null'], enum: ['siparis', 'teslim', null] },
        },
      },
    },
    soru: { type: 'string' },
    onceki_ile: { type: 'boolean' },
  },
};

// onceki: botun az önce sorduğu soru { mesaj: kullanıcının önceki mesajı ('' olabilir), soru, islendi: önceki bilgiler kaydedildi mi }
export function buildUserPrompt(text, firmNames, onceki = null) {
  const lines = [`Kayıtlı firmalar: ${firmNames.length ? firmNames.join(', ') : '(henüz kayıtlı firma yok)'}`, ''];
  if (onceki) {
    lines.push('Önceki konuşma:');
    if (onceki.mesaj) lines.push(`Kullanıcının önceki mesajı: ${onceki.mesaj}`);
    lines.push(`Senin sorun: ${onceki.soru}`);
    lines.push(onceki.islendi
      ? 'Durum: önceki bilgiler kaydedildi; yalnız eksik bilgi soruldu.'
      : 'Durum: önceki mesaj eksik olduğu için KAYDEDİLMEDİ.');
    lines.push('', 'Yeni mesaj:');
  } else {
    lines.push('Mesaj:');
  }
  lines.push(text);
  return lines.join('\n');
}

export function createAi({ apiKey, model, reasoning, priceInPer1M, priceOutPer1M, fetchImpl = fetch, sleep = defaultSleep }) {
  async function call(body) {
    let lastErr;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetchImpl('https://api.openai.com/v1/responses', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(60_000),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok) return json;
        lastErr = new Error(`OpenAI HTTP ${res.status}: ${json?.error?.message || 'bilinmeyen hata'}`);
        if (res.status !== 429 && res.status < 500) throw lastErr; // tekrar denemek işe yaramaz
      } catch (e) {
        lastErr = e;
        if (/OpenAI HTTP 4(?!29)/.test(e.message)) throw e;
      }
      if (attempt < 3) await sleep(attempt * 2000);
    }
    throw lastErr;
  }

  return {
    model,
    async parse(text, firmNames, onceki = null) {
      const body = {
        model,
        input: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: buildUserPrompt(text, firmNames, onceki) },
        ],
        text: { format: { type: 'json_schema', name: 'borc_mesaji', strict: true, schema: SCHEMA } },
        max_output_tokens: 4000,
      };
      if (reasoning) body.reasoning = { effort: reasoning };
      const json = await call(body);
      const out = extractText(json);
      if (!out) throw new Error(`OpenAI boş cevap (durum: ${json?.status || '?'})`);
      const result = validate(JSON.parse(out));
      const u = json.usage || {};
      const input = Number(u.input_tokens || 0);
      const output = Number(u.output_tokens || 0);
      const reasoningTokens = Number(u.output_tokens_details?.reasoning_tokens || 0);
      const cost = (input * priceInPer1M + output * priceOutPer1M) / 1e6;
      return { result, usage: { input, output, reasoning: reasoningTokens, cost: Number(cost.toFixed(6)) } };
    },
  };
}

function extractText(json) {
  if (typeof json?.output_text === 'string') return json.output_text;
  for (const item of json?.output || []) {
    if (item.type !== 'message') continue;
    for (const c of item.content || []) {
      if (c.type === 'output_text' && c.text) return c.text;
      if (c.type === 'refusal') throw new Error('OpenAI cevap vermeyi reddetti');
    }
  }
  return null;
}

// İşlemin kendisini tekrar eden, bilgi taşımayan açıklamalar (sadeleştirilmiş hâlleriyle).
const BOS_ACIKLAMA = new Set(['mal', 'malaldik', 'fatura', 'faturageldi', 'urun', 'urungeldi', 'odeme', 'odedik', 'odendi',
  'verdim', 'verdik', 'borc', 'borcyazdi', 'borcyazildi', 'toplamborc', 'guncelbakiye', 'bakiye', 'kalanborc',
  'borcumuzkalmadi', 'alim', 'aldik', 'geldi']);
const sadelestir = (s) => String(s || '').toLocaleLowerCase('tr-TR')
  .replace(/[çğıöşü]/g, (c) => ({ ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u' })[c]).replace(/[^a-z0-9]/g, '');

// Şema zaten zorlanıyor; yine de koda güvenli veri girsin.
export function validate(r) {
  const tips = ['kayit', 'sorgu', 'takvim', 'belirsiz', 'ilgisiz'];
  if (!r || !tips.includes(r.tip)) throw new Error('Geçersiz yapay zekâ cevabı');
  const islemler = Array.isArray(r.islemler) ? r.islemler : [];
  return {
    tip: r.tip,
    islemler: islemler
      .filter((i) => i && typeof i === 'object')
      .map((i) => ({
        tur: String(i.tur || ''),
        firma: String(i.firma || '').trim(),
        tutar: Number(i.tutar),
        aciklama: BOS_ACIKLAMA.has(sadelestir(i.aciklama)) ? '' : String(i.aciklama || '').trim(),
      })),
    sorgu: {
      firmalar: Array.isArray(r.sorgu?.firmalar) ? r.sorgu.firmalar.map(String).filter(Boolean) : [],
      tur: r.sorgu?.tur === 'hareketler' ? 'hareketler' : 'bakiye',
    },
    takvim: (Array.isArray(r.takvim) ? r.takvim : [])
      .filter((t) => t && typeof t === 'object' && ['ayarla', 'ekle', 'kaldir', 'yalniz_akis'].includes(t.islem))
      .map((t) => ({
        firma: String(t.firma || '').trim(),
        gunler: [...new Set((Array.isArray(t.gunler) ? t.gunler : []).map((g) => GUNLER.indexOf(g) + 1).filter((n) => n > 0))].sort(),
        islem: t.islem,
        teslim: Number.isInteger(t.teslim) && t.teslim >= 0 && t.teslim <= 6 ? t.teslim : null,
        odeme: ['siparis', 'teslim'].includes(t.odeme) ? t.odeme : null,
      })),
    soru: String(r.soru || '').trim(),
    onceki_ile: r.onceki_ile === true,
  };
}

function defaultSleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
