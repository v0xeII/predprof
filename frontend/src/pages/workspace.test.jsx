import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { ThemeButton } from '../components/ThemeButton';
import { parseScale } from '../lib/readScale';
import DashboardPage from './DashboardPage';
import ScanPage from './ScanPage';
import { DEMO_METERS } from '../api/mockData';
import { readingsApi } from '../api/client';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.theme;
  localStorage.clear();
});

function mount(page) {
  return render(<MemoryRouter>{page}</MemoryRouter>);
}

it('counts each meter once per month and filters readings that need review', async () => {
  const readings = await readingsApi.listAll();
  render(<MemoryRouter initialEntries={['/?month=2026-12']}>
    <DashboardPage meters={DEMO_METERS.slice(0, 3)} readings={readings} />
  </MemoryRouter>);
  expect(screen.getByText('3 из 3')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /На проверку/ }));
  const ledger = within(screen.getByRole('region', { name: 'Журнал показаний' }));
  expect(ledger.getByText(/Профсоюзная/)).toBeTruthy();
  expect(ledger.getByRole('link', { name: /Снять показания.*Профсоюзная/ }).getAttribute('href')).toBe('/scan?meterId=1&camera=1');
  expect(screen.queryByText(/Вавилова/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Предыдущий месяц' }));
  expect(ledger.getByText(/Вавилова/)).toBeTruthy();
  expect(screen.queryByText(/Расход вырос/)).toBeNull();
});

it('keeps the original and the corrected decimal value separately across tab changes', async () => {
  const draft = { current: null };
  const page = <ScanPage draft={draft} meters={DEMO_METERS} readings={[]} onDataChanged={vi.fn()} />;
  const view = mount(page);
  const field = await screen.findByLabelText('Показание, м³');
  expect(field.value).toBe('');
  fireEvent.change(screen.getByLabelText('Сценарий демо'), { target: { value: 'ok' } });
  await screen.findByText(/уверенность/);
  const original = Number(field.value.replace(',', '.'));
  fireEvent.change(field, { target: { value: '162,123' } });
  view.unmount();
  mount(page);
  const restored = await screen.findByLabelText('Показание, м³');
  expect(restored.value).toBe('162,123');
  const save = vi.spyOn(readingsApi, 'create').mockResolvedValue({});
  fireEvent.submit(restored.form);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      recognized_value: original,
      final_value: 162.123,
      is_manual_override: true,
    }),
  );
  await waitFor(() => expect(draft.current).toBeNull());
});

it('reads the whole drum using the configured precision and rejects partial or multiline results', () => {
  const meter = { scale_digits: 5, decimal_digits: 3 };
  expect(parseScale('00157 827\n', meter)).toBe(157.827);
  expect(parseScale('157,827', meter)).toBe(157.827);
  expect(parseScale('0015782', meter)).toBeNull();
  expect(parseScale('00157\n827', meter)).toBeNull();
  expect(parseScale('157,82', meter)).toBeNull();
  expect(parseScale('00157', { ...meter, decimal_digits: 0 })).toBe(157);
});

it('lets the reader enter a value without inventing a recognition result', async () => {
  const draft = { current: null };
  mount(<ScanPage draft={draft} meters={DEMO_METERS} readings={[]} onDataChanged={vi.fn()} />);
  const field = screen.getByLabelText('Показание, м³');
  const save = vi.spyOn(readingsApi, 'create').mockResolvedValue({});
  fireEvent.change(field, { target: { value: '164,1234' } });
  fireEvent.submit(field.form);
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: '164,123' } });
  fireEvent.submit(field.form);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ recognized_value: null, final_value: 164.123, is_manual_override: true }),
  );
  await waitFor(() => expect(draft.current).toBeNull());
});

it('follows device theme until the user chooses a preference', () => {
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const view = mount(<ThemeButton />);
  expect(document.documentElement.dataset.theme).toBe('dark');
  fireEvent.click(screen.getByLabelText('Светлая тема'));
  expect(localStorage.getItem('theme')).toBe('light');
  view.unmount();
  mount(<ThemeButton />);
  expect(document.documentElement.dataset.theme).toBe('light');
});
