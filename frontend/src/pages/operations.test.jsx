import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { authApi, adminApi, notificationsApi, readingsApi } from '../api/client';
import { DEMO_METERS } from '../api/mockData';
import { ReadingPhoto, BillingAction } from '../components/ReadingActions';
import ScanPage from './ScanPage';
import AdminPage from './AdminPage';

const meter = DEMO_METERS[0];
const reading = {
  id: 8,
  reading_date: '2026-03-08T12:00:00Z',
  image_url: '/api/readings/8/photo',
  recognized_value: 125,
  final_value: 126,
  is_manual_override: true,
  recognition_confidence: 0.94,
};

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('opens an empty reading and only shows the demo scale after selecting a scenario', async () => {
  const draft = { current: null };
  vi.spyOn(readingsApi, 'recognize').mockResolvedValue([{ ok: true, recognized_value: 0 }]);
  render(<MemoryRouter><ScanPage meters={[meter]} readings={[]} draft={draft} /></MemoryRouter>);
  expect(screen.queryByText('Учебная шкала')).toBeNull();
  expect(screen.getByLabelText('Показание, м³').value).toBe('');
  expect(screen.getByPlaceholderText('Введите вручную')).toBe(screen.getByLabelText('Показание, м³'));
  expect(screen.getByRole('button', { name: 'Сохранить показание' }).disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Сфотографировать' }).disabled).toBe(false);
  expect(screen.getByLabelText('Загрузить фото').multiple).toBe(true);
  fireEvent.change(screen.getByLabelText('Сценарий демо'), { target: { value: 'ok' } });
  expect(await screen.findByText('00000,000 м³')).toBeTruthy();
  expect(screen.getByLabelText('Показание, м³').value).toBe('0,000');
  expect(screen.getByRole('button', { name: 'Сохранить показание' }).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Убрать снимок' }));
  expect(screen.queryByText('Учебная шкала')).toBeNull();
  expect(screen.getByLabelText('Показание, м³').value).toBe('');
});

it('keeps the selected date and comment before the first upload and rejects a future day', async () => {
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:sample'; }
    static revokeObjectURL() {}
  });
  vi.spyOn(readingsApi, 'readPhotos').mockImplementation(async (_m, _files, _signal, receive) => {
    receive(0, {ok:true, recognized_value: 100, confidence: 0.94});
  });
  const draft = {current:null};
  const form = <MemoryRouter><ScanPage meters={[meter]} readings={[]} draft={draft} /></MemoryRouter>;
  const view = render(form);
  const change = (label, value) => fireEvent.change(screen.getByLabelText(label), {target:{value}});
  change('Дата снятия', '2026-01-01');
  view.unmount();
  render(form);
  change('Комментарий', 'Первая запись');
  fireEvent.change(screen.getByLabelText('Загрузить фото'), {
    target:{files:[new File(['учебный снимок'], 'meter.jpg', {type:'image/jpeg'})]},
  });
  await screen.findByText(/уверенность/);
  expect(screen.getByLabelText('Дата снятия').value).toBe('2026-01-01');
  expect(screen.getByLabelText('Комментарий').value).toBe('Первая запись');
  change('Дата снятия', '2099-12-31');
  expect(screen.getByRole('alert').textContent).toContain('сегодняшней');
  expect(screen.getByText('Сохранить показание').disabled).toBe(true);
});

it('replaces only the unreadable file and preserves adjacent photos and the manual reading', async () => {
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL(file) { return 'blob:' + file.name; }
    static revokeObjectURL() {}
  });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const read = vi.spyOn(readingsApi, 'readPhotos').mockImplementation(async (_m, files, _signal, receive) => {
    files.forEach((file, i) => receive(i, file.name === 'broken.jpg'
      ? {ok: false, error: 'Не удалось открыть фото.'}
      : {ok: true, recognized_value: Number(file.name.split('.')[0]), recognition_id: file.name}));
  });
  const file = name => new File(['снимок'], name + '.jpg', { type: 'image/jpeg' });
  const draft = { current: null };
  render(<MemoryRouter><ScanPage meters={[meter]} readings={[]} draft={draft} /></MemoryRouter>);
  const select = (name, ...files) => fireEvent.change(screen.getByLabelText(name), {target: {files}});
  const change = (name, value) => fireEvent.change(screen.getByLabelText(name), {target: {value}});
  select('Загрузить фото', file('100'), file('broken'), file('125'));
  fireEvent.click(await screen.findByText('Фото 2'));
  const first = draft.current.queue[0];
  const third = draft.current.queue[2];
  fireEvent.error(await screen.findByRole('img', { name: /Фото счётчика/ }));
  expect(screen.queryByRole('button', { name: 'Увеличить снимок' })).toBeNull();
  expect(screen.queryByText('Выделить шкалу')).toBeNull();
  expect(screen.getByText('broken.jpg')).toBeTruthy();
  change('Показание, м³', '111,000');
  change('Дата снятия', '2026-01-31');
  change('Комментарий', 'Переснял');
  select('Другое фото', file('110'));
  await waitFor(() => expect(draft.current.queue[1].recognized_value).toBe(110));
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls[1][1].map(f => f.name)).toEqual(['110.jpg']);
  expect(confirm).not.toHaveBeenCalled();
  expect(draft.current.queue[0]).toBe(first);
  expect(draft.current.queue[2]).toBe(third);
  expect(draft.current.queue[1]).toMatchObject({
    value: '111,000', comment: 'Переснял', date: '2026-01-31', recognition_id: '110.jpg',
  });
  expect(screen.getByRole('button', { name: 'Увеличить снимок' }).textContent).toContain('Увеличить');
  expect(screen.getByText('Выделить шкалу')).toBeTruthy();
  select('Другое фото', file('100'), file('110'));
  expect(confirm).toHaveBeenCalledOnce();
  expect(draft.current.queue).toHaveLength(3);
});

it.each([
  [false, null, '', '00090,30?', '?', '0009030?'],
  [true, 90.305, '90,305', '00090,305', '5', '0009030?'],
  [true, 90.305, '90,305', '00090,305', '3', '00090?0?'],
])('marks uncertain digits without completing the reading or overwriting its original (case %#)',
  async (ok, number, value, display, mark, mask) => {
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL() { return 'blob:sample'; }
      static revokeObjectURL() {}
    });
    vi.spyOn(readingsApi, 'readPhotos').mockImplementation(async (_m, _files, _signal, receive) => {
      receive(0, {
        ok, recognized_value: number, raw_digits: ok ? '00090305' : null,
        digit_hint: mask, confidence: ok ? .99 : null,
      });
    });
    const save = vi.spyOn(readingsApi, 'create').mockResolvedValue({ id: 5 });
    render(<MemoryRouter><ScanPage meters={[meter]} readings={[]}
      draft={{ current: null }} onDataChanged={vi.fn()} /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Загрузить фото'), {
      target: { files: [new File(['образец'], 'scale.jpg', { type: 'image/jpeg' })] },
    });
    const hint = await screen.findByRole('img', { name: /Разряды слева направо/ });
    expect(hint.textContent).toBe(display);
    expect(hint.querySelector('mark').textContent).toBe(mark);
    expect(screen.getByText(/^Сверьте все цифры/)).toBeTruthy();
    expect(screen.queryByText(/уверенность/)).toBeNull();
    const field = screen.getByLabelText('Показание, м³');
    expect(field.value).toBe(value);
    expect(screen.getByText('Сохранить показание').disabled).toBe(!ok);
    if (ok) {
      fireEvent.click(screen.getByRole('button', { name: 'Исправить' }));
      expect(document.activeElement).toBe(field);
      expect([field.selectionStart, field.selectionEnd]).toEqual(mark === '3' ? [3, 4] : [5, 6]);
      expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe(mark);
    }
    fireEvent.change(field, { target: { value: '90,306' } });
    expect(hint.textContent).toBe(display);
    if (mark === '5') {
      expect(hint.querySelector('mark')).toBeNull();
      expect(screen.getByText('Последняя цифра изменена с 5 на 6.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Вернуть' }));
      expect(field.value).toBe(value);
      expect(hint.querySelector('mark').textContent).toBe('5');
      expect(screen.getByText(/^Сверьте все цифры/)).toBeTruthy();
      fireEvent.change(field, { target: { value: '90,306' } });
    } else {
      expect([...hint.querySelectorAll('mark')].map(node => node.textContent)).toEqual([mark]);
      expect(screen.getByText(/^Сверьте все цифры/)).toBeTruthy();
    }
    fireEvent.submit(field.form);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0]).toMatchObject({
      recognized_value: number, final_value: 90.306, is_manual_override: true,
    });
    expect(save.mock.calls[0][0]).not.toHaveProperty('digit_hint');
  });

it('requires a new check when the scale changes after the first draft was entered', () => {
  const draft = {current:null};
  const form = (scale_version) => <MemoryRouter>
    <ScanPage meters={[{...meter, scale_version}]} readings={[]} draft={draft} />
  </MemoryRouter>;
  const view = render(form(1));
  fireEvent.change(screen.getByLabelText('Показание, м³'), {target:{value:'125,5'}});
  view.rerender(form(2));
  expect(screen.queryByText('Сохранить показание')).toBeNull();
  fireEvent.click(screen.getByText('Начать сверку заново'));
  expect(screen.getByLabelText('Показание, м³').value).toBe('');
});

it('keeps unsaved dates and comments when a result arrives after the next photo was selected', async () => {
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL(file) {
        return 'blob:' + file.name;
      }
      static revokeObjectURL() {}
    }
  );
  const draft = { current: null };
  let finish;
  vi.spyOn(readingsApi, 'readPhotos').mockImplementation((_meter, files, _signal, receive) => {
    return new Promise((resolve) => {
      finish = () => {
        receive(0, { ok: true, recognized_value: 0, confidence: 0.95 });
        receive(1, { ok: false, error: 'Слишком яркий блик', recognized_value: null });
        resolve();
      };
    });
  });
  render(
    <MemoryRouter>
      <ScanPage meters={[meter]} readings={[]} draft={draft} />
    </MemoryRouter>
  );
  const files = ['first', 'second'].map((name) => new File([name], name + '.jpg', { type: 'image/jpeg' }));
  fireEvent.change(screen.getByLabelText('Загрузить фото'), { target: { files } });
  fireEvent.change(screen.getByLabelText('Дата снятия'), { target: { value: '2026-01-01' } });
  fireEvent.change(screen.getByLabelText('Комментарий'), { target: { value: 'Первый замер' } });
  fireEvent.click(screen.getByRole('button', { name: 'Фото 2' }));
  fireEvent.change(screen.getByLabelText('Дата снятия'), { target: { value: '2026-01-31' } });
  await act(async () => finish());
  expect(screen.getByText('Слишком яркий блик')).toBeTruthy();
  expect(screen.getByLabelText('Дата снятия').value).toBe('2026-01-31');
  expect(screen.getByLabelText('Показание, м³').value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Фото 1' }));
  expect(screen.getByLabelText('Показание, м³').value).toBe('0,000');
  expect(screen.getByLabelText('Дата снятия').value).toBe('2026-01-01');
  expect(screen.getByLabelText('Комментарий').value).toBe('Первый замер');
  expect(screen.getByRole('button', { name: 'Сохранить и продолжить' }).disabled).toBe(false);
});

it('separates the original photo, corrected value and the failure to load a photo', () => {
  render(<ReadingPhoto meter={meter} reading={reading} />);
  fireEvent.click(screen.getByLabelText('Сверить с фото за 08.03.2026'));
  const dialog = within(screen.getByRole('dialog'));
  const amounts = dialog.getAllByRole('definition').map(cell => cell.textContent);
  expect(amounts).toEqual(expect.arrayContaining([expect.stringContaining('125,000'), expect.stringContaining('126,000')]));
  fireEvent.click(dialog.getByLabelText('Увеличить фото'));
  expect(dialog.getByLabelText('Уменьшить фото')).toBeTruthy();
  fireEvent.error(dialog.getByRole('img'));
  expect(dialog.getByRole('alert').textContent).toContain('загрузить фото');
});

it('requires confirmation for billing and keeps the failed operation available for retry', async () => {
  const request = vi
    .spyOn(readingsApi, 'sendToBilling')
    .mockRejectedValueOnce(new Error('Ошибка приёмника'))
    .mockResolvedValue({ mode: 'mock' });
  const refresh = vi.fn();
  render(<BillingAction meter={meter} reading={reading} onDataChanged={refresh} />);
  fireEvent.click(screen.getByRole('button', { name: 'Тест биллинга' }));
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Запустить тест' }));
  expect(await screen.findByText('Ошибка приёмника')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Запустить тест' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(request).toHaveBeenLastCalledWith(8, 'mock');
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('does not share read status between meter owner and administrator', async () => {
  const mine = await notificationsApi.list();
  expect(mine.length).toBeGreaterThan(0);
  await notificationsApi.markAllRead();
  authApi.switchDemoRole('admin');
  const adminInbox = await notificationsApi.list();
  expect(adminInbox.every((n) => !n.is_read && !!n.meter_id)).toBe(true);
  await expect(notificationsApi.markRead(mine[0].id)).rejects.toThrow();
  authApi.switchDemoRole('user');
  expect((await notificationsApi.list()).every((n) => n.is_read)).toBe(true);
});

it('lets the administrator filter the report and confirm or cancel a change of role', async () => {
  const user = authApi.switchDemoRole('admin');
  const change = vi.spyOn(adminApi, 'updateUser');
  render(<AdminPage user={user} onDataChanged={vi.fn()} />);
  const row = (await screen.findByText('@inspector')).closest('tr');
  fireEvent.click(within(row).getByText('Сменить роль'));
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Отмена'));
  fireEvent.click(within(row).getByText('Сменить роль'));
  fireEvent.click(screen.getByText('Подтвердить'));
  expect(change).toHaveBeenCalledWith(1, { role: 'admin' });
  await waitFor(() => expect(within(row).getByText('Администратор')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: /Показания/ }));
  const table = screen.getByRole('table', { name: /Сводный/ });
  const all = table.rows.length;
  fireEvent.click(screen.getByLabelText('Только с аномалиями'));
  expect(table.rows.length).toBeLessThan(all);
  expect(table.rows.length).toBeGreaterThan(1);
  expect(table.textContent).toContain('м³');
  fireEvent.change(screen.getByLabelText('Мин. интервал, дн.'), { target: { value: '35' } });
  fireEvent.click(screen.getByText('Сохранить и пересчитать'));
  expect(screen.getByRole('alert').textContent).toContain('минимальный интервал');
});
