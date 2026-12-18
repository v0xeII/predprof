import { useEffect, useState } from 'react';
import { Expand, X } from 'lucide-react';
import * as Dialog from '@radix-ui/react-dialog';
import { formatMeterDigits } from '../lib/utils';

export function MeterVisual({ meter, item }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    if (!item.file) return;
    const next = URL.createObjectURL(item.file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [item.file]);
  if (item.file && url)
    return (
      <Dialog.Root>
        <Dialog.Trigger className="preview" type="button" aria-label="Увеличить снимок">
          <img src={url} alt={'Фото счётчика № ' + meter.serial_number} />
          <Expand size={18} />
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/80" />
          <Dialog.Content className="zoom-photo" aria-describedby={undefined}>
            <Dialog.Title className="sr-only">Фото счётчика</Dialog.Title>
            <Dialog.Close aria-label="Закрыть фото">
              <X />
            </Dialog.Close>
            <img src={url} alt={'Фото счётчика № ' + meter.serial_number} />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  if (!item.file && meter.display_mode === 'multi_dial' && item.example) {
    const { intDigits } = formatMeterDigits(item.recognized_value, meter.scale_digits, 0);
    const recognized = item.ok,
      confidence = item.confidence;
    const dialDigits = intDigits.slice(-4);
    while (dialDigits.length < 4) dialDigits.unshift('0');
    const mults = ['×1000', '×100', '×10', '×1'];
    const dirs = [1, -1, 1, -1];

    return (
      <div className="overflow-hidden rounded-[8px] border border-[#E5E5E2] bg-[var(--color-subtle)] aspect-[16/10] w-full">
        <svg
          viewBox="0 0 640 400"
          className="h-full w-full block"
          role="img"
          aria-label="Распознавание стрелочных циферблатов"
        >
          <rect width="640" height="400" fill="var(--color-subtle)" />
          <text
            x="32"
            y="42"
            fontFamily="inherit"
            fontSize="13"
            fontWeight="500"
            fill={recognized ? 'var(--color-soft)' : '#DC2626'}
          >
            {recognized
              ? `Пример · уверенность ${Math.round(confidence * 100)}%`
              : 'Циферблаты не распознаны'}
          </text>
          <text
            x="608"
            y="42"
            textAnchor="end"
            fontFamily="inherit"
            fontSize="13"
            fill="var(--color-muted)"
          >
            № {meter?.serial_number || '—'}
          </text>
          <line x1="32" y1="58" x2="608" y2="58" stroke="#E5E5E2" strokeWidth="1" />

          {dialDigits.map((ch, idx) => {
            const d = Number(ch) || 0;
            const cx = 122 + idx * 132;
            const cy = 212;
            const r = 50;
            const dir = dirs[idx];
            const ang = (d * 36 * dir * Math.PI) / 180;
            const nx = cx + Math.sin(ang) * 34;
            const ny = cy - Math.cos(ang) * 34;
            return (
              <g key={idx}>
                <circle cx={cx} cy={cy} r={r} fill="#FFFFFF" stroke="#D1D1CC" strokeWidth="1.5" />
                {recognized && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={r + 8}
                    fill="none"
                    stroke="#0369A1"
                    strokeWidth="1.25"
                    strokeDasharray="4 4"
                    opacity="0.7"
                  />
                )}
                {Array.from({ length: 10 }).map((_, t) => {
                  const a = (t * 36 * dir * Math.PI) / 180;
                  const x1 = cx + Math.sin(a) * (r - 8);
                  const y1 = cy - Math.cos(a) * (r - 8);
                  const x2 = cx + Math.sin(a) * (r - 2);
                  const y2 = cy - Math.cos(a) * (r - 2);
                  const tx = cx + Math.sin(a) * (r - 19);
                  const ty = cy - Math.cos(a) * (r - 19) + 3.5;
                  return (
                    <g key={t}>
                      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#9CA3AF" strokeWidth="1.2" />
                      <text
                        x={tx}
                        y={ty}
                        textAnchor="middle"
                        fontFamily="inherit"
                        fontSize="10"
                        fill="#52565E"
                      >
                        {t}
                      </text>
                    </g>
                  );
                })}
                <line
                  x1={cx}
                  y1={cy}
                  x2={nx}
                  y2={ny}
                  stroke="#DC2626"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                />
                <circle cx={cx} cy={cy} r="3.5" fill="#141517" />
                <text
                  x={cx}
                  y="302"
                  textAnchor="middle"
                  fontFamily="inherit"
                  fontSize="12"
                  fontWeight="500"
                  fill="var(--color-soft)"
                >
                  {mults[idx]} → {recognized ? d : '?'}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    );
  }

  return null;
}
