import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { adminApi, authApi, metersApi, readingsApi } from './demo';
import * as http from './http';
import { makeReport } from '../lib/export';

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('checks passwords and isolates newly registered demo accounts', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const credentials = { username: 'test123', password: 'testing123' };
  await authApi.register({...credentials, email: 'test@example.org', full_name: 'Тест'});
  expect(await metersApi.list()).toEqual([]);
  expect(await readingsApi.listAll()).toEqual([]);
  await authApi.logout();
  await expect(authApi.login({...credentials, password: 'wrong'})).rejects.toThrow();
  expect((await authApi.login(credentials)).username).toBe(credentials.username);
});

const body = {
  request_id: 'fc89f601-71b9-4bf1-9ae5-e4771e1738d7',
  meter_id: 1,
  previous_reading_id: 105,
  recognition_id: null,
  reading_date: '2026-12-19T12:00:00Z',
  final_value: 150,
  allow_decrease: false,
  manual_comment: null,
};

it('sends only allowed fields and does not fall back to demo after HTTP errors', async () => {
  const fetch = vi.fn().mockResolvedValue({
    status: 409, ok: false, json: async () => ({error: {code: 'stale_previous', message: 'Повторите сверку'}}),
  });
  vi.stubGlobal('fetch', fetch);
  await expect(http.readingsApi.create({...body, user_id: 8, recognized_value: 150})).rejects.toMatchObject({
    code: 'stale_previous', status: 409,
  });
  expect(fetch.mock.calls[0][0]).toBe('/api/readings');
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(body);
  expect(localStorage.length).toBe(0);
});

it('does not duplicate a retried reading or overwrite another reading', async () => {
  const reading = await readingsApi.create(body);
  expect((await readingsApi.create(body)).id).toBe(reading.id);
  await expect(readingsApi.create({...body, final_value: 155})).rejects.toThrow();
  await expect(readingsApi.create({...body, request_id: 'second'})).rejects.toMatchObject({code: 'stale_previous'});
  expect((await readingsApi.listForMeter(1))).toHaveLength(6);
});

it('sends the original scale version and stops a manual reading if the scale has changed', async () => {
  const fetch = vi.fn().mockResolvedValue({status: 201, ok: true, json: async () => ({})});
  vi.stubGlobal('fetch', fetch);
  await http.readingsApi.create({...body, expected_scale_version: 3});
  expect(JSON.parse(fetch.mock.calls[0][1].body).expected_scale_version).toBe(3);
  const meter = await metersApi.create({serial_number:'00123', location:'Дом 1', meter_type:'water'});
  const changed = await metersApi.update(meter.id, {decimal_digits:1});
  expect(changed.scale_version).toBe(meter.scale_version+1);
  await expect(readingsApi.create({...body, meter_id:meter.id, previous_reading_id:null,
    expected_scale_version:meter.scale_version})).rejects.toMatchObject({code:'scale_changed'});
  expect(await readingsApi.listForMeter(meter.id)).toHaveLength(0);
});

it('compares calendar days in Moscow and accepts exact growth and interval boundaries', async () => {
  authApi.switchDemoRole('admin');
  const meter = await metersApi.create({serial_number:'007',location:'Дом',meter_type:'water'});
  for (const [date, value] of [['2026-01-01T22:00:00Z',0],['2026-01-22T00:00:00Z',0.1],['2026-02-26T14:00:00Z',0.25]]) {
    const row = await readingsApi.create({meter_id:meter.id, reading_date:date, final_value:value});
    expect(row.anomalies).toEqual([]);
  }
  await adminApi.updateSettings({min_interval_days:20, max_interval_days:35, max_growth_percent:49});
  const [last] = await readingsApi.listForMeter(meter.id);
  expect(last.anomalies.map(a=>a.anomaly_type)).toEqual(['consumption_spike']);
});

it('produces an XLSX archive and escapes CSV text fields', async () => {
  const rows = [{ serial_number:'00123', location:'=A1', manual_comment:'кадр; "1"', anomalies:[], final_value:0 }];
  const read = blob => new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result));
    reader.onerror = reject;
    reader.readAsArrayBuffer(blob);
  });
  const csv = new TextDecoder().decode(await read(await makeReport(rows,'csv')));
  expect(csv).toContain("'=A1");
  expect(csv).toContain('"кадр; ""1"""');
  const xlsx = await read(await makeReport(rows,'xlsx'));
  expect([...xlsx.slice(0,4)]).toEqual([80,75,3,4]);
});
