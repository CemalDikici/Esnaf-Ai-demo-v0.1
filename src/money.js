// Para kuruş (tam sayı) olarak saklanır; ondalık hatası olmasın.

export const MAX_TL = 100_000_000; // tek işlemde kabul edilen üst sınır (yanlış okumaya karşı)

export function toKurus(tl) {
  const n = Number(tl);
  if (!Number.isFinite(n)) return NaN;
  return Math.round(n * 100);
}

export function formatTL(kurus) {
  const neg = kurus < 0;
  const abs = Math.abs(Math.round(kurus));
  const lira = Math.floor(abs / 100);
  const k = abs % 100;
  const s = lira.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return (neg ? '-' : '') + s + (k ? ',' + String(k).padStart(2, '0') : '') + ' TL';
}

// Bakiyeyi insan diliyle anlatır.
export function describeBalance(kurus) {
  if (kurus > 0) return `borç ${formatTL(kurus)}`;
  if (kurus < 0) return `borç yok, fazla ödeme ${formatTL(-kurus)} (alacaklıyız)`;
  return 'borç yok (0 TL)';
}
