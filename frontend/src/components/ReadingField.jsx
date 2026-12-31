import { useRef } from 'react';
import { Pencil, RotateCcw } from 'lucide-react';
import { formatRuNumber, unitForType } from '../lib/utils';

// OCR нумерует разряды с ведущими нулями, поле содержит обычное десятичное число.
function uncertainIndices(item) {
  const mask = item.digit_hint;
  if (!item.ok || !mask?.includes('?') || mask.length !== item.raw_digits?.length) return [];
  const digits = item.value.replace(/[.,]/, '');
  if (!digits || !item.raw_digits.endsWith(digits)) return [];
  const offset = mask.length - digits.length;
  const separator = item.value.search(/[.,]/);
  return [...mask.slice(offset)].flatMap((digit, i) =>
    digit === '?' ? [i + Number(separator !== -1 && i >= separator)] : []
  );
}

function OriginalReading({ original, current, decimals }) {
  const source = formatRuNumber(original, decimals);
  if (current === null) return source;
  const result = formatRuNumber(current, decimals);
  // Сопоставляем разряды справа, даже если изменилось число тысяч.
  return [...source].map((digit, i) =>
    /\d/.test(digit) && digit !== result.at(i - source.length) ? <mark key={i}>{digit}</mark> : digit
  );
}

export function ReadingField({ item, meter, onChange, disabled, autoFocus = false }) {
  const input = useRef(null);
  const unit = unitForType(meter.meter_type);
  const decimals = meter.decimal_digits;
  const integers = meter.scale_digits;
  const value = Number(item.value.replace(',', '.'));
  const edited = item.ok && (!item.value || item.recognized_value !== value);
  let error = '';
  if (item.value && !/^\d+([.,]\d+)?$/.test(item.value)) {
    error = decimals ? 'Введите число, например 12,5. Вместо запятой можно поставить точку.' : 'Введите целое число.';
  } else if (value >= 10 ** integers) {
    error = decimals ? 'Перед запятой можно ввести до ' + integers + ' цифр.'
      : 'Введите целое число от 0 до ' + formatRuNumber(10 ** integers - 1, 0) + '.';
  } else if ((item.value.split(/[.,]/)[1]?.length || 0) > decimals) {
    if (!decimals) error = 'У этого прибора нет дробной части. Введите целое число.';
    else if (decimals === 1) error = 'После запятой можно ввести только одну цифру.';
    else error = 'После запятой можно ввести до ' + decimals + ' цифр.';
  }
  const invalid = Boolean(error);
  const placeholder = decimals ? '0,' + '0'.repeat(decimals) : '0';
  const uncertain = edited || invalid || item.digit_hint?.length !== integers + decimals
    ? [] : uncertainIndices(item);
  function edit() {
    const field = input.current;
    field.focus();
    if (uncertain.length) field.setSelectionRange(uncertain[0], uncertain[0] + 1);
    else field.select();
  }
  return (
    <div className="reading-field">
      <label htmlFor="reading-value">Показание<span className="sr-only">, {unit}</span></label>
      <div className="reader" data-uncertain={uncertain.length > 0 || undefined}>
        <div className="reading-number" style={{ '--chars': (item.value || placeholder).length }}>
          <input
            ref={input}
            id="reading-value"
            autoFocus={autoFocus}
            required
            inputMode="decimal"
            autoComplete="off"
            value={item.value}
            disabled={disabled}
            aria-invalid={invalid}
            aria-describedby={invalid ? 'reading-error' : undefined}
            placeholder={placeholder}
            onFocus={(e) => e.target.select()}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
          />
          {uncertain.length > 0 && (
            <span className="reading-overlay" aria-hidden="true">
              {[...item.value].map((digit, i) => uncertain.includes(i) ? <mark key={i}>{digit}</mark> : digit)}
            </span>
          )}
        </div>
        <span className="reading-unit" aria-hidden="true">{unit}</span>
        <button type="button" className="edit-reading" disabled={disabled} onClick={edit}
          aria-label={item.value ? 'Исправить' : 'Ввести вручную'}>
          <Pencil size={19} />
        </button>
      </div>
      {invalid && (
        <p id="reading-error" role="alert" className="text-negative">{error}</p>
      )}
      {edited && (
        <div className="scan-line original">
          <span>
            Распознано{' '}
            <OriginalReading original={item.recognized_value} current={invalid || !item.value ? null : value} decimals={decimals} />
            {' '}{unit}
          </span>
          <button
            type="button"
            className="link"
            disabled={disabled}
            onClick={() => onChange(item.recognized_value.toFixed(decimals).replace('.', ','))}
          >
            <RotateCcw size={15} />
            Вернуть
          </button>
        </div>
      )}
    </div>
  );
}
