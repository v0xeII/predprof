import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readingsApi, metersApi, adminApi, authApi } from '../api/client';
import ScanPage from './ScanPage';
import MeterHistoryPage from './MeterHistoryPage';
import DashboardPage from './DashboardPage';
import MetersPage from './MetersPage';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const create = (value, extra = {}) => readingsApi.create({
  meter_id: 1, reading_date: '2026-12-19T12:00:00Z', final_value: value, ...extra,
});

it('shows both the consumption spike and the time between readings in the route', async () => {
  const meter = await metersApi.get(1);
  const reading = {
    id: 8, meter_id: meter.id, reading_date: '2026-03-08', final_value: 126, consumption_delta: 16,
    anomalies: [
      { anomaly_type: 'period_too_long', severity: 'warning', details: { interval_days: 36 } },
      { anomaly_type: 'consumption_spike', severity: 'critical', details: { growth_percent: 60.5 } },
    ],
  };
  render(<MemoryRouter initialEntries={['/?month=2026-03']}><DashboardPage meters={[meter]} readings={[reading]} /></MemoryRouter>);
  const status = screen.getByText('Расход вырос на 60,5%').closest('.status.check');
  expect(status).not.toBeNull();
  expect(status.contains(screen.getByText('Интервал 36 дн.'))).toBe(true);
});

it('selects only the requested reading in a notification link', async () => {
  const meter = await metersApi.get(1);
  const readings = await readingsApi.listForMeter(1);
  const target = readings.at(-1);
  const view = render(<MemoryRouter initialEntries={['/history?meterId=1&readingId=' + target.id]}>
    <MeterHistoryPage meters={[meter]} readings={readings} />
  </MemoryRouter>);
  const highlighted = view.container.querySelector('.history-data tr[aria-current="true"]');
  expect(highlighted).toBe(view.container.querySelector('.history-data tbody tr:last-child'));
  expect(highlighted).not.toBeNull();
  expect(highlighted.querySelector('.record-meter').textContent).toContain(meter.serial_number);
  expect(view.container.querySelectorAll('.record-meter')).toHaveLength(1);
  view.rerender(<MemoryRouter>
    <MeterHistoryPage meters={[meter]} readings={readings.filter(r => r.id !== target.id)} />
  </MemoryRouter>);
  expect(view.container.querySelector('[aria-current="true"]')).toBeNull();
});

it.each([['scan', ScanPage], ['history', MeterHistoryPage]])('rejects unknown meter links in %s', async (_, Page) => {
  render(<MemoryRouter initialEntries={['/?meterId=999']}>
    <Page meters={await metersApi.list()} readings={[]} draft={{ current: null }} />
  </MemoryRouter>);
  expect(screen.getByText(/Прибор не найден/)).toBeTruthy();
  expect(screen.queryByLabelText('Показание, м³')).toBeNull();
});

it('uses the highest id on the same day and starts a fresh series after a reset', async () => {
  await create(158.1);
  const reset = await create(8, {allow_decrease: true, manual_comment: 'Сброс'});
  expect(reset.consumption_delta).toBeNull();
  expect(reset.anomalies.map(a => a.anomaly_type)).toContain('decreasing_value');
  expect((await readingsApi.listForMeter(1))[0].id).toBe(reset.id);
  const meters = [await metersApi.get(1)];
  expect(meters[0].latest_value).toBe(8);
  render(<MemoryRouter initialEntries={['/?month=2026-12']}><DashboardPage meters={meters} readings={await readingsApi.listAll()} /></MemoryRouter>);
  expect(screen.getByText(/Снижение/)).toBeTruthy();
  expect((await create(12)).consumption_delta).toBe(4);
  await expect(create(14, {reading_date:'2026-12-18T12:00:00Z'})).rejects.toThrow();
});

it('limits demo readings to accessible meters and protects the last admin', async () => {
  const ids = (await metersApi.list()).map(m => m.id);
  expect((await readingsApi.listAll()).every(r => ids.includes(r.meter_id))).toBe(true);
  await expect(readingsApi.listForMeter(4)).rejects.toThrow();
  const admin = authApi.switchDemoRole('admin');
  await expect(adminApi.updateUser(admin.id, {is_blocked:true})).rejects.toThrow();
  await expect(adminApi.updateUser(admin.id, {role:'user'})).rejects.toThrow();
});

it('includes every row in the summary even above 50', async () => {
  authApi.switchDemoRole('admin');
  for (let i=0; i<35; i++) await create(160+i);
  const report = await adminApi.getSummaryReport();
  expect(report.rows.length).toBeGreaterThan(50);
  expect(report.rows.length).toBe(report.total_readings);
});

it('keeps archive history readable but excludes it from the route', async () => {
  await metersApi.remove(1);
  expect((await metersApi.list()).some(m => m.id===1)).toBe(false);
  expect((await metersApi.list({archived:true})).map(m => m.id)).toEqual([1]);
  expect((await readingsApi.listForMeter(1)).length).toBeGreaterThan(0);
  await expect(create(200)).rejects.toThrow();
});

it('does not resubmit a saved draft when refresh fails', async () => {
  const draft={current:null};
  const save = vi.spyOn(readingsApi,'create').mockResolvedValue({id: 55});
  const refresh = vi.fn().mockRejectedValue(new Error('offline'));
  render(<MemoryRouter><ScanPage meters={await metersApi.list()} readings={[]}
    onDataChanged={refresh} draft={draft} /></MemoryRouter>);
  const field = screen.getByLabelText('Показание, м³');
  fireEvent.change(field, {target:{value:'165'}});
  fireEvent.submit(field.form);
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(draft.current).toBeNull();
  expect(save).toHaveBeenCalledTimes(1);
});

it('retries the original request after losing its response even if history has refreshed', async () => {
  const meter = await metersApi.get(1);
  const draft = { current: null };
  const lost = Object.assign(new Error('Нет подтверждения'), { status: 503 });
  const save = vi.spyOn(readingsApi, 'create').mockRejectedValueOnce(lost).mockResolvedValue({ id: 55 });
  const refresh = vi.fn();
  const page = readings => <MemoryRouter><ScanPage meters={[meter]} readings={readings}
    onDataChanged={refresh} draft={draft} /></MemoryRouter>;
  const form = render(page([]));
  const field = screen.getByLabelText('Показание, м³');
  fireEvent.change(field, { target: { value: '0' } });
  fireEvent.submit(field.form);
  await screen.findByRole('alert');
  const first = save.mock.calls[0][0];
  expect(first).toMatchObject({ final_value: 0, previous_reading_id: null });
  expect(first.request_id).toBeTruthy();
  form.unmount();
  // Сохранённое число уже есть в истории, хотя у формы нет ответа POST.
  render(page([{ ...first, id: 55 }]));
  fireEvent.submit(screen.getByLabelText('Показание, м³').form);
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[1][0]).toEqual(first);
  expect(draft.current).toBeNull();
});

it('creates a new request only for a changed form and lets the user resolve a stale reading', async () => {
  const meter = await metersApi.get(1);
  const draft = { current: null };
  const lost = Object.assign(new Error('Нет подтверждения'), { status: 503 });
  const stale = Object.assign(new Error('Сверьте замер'), { status: 409, code: 'stale_previous' });
  const save = vi.spyOn(readingsApi, 'create')
    .mockRejectedValueOnce(lost).mockRejectedValueOnce(stale).mockResolvedValue({ id: 8 });
  const refresh = vi.fn().mockResolvedValue(null);
  const view = readings => <MemoryRouter><ScanPage meters={[meter]} readings={readings}
    onDataChanged={refresh} draft={draft} /></MemoryRouter>;
  const page = render(view([]));
  const field = screen.getByLabelText('Показание, м³');
  fireEvent.change(field, { target: { value: '101' } });
  fireEvent.submit(field.form);
  await screen.findByRole('button', { name: 'Повторить отправку' });
  fireEvent.change(field, { target: { value: '102' } });
  expect(screen.getByRole('link', { name: 'историю прибора' }).getAttribute('href')).toBe('/history?meterId=1');
  expect(screen.queryByRole('button', { name: 'Повторить отправку' })).toBeNull();
  fireEvent.submit(field.form);
  await screen.findByText('Сверьте замер');
  const first = save.mock.calls[0][0];
  const second = save.mock.calls[1][0];
  expect(second.final_value).toBe(102);
  expect(second.request_id).not.toBe(first.request_id);
  expect(refresh).toHaveBeenCalledTimes(1);
  page.rerender(view([{ ...first, id: 7 }]));
  fireEvent.submit(field.form);
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[2][0]).toMatchObject({ final_value: 102, previous_reading_id: 7 });
  expect(save.mock.calls[2][0].request_id).not.toBe(second.request_id);
});

it('keeps the original request for each photo after switching between failed uploads', async () => {
  const meter = await metersApi.get(1);
  const queue = ['100', '110'].map((value, i) => ({
    value, localId: String(i), file: { name: i + '.jpg', size: 20 * 1024 * 1024 },
    date: '2026-01-0' + (i + 1), comment: '', recognized_value: Number(value), ok: true,
  }));
  const draft = { current: { meterId: meter.id, queue } };
  const outage = Object.assign(new Error('Повторите попытку'), { status: 503 });
  const save = vi.spyOn(readingsApi, 'create').mockRejectedValue(outage);
  render(<MemoryRouter><ScanPage meters={[meter]} readings={[]} draft={draft} onDataChanged={vi.fn()} /></MemoryRouter>);
  for (const index of [1, 2, 1, 2]) {
    fireEvent.click(screen.getByRole('button', { name: 'Фото ' + index }));
    fireEvent.submit(screen.getByLabelText('Показание, м³').form);
    await screen.findByRole('button', { name: 'Повторить отправку' });
  }
  expect(save).toHaveBeenCalledTimes(4);
  expect(save.mock.calls[0][0].request_id).not.toBe(save.mock.calls[1][0].request_id);
  expect(save.mock.calls[2]).toEqual(save.mock.calls[0]);
  expect(save.mock.calls[3]).toEqual(save.mock.calls[1]);
});

it('does not clear another draft when a response arrives after leaving the form', async () => {
  const draft = { current: null };
  const meters = await metersApi.list();
  let resolve;
  const delayed = {promise: new Promise(done => { resolve = done; })};
  vi.spyOn(readingsApi, 'create').mockReturnValue(delayed.promise);
  const first = render(<MemoryRouter><ScanPage meters={meters} readings={[]}
    onDataChanged={vi.fn()} draft={draft} /></MemoryRouter>);
  const value = screen.getByLabelText('Показание, м³');
  fireEvent.change(value, {target: {value:'101'}});
  fireEvent.submit(value.form);
  first.unmount();
  draft.current = null;
  render(<MemoryRouter><ScanPage meters={[meters[1]]} readings={[]}
    onDataChanged={vi.fn()} draft={draft} /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('Показание, кВт·ч'), {target:{value:'338,1'}});
  await act(async () => resolve({id: 55}));
  expect(draft.current?.meterId).toBe(meters[1].id);
  expect(draft.current?.queue[0].value).toBe('338,1');
});

it('removes just the confirmed photo even while the batch is off screen', async () => {
  let resolve;
  const delayed = {promise: new Promise(done => { resolve = done; })};
  const save = vi.spyOn(readingsApi, 'create').mockReturnValue(delayed.promise);
  const queue = ['100', '111'].map((value, i) => ({
    value, localId: String(i), file: {name: i + '.jpg', size: 20 * 1024 * 1024},
    date: '2026-01-0' + (i + 1), comment: '', recognized_value: i === 0 ? 100 : 110, ok: true,
  }));
  const draft = {current:{meterId: 1, queue}};
  const page = <MemoryRouter><ScanPage meters={await metersApi.list()} readings={[]}
    onDataChanged={vi.fn()} draft={draft} /></MemoryRouter>;
  const first = render(page);
  fireEvent.submit(screen.getByLabelText('Показание, м³').form);
  first.unmount();
  const during = render(page);
  expect(screen.getByLabelText('Показание, м³').disabled).toBe(true);
  during.unmount();
  await act(async () => resolve({id: 53}));
  render(page);
  expect(screen.getByLabelText('Показание, м³').value).toBe('111');
  expect(draft.current.queue).toHaveLength(1);
  expect(save).toHaveBeenCalledTimes(1);
});

it('creates meters with leading zeros and keeps duplicate errors in the dialog', async () => {
  const reload = vi.fn();
  render(<MemoryRouter><MetersPage meters={await metersApi.list()} onDataChanged={reload}/></MemoryRouter>);
  const add = () => {
    fireEvent.click(screen.getByTestId('add-meter-btn'));
    fireEvent.change(screen.getByTestId('meter-serial-input'), {target:{value:'0012'}});
    fireEvent.change(screen.getByTestId('meter-location-input'), {target:{value:'Дом'}});
    fireEvent.submit(screen.getByTestId('meter-form'));
  };
  add();
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect((await metersApi.list()).at(-1).serial_number).toBe('0012');
  add();
  expect(await screen.findByText(/уже существует/)).toBeTruthy();
  expect(reload).toHaveBeenCalledTimes(1);
});
