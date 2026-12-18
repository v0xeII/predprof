import { formatMeterDigits, unitForType, cn } from '../lib/utils';

/**
 * Clean mechanical digit readout — reserved strictly for active meter
 * inspection on /scan and /history, never spammed inside table rows.
 */
export function FlapReadout({
  value,
  meterType = 'water',
  scaleDigits = 5,
  decimalDigits = 3,
  size = 'md',
  showUnit = true,
  className,
}) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return <span className="font-mono-num text-muted">—</span>;
  }

  const { intDigits, decDigits } = formatMeterDigits(value, scaleDigits, decimalDigits);
  const sizeClass = size === 'lg' ? 'dial-cell--lg' : size === 'sm' ? 'dial-cell--sm' : 'dial-cell--md';

  return (
    <span className={cn('inline-flex items-center gap-[3px] whitespace-nowrap', className)}>
      {intDigits.map((d, i) => (
        <span key={`i-${i}`} className={cn('dial-cell', sizeClass)}>
          {d}
        </span>
      ))}
      {decDigits.length > 0 && (
        <>
          <span
            className={cn(
              'font-mono-num font-medium text-soft px-[1px] self-end leading-none',
              size === 'lg' ? 'text-xl pb-1' : size === 'md' ? 'text-base pb-0.5' : 'text-sm',
            )}
          >
            ,
          </span>
          {decDigits.map((d, i) => (
            <span key={`d-${i}`} className={cn('dial-cell dial-cell--dec', sizeClass)}>
              {d}
            </span>
          ))}
        </>
      )}
      {showUnit && (
        <span
          className={cn(
            'ml-2 font-sans font-normal text-muted',
            size === 'lg' ? 'text-[14px]' : 'text-[13px]',
          )}
        >
          {unitForType(meterType)}
        </span>
      )}
    </span>
  );
}
