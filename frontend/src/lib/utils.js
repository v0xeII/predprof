import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs) {
  return twMerge(clsx(inputs));
}

export function formatRuNumber(value, decimals = 3) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '—';
  }
  return Number(value).toLocaleString('ru-RU', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

// Длинные показания и расход не помещаются в соседних колонках на телефоне.
export function needsWideReading(reading, decimals) {
  if (!reading) return false;
  return [reading.final_value, reading.consumption_delta].some(value =>
    value != null && Math.abs(value).toFixed(decimals).length > 8
  );
}

// Не отрываем сокращения от номера при переносе адреса на следующую строку.
export function formatAddress(address) {
  return address?.replace(/(^|[\s,])((?:д|к|корп|стр|кв|оф)\.) +(?=\d)/giu, '$1$2\u00a0');
}

export function formatConfidence(score) {
  // Не округляем оценку распознавания до гарантированных ста процентов.
  return score > 0.99 && score < 1 ? 'выше 99%' : Math.round(score * 100) + '%';
}

export function formatRuDate(isoString) {
  if (!isoString) return '—';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return String(isoString);
  return d.toLocaleDateString('ru-RU', {
    timeZone: 'Europe/Moscow',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

const moscowDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' });

export function readingDay(date = new Date()) {
  return moscowDate.format(new Date(date));
}

export function oldestFirst(a, b) {
  return readingDay(a.reading_date).localeCompare(readingDay(b.reading_date)) || a.id - b.id;
}

export function newestFirst(a, b) {
  return oldestFirst(b, a);
}

export function hasDraft(draft) {
  return !!(draft?.files?.length || draft?.queue?.some(row => row.file || row.value || row.comment || row.dateChanged));
}

export function unitForType(meterType) {
  return meterType === 'electricity' ? 'кВт·ч' : 'м³';
}

export function typeLabel(meterType) {
  return meterType === 'electricity' ? 'Электроэнергия' : 'Вода';
}

export function displayModeLabel(mode) {
  return mode === 'multi_dial' ? 'Стрелочный' : 'Барабанный';
}

export function formatMeterDigits(value, scaleDigits = 5, decimalDigits = 3) {
  const safe = Math.max(0, Number(value) || 0);
  const fixed = safe.toFixed(decimalDigits);
  const [rawInt, rawDec = ''] = fixed.split('.');
  const paddedInt = rawInt.padStart(scaleDigits, '0');
  return { intDigits: paddedInt.split(''), decDigits: rawDec ? rawDec.split('') : [] };
}
