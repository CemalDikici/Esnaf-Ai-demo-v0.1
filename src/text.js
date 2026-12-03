// Firma adlarını karşılaştırmak için Türkçe'ye uygun sadeleştirme.

const MAP = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', â: 'a', î: 'i', û: 'u' };

export function norm(s) {
  return String(s || '')
    .toLocaleLowerCase('tr-TR')
    .replace(/[çğıöşüâîû]/g, (c) => MAP[c])
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

// "algidaya", "pınar'dan" gibi ekli yazımları kayıtlı firmaya bağlamak için izin verilen ekler
// (sadeleştirilmiş hâlleriyle). Liste bilerek dar: "Pınar" ile "Pınar Süt" karışmasın.
const SUFFIXES = new Set([
  'a', 'e', 'ya', 'ye', 'na', 'ne',
  'i', 'u', 'yi', 'yu', 'ni', 'nu',
  'da', 'de', 'ta', 'te', 'nda', 'nde',
  'dan', 'den', 'tan', 'ten', 'ndan', 'nden', 'yadan',
  'in', 'un', 'nin', 'nun',
  'la', 'le', 'yla', 'yle', 'ile', 'yle',
  'ya', 'ye',
]);

// Kayıtlı firmalar içinde adı eşleşeni bulur. Önce birebir, sonra "ad + ek" biçimi.
// firms: [{ id, name, norm }]
export function matchFirm(name, firms) {
  const n = norm(name);
  if (!n) return null;
  const exact = firms.find((f) => f.norm === n);
  if (exact) return exact;
  let best = null;
  for (const f of firms) {
    if (f.norm.length < 3 || !n.startsWith(f.norm)) continue;
    const rest = n.slice(f.norm.length);
    if (SUFFIXES.has(rest) && (!best || f.norm.length > best.norm.length)) best = f;
  }
  return best;
}

// Yeni firma için görünen ad: fazla boşlukları at, ilk harfi büyüt.
export function displayName(s) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (!t) return t;
  return t.charAt(0).toLocaleUpperCase('tr-TR') + t.slice(1);
}
