import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import DashboardPage from './DashboardPage';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-01T10:00:00Z'));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const meters = [
  { id: 1, serial_number: '000123', location: 'Лесная, 7', meter_type: 'water', decimal_digits: 3 },
  { id: 2, serial_number: '000456', location: 'Лесная, 9', meter_type: 'electricity', decimal_digits: 1 },
];
const readings = [
  { meter_id: 1, id: 104, reading_date: '2026-10-31T21:00:00Z', final_value: 128.63 },
  { meter_id: 1, id: 103, reading_date: '2026-11-01T10:00:00Z', final_value: 120 },
  { meter_id: 1, id: 105, reading_date: '2026-12-01T10:00:00Z', final_value: 142.88 },
  { meter_id: 3, id: 106, reading_date: '2027-01-02T10:00:00Z', final_value: 152 },
];

function Navigation() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return <>
    <output data-testid="path">{pathname + search}</output>
    <button onClick={() => navigate(-1)}>Назад</button>
  </>;
}

function view(path = '/?month=2026-12', id = 1, role = 'user', draft = { current: null }) {
  return <MemoryRouter initialEntries={[path]}>
    <Navigation />
    <Routes>
      <Route path="/" element={<DashboardPage meters={meters} readings={readings} draft={draft} user={{ id, role }} />} />
      <Route path="/scan" element={<p>Съёмка</p>} />
      <Route path="/history" element={<p>История</p>} />
    </Routes>
  </MemoryRouter>;
}

const search = () => screen.getByLabelText(/Поиск по адресу/);
const row = id => screen.getByRole('link', { name: new RegExp(id) });
const path = () => screen.getByTestId('path').textContent;

it('в полночь по Москве открывает новый месяц, а выбранный вручную сохраняет', () => {
  vi.setSystemTime(new Date('2026-12-31T20:59:59Z'));
  render(view('/'));
  const picker = screen.getByLabelText('Месяц обхода');
  expect(picker.value).toBe('2026-12');
  vi.setSystemTime(new Date('2026-12-31T21:00:00Z'));
  act(() => window.dispatchEvent(new Event('focus')));
  expect(picker.value).toBe('2027-01');
  expect(screen.getByText('0 из 2')).toBeTruthy();
  expect(screen.getByLabelText('Следующий месяц').disabled).toBe(true);
  expect(row('000123').textContent).toContain('Было 142,880 м³');
  fireEvent.change(picker, { target: { value: '2026-11' } });
  vi.setSystemTime(new Date('2027-01-31T21:00:00Z'));
  act(() => window.dispatchEvent(new Event('focus')));
  expect(picker.value).toBe('2026-11');
  expect(row('000123').getAttribute('href')).toBe('/history?meterId=1&readingId=104');
});

it('показывает отклонения прошлого месяца отдельно от нового обхода', () => {
  const alert = { ...readings[2], anomalies: [{ anomaly_type: 'decreasing_value' }] };
  render(
    <MemoryRouter>
      <DashboardPage meters={meters} readings={[alert, { ...alert, id: 100 }, { ...alert, meter_id: 3 }]} />
    </MemoryRouter>
  );
  expect(screen.getByText('0 из 2')).toBeTruthy();
  const shortcut = screen.getByRole('link', { name: /Декабрь · 1 отклонение/ });
  expect(shortcut.getAttribute('href')).toBe('/?month=2026-12&status=check');
  fireEvent.click(shortcut);
  expect(screen.getByText('Снижение показания')).toBeTruthy();
  expect(row('000123').getAttribute('href')).toBe('/history?meterId=1&readingId=105');
  expect(screen.queryByText('Ввести вручную')).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: 'К январю 2027' }));
  expect(screen.getByText('0 из 2')).toBeTruthy();
});

it('показывает московский день замера, единицы и нулевой расход', () => {
  render(
    <MemoryRouter initialEntries={['/?month=2026-11']}>
      <DashboardPage meters={meters} readings={[{ ...readings[0], consumption_delta: 0 }]} />
    </MemoryRouter>
  );
  const item = row('000123');
  expect(item.querySelector('time').dateTime).toBe('2026-11-01');
  expect(item.textContent).toContain('01.11.2026');
  expect(item.textContent).toContain('Показание 128,630 м³');
  expect(item.textContent).toContain('Расход 0,000 м³');
  expect(row('000456').querySelector('time')).toBeNull();
});

it('закрывает мобильный поиск по Escape и оставляет активным фильтр ресурса', () => {
  render(view('/?month=2026-11&resource=water'));
  const trigger = screen.getByLabelText('Открыть поиск');
  fireEvent.click(trigger);
  expect(document.activeElement).toBe(search());
  fireEvent.change(search(), { target: { value: 'нет совпадений' } });
  expect(screen.queryByRole('link', { name: /000123/ })).toBeNull();
  fireEvent.keyDown(search(), { key: 'Escape' });
  expect(search().value).toBe('');
  expect(document.activeElement).toBe(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(path()).toBe('/?month=2026-11&resource=water');
  expect(row('000123').getAttribute('href')).toBe('/history?meterId=1&readingId=104');
});

it('отводит всю ширину длинному числу и сохраняет все четыре знака', () => {
  const meter = { ...meters[0], scale_digits: 10, decimal_digits: 4 };
  const reading = { ...readings[0], final_value: 1234567890.1234, consumption_delta: 12.01 };
  render(
    <MemoryRouter initialEntries={['/?month=2026-11']}>
      <DashboardPage meters={[meter]} readings={[reading]} />
    </MemoryRouter>
  );
  const item = row('000123');
  expect(item.closest('li').hasAttribute('data-long')).toBe(true);
  expect(item.textContent.replaceAll('\u00a0', ' ')).toContain('1 234 567 890,1234 м³');
  expect(item.textContent).toContain('12,0100 м³');
});

it('открывает выбранный замер и восстанавливает фильтры по кнопке «Назад»', async () => {
  render(view());
  expect(row('000123').getAttribute('href')).toBe('/history?meterId=1&readingId=105');
  fireEvent.click(screen.getByLabelText('Предыдущий месяц'));
  fireEvent.click(screen.getByRole('button', { name: /В норме/ }));
  fireEvent.change(screen.getByLabelText('Ресурс'), { target: { value: 'water' } });
  fireEvent.change(search(), { target: { value: 'Лесная' } });
  const params = new URLSearchParams(path().split('?')[1]);
  expect(Object.fromEntries(params)).toEqual({ month: '2026-11', resource: 'water', status: 'normal' });
  expect(row('000123').getAttribute('href')).toBe('/history?meterId=1&readingId=104');
  fireEvent.click(row('000123'));
  await screen.findByText('История');
  fireEvent.click(screen.getByText('Назад'));
  await screen.findByLabelText('Ресурс');
  expect(search().value).toBe('Лесная');
  expect(screen.getByLabelText('Ресурс').value).toBe('water');
  expect(screen.getByRole('button', { name: /В норме/ }).getAttribute('aria-pressed')).toBe('true');
  expect(row('000123').getAttribute('href')).toBe('/history?meterId=1&readingId=104');
});

it('читает ссылку без текста поиска, сохраняет месяц при сбросе и открывает ввод для пропуска', () => {
  render(view('/?month=2026-11&resource=electricity&status=missing'));
  expect(search().value).toBe('');
  expect(screen.queryByRole('link', { name: /000123/ })).toBeNull();
  expect(row('000456').getAttribute('href')).toBe('/scan?meterId=2');
  fireEvent.click(screen.getByText('Сбросить фильтры'));
  expect(path()).toBe('/?month=2026-11');
  expect(row('000123').getAttribute('href')).toBe('/history?meterId=1&readingId=104');
});

it('игнорирует ошибочные параметры и скрывает поиск при смене пользователя или роли', () => {
  const page = render(view('/?month=2026-13&status=foo&resource=bar'));
  expect(screen.getByLabelText('Месяц обхода').value).toBe('2027-01');
  expect(row('000123').getAttribute('href')).toBe('/scan?meterId=1');
  fireEvent.change(search(), { target: { value: 'Лесная' } });
  expect(search().value).toBe('Лесная');
  page.rerender(view('/', 2));
  expect(search().value).toBe('');
  fireEvent.change(search(), { target: { value: '000456' } });
  page.rerender(view('/', 2, 'admin'));
  expect(search().value).toBe('');
});

it('при смене месяца снимает только отбор по статусу', () => {
  render(view('/?month=2026-12&status=normal&resource=water'));
  fireEvent.change(search(), { target: { value: '000123' } });
  fireEvent.click(screen.getByLabelText('Следующий месяц'));
  expect(path()).toBe('/?month=2027-01&resource=water');
  expect(search().value).toBe('000123');
  expect(row('000123').getAttribute('href')).toBe('/scan?meterId=1');
  fireEvent.click(screen.getByText('Сбросить фильтры'));
  expect(search().value).toBe('');
  expect(path()).toBe('/?month=2027-01');
});

it('открывает камеру для выбранной строки и возвращает фильтры', () => {
  render(view());
  expect(screen.queryByRole('region', { name: 'Выбранный прибор' })).toBeNull();
  const camera = address => screen.getByRole('link', { name: 'Снять показания · ' + address });
  expect(camera('Лесная, 9').getAttribute('href')).toBe('/scan?meterId=2&camera=1');
  fireEvent.change(search(), { target: { value: '000123' } });
  fireEvent.click(camera('Лесная, 7'));
  expect(path()).toBe('/scan?meterId=1&camera=1');
  fireEvent.click(screen.getByText('Назад'));
  expect(search().value).toBe('000123');
  fireEvent.change(search(), { target: { value: 'нет совпадений' } });
  expect(screen.queryByRole('link', { name: /Снять показания/ })).toBeNull();
});

it('не выдаёт прошлый замер за текущий и учитывает ID в пределах одного дня', () => {
  render(view('/?month=2027-01&resource=water'));
  expect(row('000123').getAttribute('href')).toBe('/scan?meterId=1');
  const prev = () => fireEvent.click(screen.getByLabelText('Предыдущий месяц'));
  prev();
  expect(row('000123').getAttribute('href')).toBe('/history?meterId=1&readingId=105');
  prev();
  expect(row('000123').getAttribute('href')).toBe('/history?meterId=1&readingId=104');
  expect(row('000123').textContent).toContain('128,630');
  prev();
  expect(row('000123').textContent).toContain('Нет показаний');
});

it('показывает у пропуска только последний замер до начала месяца, включая ноль', () => {
  const past = { ...readings[0], reading_date: '2026-10-31T20:59:59Z', final_value: 0 };
  render(
    <MemoryRouter initialEntries={['/?month=2026-11']}>
      <DashboardPage meters={meters} readings={[past, { ...past, id: 99, final_value: 1 }, readings[2]]} />
    </MemoryRouter>
  );
  expect(row('000123').textContent).toContain('Было 0,000 м³ · 31.10.2026');
  expect(row('000123').textContent).not.toContain('142,880');
  expect(row('000456').textContent).toContain('Нет показаний');
  expect(screen.getByRole('heading', { name: /Осталось снять 2/ })).toBeTruthy();
  expect(screen.queryByText('Только эти')).toBeNull();
  expect(screen.queryByText(/Обход завершён/)).toBeNull();
});

it('разделяет пропуски и проверки, показывает расход из метки и исходные цифры', () => {
  const flagged = {
    ...readings[2], recognized_value: 142.38, is_manual_override: true, consumption_delta: 14.25,
    anomalies: [{ anomaly_type: 'consumption_spike', details: { growth_percent: 74, previous_delta: 8.19 } }],
  };
  render(
    <MemoryRouter initialEntries={['/?month=2026-12']}>
      <DashboardPage meters={meters} readings={[flagged]} />
    </MemoryRouter>
  );
  expect(screen.getByText('1 из 2')).toBeTruthy();
  const review = row('000123');
  expect(review.textContent).toContain('Прошлый расход 8,190 м³');
  expect(review.textContent).toContain('Расход 14,250 м³');
  expect(review.textContent).toContain('Распознано 142,380');
  expect(review.textContent).toContain('Показание 142,880 м³');
  expect(review.textContent).toContain('Расход вырос на 74%');
  expect(review.textContent.indexOf('Показание 142,880')).toBeLessThan(review.textContent.indexOf('Расход 14,250'));
  expect(review.querySelector('mark').textContent).toBe('3');
  expect(review.getAttribute('href')).toBe('/history?meterId=1&readingId=105');
  const missing = screen.getByRole('button', { name: /Осталось снять 1/ });
  fireEvent.click(missing);
  expect(screen.queryByText('Сверить')).toBeNull();
  expect(row('000456').textContent).toContain('Ввести вручную');
  fireEvent.click(missing);
  expect(screen.getByText('Сверить')).toBeTruthy();
});

it('отмечает завершение только для целого месяца без отклонений и пропусков', () => {
  render(
    <MemoryRouter initialEntries={['/?month=2026-11']}>
      <DashboardPage meters={meters} readings={[readings[0], { ...readings[0], meter_id: 2, id: 200 }]} />
    </MemoryRouter>
  );
  expect(screen.getByText(/Обход завершён/)).toBeTruthy();
  expect(screen.queryByText('Сверить')).toBeNull();
  expect(screen.queryByText('Ввести вручную')).toBeNull();
});

it('меняет черновик на фото для единственного результата поиска только после подтверждения', () => {
  const initial = { meterId: 2, queue: [{ value: '0' }] };
  const draft = { current: initial };
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    render(view('/', 1, 'user', draft));
    expect(screen.getByRole('link', { name: /К черновику/ }).getAttribute('href')).toBe('/scan?meterId=2');
    fireEvent.change(search(), { target: { value: '000123' } });
    const files = [new File(['1'], 'one.jpg'), new File(['2'], 'two.jpg')];
    const load = () => fireEvent.change(screen.getByLabelText('Загрузить фото'), { target: { files } });
    load();
    expect(draft.current).toBe(initial);
    load();
    expect(draft.current).toEqual({ meterId: 1, files });
    expect(path()).toBe('/scan?meterId=1');
  } finally {
    confirm.mockRestore();
  }
});

it('сохраняет переход к истории рядом с черновиком того же прибора', () => {
  const draft = { current: { meterId: 1, queue: [{ value: '170,500' }] } };
  render(view('/?month=2026-12', 1, 'user', draft));
  expect(row('000123').getAttribute('href')).toBe('/history?meterId=1&readingId=105');
  fireEvent.click(screen.getByRole('link', { name: /К черновику/ }));
  expect(path()).toBe('/scan?meterId=1');
  expect(draft.current.queue[0].value).toBe('170,500');
});

it('при загрузке без отбора оставляет выбор номера на экране съёмки', () => {
  const draft = { current: null };
  render(view('/', 1, 'user', draft));
  const files = [new File(['1'], 'one.jpg')];
  fireEvent.change(screen.getByLabelText('Загрузить фото'), { target: { files } });
  expect(path()).toBe('/scan');
  expect(draft.current.files).toEqual(files);
  expect(draft.current.meterId).toBeNull();
});
