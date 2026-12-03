# Esnaf AI — Demo v0.1

İlk gerçek kullanıcı: **Yeşil Bahçe Manav**. Dükkan sahipleri ortak Telegram grubuna normal konuşur gibi
yazar; bot tedarikçilere olan borçları ve ödemeleri yapay zekâyla anlayıp kaydeder, sorulunca borcu söyler
ve her sabah o gün hangi toptancının ne yapacağını (sipariş / mal / ödeme) ve hazırlanacak parayı gruba yazar.

Bot: `@yesil_bahce_borc_bot` · Sunucu: Hostinger `/docker/manav-borc` (Sormix ve AI Media Engine'den ayrı)

## Grupta kullanım

| Yazılan | Bot ne yapar |
|---|---|
| `Algida'ya 3 bin ödedik` | ödeme kaydı → `✅ #2 Algida — ödeme 3.000 TL → kalan borç 6.000 TL` |
| `Pınar'dan 2.500'lük mal aldık` / `Coca-Cola'ya 4000'lik sipariş verdik` | borç ekler |
| `Eti'ye toplam borcumuz 12.000` / `Ülker'e borcumuz kalmadı` | borcu bu rakama eşitler |
| `Algida'ya 5000 borç var` | firma kayıtlıysa düğmeyle sorar: ➕ Ekle / 🟰 Toplam / ✖️ Vazgeç |
| `Haribo'ya 1500 ödedik` (kayıtlı borç yokken) | **peşin alım**: alım + ödeme yazar, borç değişmez |
| `Algida'ya ne kadar borcumuz var?` / `Toplam borç ne kadar?` / `Algida hareketleri` | cevaplar |
| `Algida her salı ve cuma gelir` / `Eti cumartesi de gelir` / `Coca-Cola artık gelmiyor` | toptancının sipariş günleri |
| `Pınar siparişi yazıp ertesi gün getirir, parayı teslimde alır` | sipariş/teslim/ödeme düzeni |
| Bot soru sorarsa (`🤔 Hangi firma için not alayım?`) → kısa cevap: `belli` | önceki mesajla birlikte anlar ve kaydeder |
| `günaydın`, `domates 40 lira oldu` | sessiz kalır (borçla ilgisiz) |

Bir mesajda birden çok işlem olabilir (`Pınar'a 500 ödedik, Eti'den 2 bin mal aldık`). Yazım farkları
(`algidaya`, `Algida'dan`, `ALGIDA`) aynı firmaya bağlanır; yeni firma 🆕 ile işaretlenir.

### Komutlar
`/ozet` · `/firma Algida` · `/geri` (son mesajındaki kayıtları siler) · `/sil 12` · `/adlandir Eski > Yeni` ·
`/birlestir Yanlış > Doğru` · `/gunler` · `/gun Algida salı cuma` (`/gun Algida yok`) · `/sabah` · `/maliyet` ·
`/kimlik` · `/yardim`

### Sabah mesajı (her gün 08.00, İstanbul)
```
☀️ Günaydın! 8 Aralık Salı

🚚 Bugün gelecek toptancılar:
• Algida: malı getirecek (ödemesi siparişte yapıldı)
• Eti: sipariş + mal, ödeme alacak — borç 400 TL
• Pınar: malı getirecek, ödeme alacak — borç 2.500 TL

💰 Bugün ödeme alacaklara toplam borç: 2.900 TL

📒 Güncel borçlar: ...
```
Teslim günü, sipariş günü + `teslim` gün olarak hesaplanır (Pazar + 2 → Salı). Düzeni eksik firma için
yalnız eksik parça sorulur. Bot 08.00'de kapalıysa 2 saat içinde telafi eder, daha geç atmaz.

## Kurallar (iş mantığı)
- `alim` borcu artırır, `odeme` azaltır, `bakiye` borcu yazılan rakama eşitler. Bakiye her seferinde
  hareketlerden hesaplanır (silme/birleştirme sonrası hep doğru).
- `borc_belirsiz` ("X'e N borç var"): firma hiç hareketsizse doğrudan eklenir (iki seçenek aynı sonucu verir),
  değilse düğmeyle sorulur.
- Peşin alım: kayıtlı borcu ≤ 0 olan firmaya o mesajda tek başına gelen ödeme → `alim` + `odeme`
  (`source = 'pesin'`); `/sil` çiftin birini silerse diğerini de siler. Aynı mesajda başka işlem varsa
  (ör. "5000 mal bıraktı 3000 ödedik") dönüştürülmez.
- Hiçbir kayıt gerçekten silinmez (`deleted_at`); silme/adlandırma/birleştirme/gün değişikliği `audit`
  tablosunda iz bırakır. Her firma ve kayıt için UID.
- Yalnız `ALLOWED_CHAT_IDS` gruplarında çalışır; başka yerde yalnız `/kimlik` cevaplanır. Grup süper gruba
  dönüşüp numarası değişirse yeni numara kendiliğinden yetkilendirilir.
- Aynı Telegram mesajı iki kez işlenmez (`processed` tablosu).
- Botun soruları (`sorular` tablosu): soruyu soranın 15 dk içindeki mesajı, sabah mesajındaki soruya gruptan herkesin
  3 saat içindeki mesajı ve soruya Telegram'da "Yanıtla" ile yazılan mesaj (24 saat) ön süzgece takılmadan soruyla
  birlikte yapay zekâya gider. Yapay zekâ mesajın cevap olduğunu söylerse (`onceki_ile`) ya da soruyu soran başka bir
  işe geçerse soru kapanır. Kayıtta önceki mesaj ile cevap birlikte saklanır.
- Botun cevabı Telegram'a gidemezse (bağlantı kopması, Telegram 5xx/429) 1 sn ve 3 sn arayla 2 kez yeniden denenir;
  cevabı görmeyen kişi mesajı tekrar yazıp ödemeyi ikinci kez kaydettirmesin. Hata kaydında asıl ağ nedeni de yazılır.

## Kod
| Dosya | Görev |
|---|---|
| `src/index.js` | long polling (webhook/port yok), günlük yedek, sabah mesajı zamanlayıcısı |
| `src/bot.js` | iş mantığı: kayıt, sorgu, komutlar, düğmeler, takvim, sabah mesajı |
| `src/ai.js` | OpenAI Responses API, `json_schema` (strict) çıktı; istem ve şema burada |
| `src/db.js` | SQLite (`node:sqlite`, ek paket yok), şema sürümleri (`PRAGMA user_version`, şu an 5) |
| `src/text.js` | Türkçe ad sadeleştirme, ekli yazım eşleştirme |
| `src/money.js` | kuruş (tam sayı) hesap, TL biçimi |
| `src/telegram.js` | Bot API istemcisi (token hiçbir loga/hata mesajına girmez) |

Yapay zekâya yalnız borç/ödeme/toptancı ile ilgili olabilecek mesajlar gider (rakam, "borç", "ödedik",
gün adları, kayıtlı firma adı...) ve botun sorusuna cevap olabilecek mesajlar. Model `gpt-5.4-mini` (reasoning low); mesaj başı ~0,0013 $.
Her çağrı `ai_log` tablosuna token, maliyet, mesaj metni ve sonuçla yazılır (`/maliyet`).

## Test
```
npm test                 # 47 test, ağ gerektirmez (sahte Telegram + sahte yapay zekâ)
```
İstem değişince gerçek modelle deneme (ücretli, ~0,11 $): `eval/istem-denemesi.mjs` + `eval/vakalar.json`
(68 örnek mesaj; `beklenen` birebir doğru cevap, `kabul` zararsız sayılan diğerleri, `onceki` botun sorusuna
verilen cevap vakaları). Komut dosyanın başında.

## Sunucu (Hostinger)
```
/docker/manav-borc/
  secrets/telegram_token   # BotFather token'ı (600, sahibi 1000)
  secrets/openai_key       # OpenAI anahtarı "manav-borc" (600, sahibi 1000)
  .env                     # ALLOWED_CHAT_IDS=..., MORNING_HOUR=8 (bkz. .env.example)
  data/borc.sqlite         # veritabanı; data/yedek/ her gece 03.00 sonrası, 30 gün
```
Yayın: yerelden `git archive HEAD | ssh hostinger 'tar -x -C /docker/manav-borc'`, sonra
`docker compose up -d --build`. Kayıtlar: `docker compose logs -f bot` (JSON satırları).

BotFather: `/setprivacy` → Disable (bot gruptaki normal mesajları görsün).
