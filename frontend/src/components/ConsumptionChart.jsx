import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Clock3, TrendingUp } from 'lucide-react';
import { formatRuNumber } from '../lib/utils';

// Верхняя граница покрывает все столбцы и порог. Нулевой ряд остаётся на оси.
function axisStep(data, threshold) {
  const peak = data.reduce((max, row) => Math.max(max, row.delta ?? 0), threshold ?? 0);
  if (!peak) return 1;
  const power = 10 ** Math.floor(Math.log10(peak / 4));
  return power * ([1, 2, 2.5, 4, 5].find(step => step * power * 4 >= peak) ?? 10);
}

function tick(value) {
  return value.toLocaleString('ru-RU', Math.abs(value) >= 10000
    ? {notation: 'compact', maximumFractionDigits: 2}
    : {maximumFractionDigits: 6});
}

function navigateBar(event) {
  const { currentTarget: bar, key } = event;
  const next = {
    ArrowLeft: bar.previousElementSibling,
    ArrowRight: bar.nextElementSibling,
    Home: bar.parentElement.firstElementChild,
    End: bar.parentElement.lastElementChild,
  }[key];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

export function ConsumptionChart({ data, threshold, decimals, unit, selected, onSelect }) {
  const scroll = useRef(null);
  const [range, setRange] = useState(null);
  const step = axisStep(data, threshold);
  const percent = value => (value / (step * 4)) * 100 + '%';
  const sameYear = data[0]?.fullDate.slice(-4) === data.at(-1)?.fullDate.slice(-4);

  function showRange(viewport) {
    const column = viewport.firstElementChild?.getBoundingClientRect().width;
    if (!column) return;
    const count = Math.round(viewport.clientWidth / column);
    const start = Math.round(viewport.scrollLeft / column);
    setRange(previous => previous?.start === start && previous.count === count
      ? previous : { start, count });
  }

  useLayoutEffect(() => {
    const viewport = scroll.current;
    // Учитываем и подписи годов, и длинные дробные числа. Окно всегда
    // начинается с целой даты, выбранный столбец остаётся в поле зрения.
    function resize() {
      if (!viewport.clientWidth) return;
      let minimum = viewport.clientWidth < 480 ? 54 : 80;
      for (const label of viewport.querySelectorAll('strong, .chart-period-key')) {
        minimum = Math.max(minimum, label.offsetWidth + 8);
      }
      const count = Math.min(data.length, Math.max(1, Math.floor(viewport.clientWidth / minimum)));
      viewport.style.setProperty('--period-size', 100 / count + '%');
      const target = viewport.querySelector('[aria-current="true"]');
      viewport.scrollLeft = target ? target.offsetLeft : viewport.scrollWidth;
      showRange(viewport);
    }
    resize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(resize);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [data, selected]);

  return (
    <div className="consumption-chart">
      <div className="chart-axis" aria-hidden="true">
        {[4, 3, 2, 1, 0].map(n => <span key={n}>{tick(step * n)}</span>)}
      </div>
      <div className="chart-area">
        <svg role="img" aria-label="Динамика потребления" className="chart-grid" width="100%" height="100%">
          {[0, 25, 50, 75, 100].map(level => (
            <line key={level} x2="100%" y1={level + '%'} y2={level + '%'}
              stroke="var(--color-border)" />
          ))}
        </svg>
        <div className="chart-scroll" ref={scroll} onScroll={event => showRange(event.currentTarget)}>
          {data.map((row, index) => {
            const reset = row.delta == null;
            const exact = reset ? 'сброс' : formatRuNumber(row.delta, decimals) + ' ' + unit;
            const issues = [];
            if (row.isSpike) issues.push('рост расхода выше порога');
            if (row.period) issues.push(row.period);
            const label = row.fullDate + ', ' + exact + (issues.length ? ', отклонение — ' + issues.join(', ') : '');
            return (
              <button type="button" className="chart-period" key={row.id}
                aria-label={'Открыть замер ' + label} title={label}
                aria-current={row.id === selected ? 'true' : undefined}
                onKeyDown={navigateBar} onClick={() => onSelect(row.id)}>
                <span className="chart-column" data-spike={row.isSpike} data-reset={reset}
                  style={{ height: percent(row.delta ?? 0) }}>
                  <strong>{reset ? 'Сброс' : formatRuNumber(row.delta, decimals)}</strong>
                </span>
                {threshold != null && index === data.length - 1 && (
                  <span className="chart-limit" aria-hidden="true" style={{ bottom: percent(threshold) }} />
                )}
                <span className="chart-period-key">
                  <span className="chart-date">{sameYear ? row.fullDate.slice(0, 5) : row.fullDate}</span>
                  {row.isSpike && <TrendingUp aria-hidden="true" size={15} />}
                  {row.period && <Clock3 aria-hidden="true" size={14} />}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      {range && range.count < data.length && (
        <div className="chart-nav">
          <button type="button" aria-label="Предыдущие замеры" disabled={range.start <= 0}
            onClick={() => { scroll.current.scrollLeft -= scroll.current.clientWidth; }}>
            <ChevronLeft size={18} />
          </button>
          <span>{range.start + 1}{range.count > 1 && '–' + (range.start + range.count)} из {data.length}</span>
          <button type="button" aria-label="Следующие замеры" disabled={range.start + range.count >= data.length}
            onClick={() => { scroll.current.scrollLeft += scroll.current.clientWidth; }}>
            <ChevronRight size={18} />
          </button>
        </div>
      )}
    </div>
  );
}
