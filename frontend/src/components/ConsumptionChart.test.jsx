import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import MeterHistoryPage from '../pages/MeterHistoryPage';

afterEach(cleanup);

const meter = {
  id: 8, serial_number: '000123', location: 'Кухня', meter_type: 'water',
  display_mode: 'drum', scale_digits: 5, decimal_digits: 3,
};
const reading = (id, reading_date, final_value, consumption_delta = null, anomalies = []) => ({
  id, meter_id: meter.id, reading_date, final_value, consumption_delta, anomalies,
});
const initial = reading(1, '2026-01-01', 100);
const next = reading(2, '2026-01-31', 110, 10);
const last = reading(3, '2026-03-08', 126, 16, [
  {anomaly_type: 'consumption_spike', severity: 'critical', message: 'Рост на 60%'},
]);

function history(readings, settings) {
  return render(<MemoryRouter initialEntries={['/history']}>
    <MeterHistoryPage meters={[meter]} readings={readings} settings={settings} onDataChanged={vi.fn()} />
  </MemoryRouter>);
}

it('links chronological bars to the corresponding rows even when the table is reversed', () => {
  const view = history([last, initial, next]);
  expect(screen.getByRole('img', {name: 'Динамика потребления'})).toBeTruthy();
  const bars = screen.getAllByRole('button', {name: /Открыть замер/});
  expect(bars).toHaveLength(2);
  expect(bars[0].getAttribute('aria-label')).toContain('31.01.2026');
  expect(bars[1].getAttribute('aria-label')).toContain('16,000 м³');
  expect(bars[1].getAttribute('aria-label')).toContain('отклонение');
  expect(screen.getByText(/Порог на 08.03.2026 · 15 м³/)).toBeTruthy();
  expect(bars[0].querySelector('.chart-limit')).toBeNull();
  expect(bars[1].querySelector('.chart-limit')).not.toBeNull();
  fireEvent.keyDown(bars[0], {key: 'ArrowRight'});
  expect(document.activeElement).toBe(bars[1]);
  fireEvent.click(bars[0]);
  const selected = view.container.querySelector('.history-data tr[aria-current="true"]');
  expect(within(selected).getByText('31.01.2026')).toBeTruthy();
  expect(within(selected).getByText('10,000')).toBeTruthy();
});

it('keeps a zero, a reset and the first period after a reset distinct on the chart', () => {
  const zero = reading(4, '2026-03-15', 126, 0);
  const reset = reading(5, '2026-03-15', 0);
  const small = reading(6, '2026-04-15', 0.001, 0.001);
  const view = history([small, reset, last, initial, zero, next]);
  const bars = screen.getAllByRole('button', {name: /Открыть замер/});
  expect(bars).toHaveLength(5);
  expect(bars[2].getAttribute('aria-label')).toContain('0,000 м³');
  expect(bars[3].getAttribute('aria-label')).toContain('сброс');
  expect(bars[4].getAttribute('aria-label')).toContain('0,001 м³');
  expect(screen.queryByText(/Порог на /)).toBeNull();
  fireEvent.click(bars[3]);
  const selected = view.container.querySelector('.history-data tr[aria-current="true"]');
  expect(selected.querySelector('td[data-label="Расход"]').textContent).toBe('—');
});

it('does not draw a threshold for a first reading or a zero base', () => {
  const view = history([initial]);
  expect(screen.getByText(/нужно минимум два/)).toBeTruthy();
  expect(screen.queryByRole('img', {name: 'Динамика потребления'})).toBeNull();
  view.unmount();
  history([initial, reading(2, '2026-01-31', 100, 0), reading(3, '2026-02-28', 100, 0)]);
  expect(screen.getAllByRole('button', {name: /Открыть замер/})).toHaveLength(2);
  expect(screen.queryByText(/Порог на /)).toBeNull();
  expect(document.querySelector('.consumption-chart').innerHTML).not.toMatch(/NaN|Infinity/);
});

it('distinguishes the same day and month in different Moscow years', () => {
  const view = history([
    reading(1, '2025-11-30T12:00:00Z', 1),
    reading(2, '2025-12-31T20:50:00Z', 2, 1),
    reading(3, '2026-12-31T20:50:00Z', 3, 1),
  ]);
  expect(Array.from(view.container.querySelectorAll('.chart-date'), node => node.textContent))
    .toEqual(['31.12.2025', '31.12.2026']);
});

it('различает короткий интервал, рост, обе метки и обычный расход', () => {
  const period = {anomaly_type: 'period_too_long', message: 'Прошло 36 дней'};
  const early = {anomaly_type: 'period_too_short', message: 'Прошло 2 дня'};
  const mixed = { ...last, anomalies: [...last.anomalies, period] };
  history([initial, next, mixed, reading(4, '2026-03-10', 127, 1, [early]), reading(5, '2026-04-10', 143, 16, last.anomalies)]);
  const bars = screen.getAllByRole('button', {name: /Открыть замер/});
  expect(bars[0].querySelectorAll('svg')).toHaveLength(0);
  expect(bars[1].querySelectorAll('svg')).toHaveLength(2);
  expect(bars[1].getAttribute('aria-label')).toContain('рост расхода выше порога, долгий интервал');
  expect(bars[2].getAttribute('aria-label')).toContain('короткий интервал');
  expect(bars[2].getAttribute('aria-label')).not.toContain('рост');
  expect(bars[3].getAttribute('aria-label')).not.toContain('интервал');
  expect(screen.getByText('Интервал вне нормы')).toBeTruthy();
  expect(screen.getByText('Рост выше порога')).toBeTruthy();
});

it('подчёркивает изменённую цифру в исходном числе, отличая её от сохранённой', () => {
  const corrected = {...last, recognized_value: 125, is_manual_override: true};
  const view = history([initial, next, corrected]);
  const selected = view.container.querySelector('.history-data tbody tr');
  expect(selected.querySelector('.record-value').textContent).toBe('126,000 м³');
  expect(selected.querySelector('.record-source mark').textContent).toBe('5');
  expect(selected.querySelector('.record-source').textContent).toContain('125,000 м³');
  expect(selected.querySelector('.record-delta').textContent).toBe('16,000 м³');
  expect(selected.querySelector('.record-value mark')).toBeNull();
});
