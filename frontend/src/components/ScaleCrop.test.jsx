import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readingsApi } from '../api/client';
import ScanPage from '../pages/ScanPage';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const meter = {
  id: 8, meter_type: 'water', serial_number: '0012', location: 'Ввод',
  scale_digits: 5, decimal_digits: 3, display_mode: 'drum', scale_version: 4,
};
const button = name => screen.getByRole('button', { name });
const click = name => fireEvent.click(button(name));
const file = name => new File(['image'], name, { type: 'image/jpeg' });
const edit = (name, value) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const result = (id, value) => ({
  recognition_id: id, recognized_value: value, ok: value != null, confidence: 0.96,
});

function setup() {
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL(blob) { return 'blob:' + blob.name; }
    static revokeObjectURL() {}
  });
  const ctx = { scale: vi.fn(), translate: vi.fn(), drawImage: vi.fn(), rotate: vi.fn(), fillRect: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob')
    .mockImplementation((callback, type) => callback(new Blob(['jpeg'], { type })));
  const draft = { current: null };
  const photos = vi.spyOn(readingsApi, 'readPhotos');
  render(<MemoryRouter><ScanPage meters={[meter]} readings={[]} draft={draft} /></MemoryRouter>);
  function upload(...files) {
    fireEvent.change(screen.getByLabelText('Загрузить фото'), { target: { files } });
  }
  return { ctx, draft, photos, upload, encode };
}

async function openCrop() {
  await waitFor(() => expect(button('Выделить шкалу').disabled).toBe(false));
  click('Выделить шкалу');
  const img = await screen.findByAltText('Исходный снимок счётчика');
  Object.defineProperties(img, { naturalWidth: { value: 1000 }, naturalHeight: { value: 600 } });
  fireEvent.load(img);
  return img;
}

it('keeps edits and the other photo intact while a fragment waits for its own recognition', async () => {
  const { draft, photos, upload } = setup();
  let finishSecond;
  photos.mockImplementationOnce(async (_meter, files, signal, receive) => {
    receive(0, result('old', 125));
    await new Promise(resolve => {
      finishSecond = () => {
        if (!signal.aborted) receive(1, result('second', 140));
        resolve();
      };
    });
  });
  photos.mockImplementationOnce(async (_meter, files, signal, receive) => receive(0, result('new', 127)));
  const first = file('first.jpg');
  const second = file('second.jpg');
  upload(first, second);
  await screen.findByDisplayValue('125,000');
  edit('Дата снятия', '2026-03-08');
  edit('Комментарий', 'Проверка');
  edit('Показание, м³', '126,000');
  const previous = draft.current.queue[0];
  await openCrop();
  expect(screen.getByText(/Ваше число останется/)).toBeTruthy();
  click('Распознать');
  await waitFor(() => expect(draft.current.queue[0].localId).not.toBe(previous.localId));
  expect(photos).toHaveBeenCalledTimes(1);
  expect(draft.current.queue[0].recognition_id).toBeUndefined();
  expect(button('Сохранить и продолжить').disabled).toBe(true);
  await act(async () => finishSecond());
  await waitFor(() => expect(draft.current.queue[0].recognition_id).toBe('new'));
  const [crop, other] = draft.current.queue;
  expect(crop).toMatchObject({
    originalFile: first, value: '126,000', recognized_value: 127, allowDecrease: false,
    date: '2026-03-08', dateChanged: true, comment: 'Проверка',
  });
  expect(crop.file.type).toBe('image/jpeg');
  expect(crop.file).not.toBe(first);
  expect(photos).toHaveBeenCalledTimes(2);
  expect(photos.mock.calls[1].slice(0, 2)).toEqual([meter, [crop.file]]);
  expect(other).toMatchObject({ file: second, recognition_id: 'second', value: '140,000' });
  expect((await openCrop()).getAttribute('src')).toBe('blob:first.jpg');
  click('Отмена');
  expect(draft.current.queue[0]).toBe(crop);
  click('Вернуть');
  expect(screen.getByLabelText('Показание, м³').value).toBe('127,000');
});

it('crops rotated coordinates at source resolution and allows keyboard adjustment and reset', async () => {
  const { draft, photos, upload, ctx, encode } = setup();
  photos.mockImplementationOnce(async (_m, _files, _s, receive) => receive(0, result('bad', null)));
  photos.mockImplementationOnce(async (_m, _files, _s, receive) => receive(0, result('new', 0)));
  upload(file('rotated.jpg'));
  await openCrop();
  click('Повернуть');
  expect(screen.getByText('200 × 800')).toBeTruthy();
  click('Сбросить');
  expect(screen.getByText('800 × 200')).toBeTruthy();
  const grip = screen.getByLabelText('Левый верхний угол');
  fireEvent.keyDown(grip, { key: 'ArrowRight', shiftKey: true });
  fireEvent.keyDown(grip, { key: 'ArrowDown' });
  click('Повернуть');
  click('Распознать');
  await screen.findByDisplayValue('0,000');
  const canvas = encode.mock.instances[0];
  expect([canvas.width, canvas.height]).toEqual([199, 790]);
  expect(ctx.translate.mock.calls).toEqual([[-200, -110], [600, 0]]);
  expect(ctx.rotate).toHaveBeenCalledWith(Math.PI / 2);
  expect(draft.current.queue[0].recognition_id).toBe('new');
});

it('does not replace the original if decoding or JPEG creation fails', async () => {
  const { draft, photos, upload, encode } = setup();
  photos.mockImplementation(async (_m, _files, _s, receive) => receive(0, result('keep', 12)));
  upload(file('main.jpg'));
  await screen.findByDisplayValue('12,000');
  const original = draft.current.queue[0];
  click('Выделить шкалу');
  fireEvent.error(await screen.findByAltText('Исходный снимок счётчика'));
  expect(button('Распознать').disabled).toBe(true);
  click('Отмена');
  await openCrop();
  encode.mockImplementationOnce(done => done(null));
  click('Распознать');
  await screen.findByText(/Не удалось подготовить фрагмент/);
  click('Отмена');
  expect(draft.current.queue[0]).toBe(original);
  expect(photos).toHaveBeenCalledTimes(1);
});
