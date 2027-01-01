import { formatRuNumber } from '../lib/utils';

// Позиция разряда относительно запятой остаётся той же при добавлении тысяч.
export function ComparedNumber({ value, reference, decimals }) {
  const number = formatRuNumber(value, decimals);
  if (value == null || reference == null) return number;
  const other = formatRuNumber(reference, decimals);
  if (number === other) return number;
  return [...number].map((char, index) =>
    /[0-9]/.test(char) && char !== other[other.length - number.length + index]
      ? <mark key={index} className="digit-change">{char}</mark>
      : char
  );
}
