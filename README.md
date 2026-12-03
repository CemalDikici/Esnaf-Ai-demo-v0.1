# Yeşil Bahçe Manav — Borç Botu

Telegram grubuna yazılan "Algida'ya 3 bin ödedik", "Pınar'dan 2.500'lük mal aldık" gibi mesajları
yapay zekâyla (OpenAI) anlayıp kaydeder; "Algida'ya ne kadar borcumuz var?" sorusunu cevaplar.

## Nasıl çalışır
- `src/index.js` Telegram'dan long polling ile mesaj çeker (webhook/port yok).
- `src/bot.js` iş mantığı: kayıt, sorgu, komutlar, "yeni borç mu toplam mı?" düğmeleri.
- `src/ai.js` OpenAI Responses API, şemaya bağlı JSON çıktısı. Yalnız borç/ödeme ile ilgili
  olabilecek mesajlar (rakam, "borç", "ödedik", kayıtlı firma adı...) yapay zekâya gider.
- `src/db.js` SQLite (`node:sqlite`, ek paket yok). Para kuruş olarak tam sayı saklanır.
  Bakiye her seferinde hareketlerden hesaplanır. Hiçbir kayıt gerçekten silinmez (`deleted_at`).
  Her kayıt/firma için UID; `audit` tablosu silme/adlandırma/birleştirme izini tutar;
  `ai_log` her yapay zekâ çağrısının token ve maliyetini tutar.
- Yetki: yalnız `ALLOWED_CHAT_IDS` gruplarında çalışır; başka yerde yalnız `/kimlik` cevaplanır.
- Yedek: her gün 03.00'ten sonra `data/yedek/borc-YYYY-AA-GG.sqlite`, son 30 gün.

## Bakiye kuralları
- `alim` borcu artırır, `odeme` azaltır, `bakiye` borcu yazılan rakama eşitler.
- "X'e N borç var" gibi belirsiz mesajda firma kayıtlıysa bot düğmeyle sorar
  (➕ Ekle / 🟰 Toplam / ✖️ Vazgeç); firma yeniyse ikisi aynı sonucu verdiği için doğrudan ekler.

## Komutlar
`/ozet`, `/firma Ad`, `/geri`, `/sil N`, `/adlandir Eski > Yeni`, `/birlestir Yanlış > Doğru`,
`/maliyet`, `/kimlik`, `/yardim`

## Test
    npm test        # Node >= 22.13, ağ gerektirmez (sahte Telegram + sahte yapay zekâ)

## Sunucu (Hostinger, /docker/manav-borc)
    secrets/telegram_token   # BotFather token'ı (600 izin)
    secrets/openai_key       # OpenAI anahtarı (600 izin)
    .env                     # ALLOWED_CHAT_IDS=...
    docker compose up -d --build
    docker compose logs -f bot

BotFather'da: `/setprivacy` → Disable (bot gruptaki normal mesajları görebilsin) ya da bot grupta yönetici olsun.
