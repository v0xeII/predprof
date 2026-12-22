import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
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
  render(<MemoryRouter><DashboardPage meters={meters} readings={await readingsApi.listAll()} /></MemoryRouter>);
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
