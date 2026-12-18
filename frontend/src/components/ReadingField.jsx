import { useRef } from 'react';
import { Pencil, RotateCcw } from 'lucide-react';
import { formatMeterDigits, formatRuNumber, unitForType } from '../lib/utils';

export function ReadingField({ item, meter, onChange, disabled }) {
  const input = useRef(null);
  const unit = unitForType(meter.meter_type);
  const decimals = meter.decimal_digits;
  const integers = meter.scale_digits;
  const value = Number(item.value.replace(',', '.'));
  const edited = item.ok && (!item.value || item.recognized_value !== value);
  const invalid =
    item.value &&
    (!/^\d+([.,]\d+)?$/.test(item.value) ||
      value >= 10 ** integers ||
      (item.value.split(/[.,]/)[1]?.length || 0) > decimals);
  const { intDigits, decDigits } = formatMeterDigits(invalid ? 0 : value, integers, decimals);
  const display = (d, i) => <span key={i}>{item.value ? d : '–'}</span>;
  return (
    <div className="reading-field">
      <div className="scan-line">
        <label htmlFor="reading-value">Показание, {unit}</label>
        <button className="link" type="button" disabled={disabled} onClick={() => input.current.focus()}>
          <Pencil size={15} />
          {item.value ? 'Исправить' : 'Ввести вручную'}
        </button>
      </div>
      <div className={'reader' + (invalid ? ' invalid' : '')} style={{ '--places': integers + decimals }}>
        <input
          ref={input}
          id="reading-value"
          required
          inputMode="decimal"
          autoComplete="off"
          value={item.value}
          disabled={disabled}
          aria-invalid={Boolean(invalid)}
          placeholder={decimals ? '0,' + '0'.repeat(decimals) : '0'}
          onFocus={(e) => e.target.select()}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
        />
        <div className={'drums' + (!item.value ? ' blank' : '')} aria-hidden="true">
          {intDigits.map(display)}
          {decimals > 0 && (
            <>
              <b>,</b>
              {decDigits.map(display)}
            </>
          )}
        </div>
      </div>
      {invalid && (
        <p role="alert" className="text-negative">
          До запятой можно ввести до {integers} цифр
          {decimals ? ', после неё до ' + decimals : '. Дробная часть не предусмотрена'}.
        </p>
      )}
      {edited && (
        <div className="scan-line original">
          <span>
            Распознано {formatRuNumber(item.recognized_value, decimals)} {unit}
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
