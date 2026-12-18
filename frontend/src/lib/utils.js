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

export function formatRuDate(isoString) {
  if (!isoString) return '—';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return String(isoString);
  return d.toLocaleDateString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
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
