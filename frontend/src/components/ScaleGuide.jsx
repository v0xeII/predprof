import { formatMeterDigits, unitForType } from '../lib/utils';

export function ScaleGuide({ meter, example }) {
  if (!example) return null;
  const reading = example.recognized_value;
  const { intDigits, decDigits } = formatMeterDigits(reading, meter.scale_digits, meter.decimal_digits);
  return (
    <div className="scale-guide">
      Учебная шкала
      {reading != null && (
        <strong>
          {intDigits.join('')}{decDigits.length > 0 && ',' + decDigits.join('')} {unitForType(meter.meter_type)}
        </strong>
      )}
    </div>
  );
}
