import { formatMeterDigits, formatRuNumber, unitForType } from '../lib/utils';

export function ScaleGuide({ meter, example }) {
  const reading = example?.recognized_value;
  const { intDigits, decDigits } = formatMeterDigits(reading, meter.scale_digits, meter.decimal_digits);
  const digits = [...intDigits, ...decDigits];
  const dials = meter.display_mode === 'multi_dial';
  const count = meter.scale_digits + meter.decimal_digits;
  const step = Math.min(dials ? 43 : 24, 188 / count);
  const x = (index) => 132 + (index - (count - 1) / 2) * step;
  return (
    <div className="scale-guide">
      <svg viewBox="0 0 264 122" fill="none" aria-hidden="true">
        <path
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
          d="M5 30V13q0-8 8-8h19m200 0h19q8 0 8 8v17M5 92v17q0 8 8 8h19m200 0h19q8 0 8-8V92"
        />
        <rect x="18" y="24" width="228" height="78" rx="14" fill="#86ac9e" />
        <rect x="18" y="20" width="228" height="78" rx="14" fill="#f3f6eb" stroke="#719e8e" strokeWidth="2" />
        <path d="M33 95h198" stroke="#dae2d5" strokeWidth="3" />
        {[31, 233].map((cx) =>
          [34, 84].map((cy) => (
            <g key={cx + '-' + cy}>
              <circle cx={cx} cy={cy} r="4" fill="#a4bdac" />
              <path d={`M${cx - 2} ${cy + 2}l4-4`} stroke="#5d8476" strokeWidth="1.5" />
            </g>
          ))
        )}
        {!dials && (
          <rect
            x={127 - (step * count) / 2}
            y="35"
            width={10 + step * count}
            height="48"
            rx="6"
            fill="#21473e"
          />
        )}
        {Array.from({ length: count }, (_, i) => {
          const digit = reading != null ? digits[i] : '?';
          const angle = example ? (Number(digit) * 36 + 9) * (i % 2 ? -1 : 1) : i * 74 + 35;
          const ink = i < meter.scale_digits ? '#21473e' : '#ab4941';
          if (dials)
            return (
              <g key={i} transform={`translate(${x(i)} 59) scale(${step / 43})`}>
                <circle r="19" fill="white" stroke={ink} strokeWidth="2" />
                <circle r="15" stroke="#699689" strokeWidth="3" strokeDasharray="1.7 7.72" />
                {(!example || example.ok) && (
                  <path
                    d="M0 4V-12"
                    stroke={ink}
                    strokeWidth="3"
                    strokeLinecap="round"
                    transform={`rotate(${angle})`}
                  />
                )}
                <circle r="3" fill={ink} />
                {example && (
                  <text y="32" fill={ink} textAnchor="middle" fontSize="12" fontWeight="600">
                    {digit}
                  </text>
                )}
              </g>
            );
          return (
            <g key={i}>
              <rect x={x(i) - step / 2 + 1} y="39" width={step - 2} height="40" fill={ink} rx="2" />
              {example ? (
                <text
                  x={x(i)}
                  y="67"
                  fontSize={Math.min(step * 1.15, 24)}
                  fontWeight="650"
                  fill="white"
                  textAnchor="middle"
                >
                  {digit}
                </text>
              ) : (
                <rect
                  x={x(i) - step * 0.22}
                  y="49"
                  width={step * 0.44}
                  height="20"
                  fill="none"
                  stroke="#f3f6eb"
                  strokeWidth="2.5"
                  rx={step * 0.2}
                />
              )}
              {i !== count - 1 && <path d={`M${x(i) + step / 2} 41v36`} stroke="#92aea4" strokeWidth=".8" />}
            </g>
          );
        })}
      </svg>
      {example ? (
        <p>
          {reading == null
            ? 'Учебная шкала'
            : 'Учебная шкала · ' +
              formatRuNumber(reading, meter.decimal_digits) +
              ' ' +
              unitForType(meter.meter_type)}
        </p>
      ) : (
        <>
          <h2>{dials ? 'Снимите все циферблаты' : 'Снимите шкалу целиком'}</h2>
          <p>
            {dials
              ? 'Ноль вверху, старший разряд слева. Держите камеру ровно.'
              : 'В кадре должны быть видны все разряды, включая нули слева.'}
          </p>
        </>
      )}
    </div>
  );
}
