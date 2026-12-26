import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { metersApi } from '../api/client';
import MetersPage from './MetersPage';

const water = {
  id: 21, meter_type: 'water', serial_number: '000301', location: 'Корпус 18',
  scale_digits: 5, decimal_digits: 3, display_mode: 'drum', owner_name: 'Первый обходчик',
  latest_value: 0, readings_count: 1,
};
const power = {
  ...water, id: 42, meter_type: 'electricity', serial_number: '0055A', location: 'Этаж 8',
  scale_digits: 4, decimal_digits: 0, display_mode: 'multi_dial', owner_name: 'Смена 2',
  latest_value: null, readings_count: 0,
};
const archive = [{ ...water, id: 73, location: 'Старый корпус', archived_at: '2026-10-01' }];
const reload = vi.fn();

function Address() {
  const { search } = useLocation();
  return <div data-testid="url">{search}</div>;
}

function mount(path = '/meters', meters = [water, power], archived = archive) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <MetersPage meters={meters} archive={archived} onDataChanged={reload} />
      <Address />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  reload.mockClear();
});

const rows = () => screen.queryAllByTestId('meter-row');
const change = (element, value) => fireEvent.change(element, {target: {value}});
const add = () => fireEvent.click(screen.getByTestId('add-meter-btn'));
const submit = () => fireEvent.submit(screen.getByTestId('meter-form'));
const editor = () => within(screen.getByRole('dialog'));

it('combines type and case-insensitive search by number, location and owner', () => {
  mount();
  expect(rows()).toHaveLength(2);
  expect(screen.getAllByTestId('meter-row-mobile')).toHaveLength(2);
  expect(within(rows()[0]).getByText(/0,000 м³/)).toBeTruthy();
  expect(within(rows()[1]).getByRole('link', {name: 'Снять показания'}).getAttribute('href'))
    .toBe('/scan?meterId=42&camera=1');
  const search = screen.getByLabelText('Поиск приборов');
  for (const q of ['0055a', '  ЭТАЖ ', 'смена']) {
    change(search, q);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain('0055A');
  }
  fireEvent.click(screen.getByRole('button', {name: 'Вода'}));
  expect(rows()).toHaveLength(0);
  expect(screen.getByText(/Ничего не найдено/)).toBeTruthy();
  change(search, '');
  expect(rows()).toHaveLength(1);
  expect(rows()[0].textContent).toContain('000301');
  fireEvent.click(screen.getByRole('button', {name: 'Электроэнергия'}));
  expect(rows()[0].textContent).toContain('0055A');
  fireEvent.click(screen.getByRole('button', {name: 'Все'}));
  expect(rows()).toHaveLength(2);
});

it('opens and closes the archive without write actions', () => {
  mount();
  fireEvent.click(screen.getByRole('link', {name: /Архив.*1/}));
  expect(rows()).toHaveLength(1);
  expect(rows()[0].textContent).toContain('Старый корпус');
  expect(screen.getByRole('link', {name: 'История'}).getAttribute('href')).toBe('/history?meterId=73');
  expect(screen.queryByTestId('edit-meter-btn')).toBeNull();
  expect(screen.queryByTestId('add-meter-btn')).toBeNull();
  expect(screen.queryByTestId('delete-meter-btn')).toBeNull();
  expect(screen.queryByRole('link', {name: 'Снять показания'})).toBeNull();
  fireEvent.click(screen.getByRole('link', {name: 'К приборам'}));
  expect(rows()).toHaveLength(2);
});

it('distinguishes empty archive from empty active directory', () => {
  const view = mount('/meters?archive=1', [], []);
  expect(screen.getByText(/Архив пуст/)).toBeTruthy();
  view.unmount();
  mount('/meters', [], []);
  expect(screen.getByText(/Добавьте первый счётчик/)).toBeTruthy();
});

it('opens ?add=1, handles cancel and submits a trimmed new meter without losing leading zeros', async () => {
  const create = vi.spyOn(metersApi, 'create').mockResolvedValue(power);
  mount('/meters?add=1');
  fireEvent.click(editor().getByRole('button', {name: 'Отмена'}));
  expect(screen.queryByTestId('meter-form')).toBeNull();
  expect(screen.getByTestId('url').textContent).not.toContain('add');
  expect(create).not.toHaveBeenCalled();
  add();
  change(screen.getByLabelText('Тип ресурса'), 'electricity');
  change(screen.getByLabelText('Индикация'), 'multi_dial');
  change(screen.getByTestId('meter-serial-input'), ' 001212 ');
  change(screen.getByTestId('meter-location-input'), ' Подвал 3 ');
  change(screen.getByLabelText('Целых разрядов'), '6');
  change(screen.getByLabelText('Дробных разрядов'), '0');
  submit();
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(create).toHaveBeenCalledExactlyOnceWith({
    serial_number: '001212', location: 'Подвал 3', meter_type: 'electricity',
    scale_digits: 6, decimal_digits: 0, display_mode: 'multi_dial',
  });
  expect(screen.queryByTestId('meter-form')).toBeNull();
});

it('protects the scale for meters with readings and keeps failures editable', async () => {
  const update = vi.spyOn(metersApi, 'update')
    .mockRejectedValueOnce(new Error('Ошибка сохранения')).mockResolvedValue(water);
  mount();
  fireEvent.click(within(rows()[0]).getByTestId('edit-meter-btn'));
  expect(screen.getByTestId('meter-serial-input').disabled).toBe(true);
  expect(screen.getByLabelText('Целых разрядов').disabled).toBe(true);
  change(screen.getByTestId('meter-location-input'), 'Новый адрес');
  submit();
  expect(await screen.findByText('Ошибка сохранения')).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
  expect(screen.getByTestId('meter-location-input').value).toBe('Новый адрес');
  submit();
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(update).toHaveBeenLastCalledWith(21, {location: 'Новый адрес'});
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(within(rows()[1]).getByTestId('edit-meter-btn'));
  change(screen.getByTestId('meter-serial-input'), '0056B');
  submit();
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
  expect(update).toHaveBeenLastCalledWith(42, {
    serial_number: '0056B', location: 'Этаж 8', meter_type: 'electricity',
    scale_digits: 4, decimal_digits: 0, display_mode: 'multi_dial',
  });
});

it.each([[0, 21, 'В архив'], [1, 42, 'Удалить']])('confirms removal of row %i and reloads once', async (i, id, label) => {
  const remove = vi.spyOn(metersApi, 'remove')
    .mockRejectedValueOnce(new Error('Проверьте соединение')).mockResolvedValue({archived: i === 0});
  mount();
  const open = () => fireEvent.click(within(rows()[i]).getByTestId('delete-meter-btn'));
  open();
  fireEvent.click(editor().getByRole('button', {name: 'Отмена'}));
  expect(remove).not.toHaveBeenCalled();
  open();
  fireEvent.click(editor().getByRole('button', {name: label}));
  expect(await screen.findByText('Проверьте соединение')).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
  fireEvent.click(editor().getByRole('button', {name: label}));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(remove).toHaveBeenLastCalledWith(id);
  expect(screen.queryByRole('dialog')).toBeNull();
});
