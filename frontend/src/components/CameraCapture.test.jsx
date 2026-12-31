import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CameraCapture } from './CameraCapture';

const meter = {
  meter_type: 'water', serial_number: '000337', location: 'Ввод',
  display_mode: 'drum', scale_digits: 5, decimal_digits: 3,
};
const button = name => screen.getByRole('button', { name });
const click = name => fireEvent.click(button(name));
const shutter = 'Сделать снимок';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function device() {
  const track = Object.assign(new EventTarget(), {
    muted: false, readyState: 'live', stop: vi.fn(),
  });
  const stream = Object.assign(new EventTarget(), {
    getVideoTracks: () => [track], getTracks: () => [track],
  });
  return { track, stream };
}

function setup(...devices) {
  const getUserMedia = vi.fn();
  for (const { stream } of devices) getUserMedia.mockResolvedValueOnce(stream);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() });
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(() => {});
  const receive = vi.fn();
  render(<CameraCapture meter={meter} autoStart onFilesSelected={receive} />);
  return { receive, encode, getUserMedia };
}

async function start({ stream }) {
  const video = document.querySelector('video');
  await waitFor(() => expect(video.srcObject).toBe(stream));
  Object.defineProperties(video, {
    readyState: { configurable: true, value: 4 },
    videoWidth: { configurable: true, value: 1920 }, videoHeight: { configurable: true, value: 1080 },
    clientWidth: { configurable: true, value: 390 }, clientHeight: { configurable: true, value: 844 },
  });
  fireEvent.canPlay(video);
  expect(button(shutter).disabled).toBe(false);
}

it.each(['ended', 'inactive'])('restarts after a camera %s event without submitting the stopped frame', async event => {
  const first = device();
  const next = device();
  const { getUserMedia, receive } = setup(first, next);
  await start(first);
  first.track.readyState = 'ended';
  fireEvent(event === 'ended' ? first.track : first.stream, new Event(event));
  expect(screen.queryByRole('button', { name: shutter })).toBeNull();
  expect(screen.getByText(/Связь с камерой потеряна/)).toBeTruthy();
  expect(first.track.stop).toHaveBeenCalledOnce();
  click('Включить снова');
  await start(next);
  expect(getUserMedia).toHaveBeenCalledTimes(2);
  fireEvent(first.track, new Event('ended'));
  expect(button(shutter).disabled).toBe(false);
  click('Закрыть камеру');
  expect(next.track.stop).toHaveBeenCalledOnce();
  expect(receive).not.toHaveBeenCalled();
});

it('prevents a shot while the camera is muted and resumes the same feed', async () => {
  const camera = device();
  const { encode, getUserMedia } = setup(camera);
  await start(camera);
  expect(screen.getByRole('dialog').textContent).toContain('Снимите все 8 цифр, включая нули слева');
  camera.track.muted = true;
  fireEvent(camera.track, new Event('mute'));
  fireEvent.canPlay(document.querySelector('video'));
  expect(button(shutter).disabled).toBe(true);
  click(shutter);
  expect(encode).not.toHaveBeenCalled();
  camera.track.muted = false;
  fireEvent(camera.track, new Event('unmute'));
  expect(button(shutter).disabled).toBe(false);
  expect(getUserMedia).toHaveBeenCalledOnce();
});

it('checks the live track on tap even before the end event arrives', async () => {
  const camera = device();
  const { encode } = setup(camera);
  await start(camera);
  camera.track.readyState = 'ended';
  click(shutter);
  expect(encode).not.toHaveBeenCalled();
  expect(button('Включить снова')).toBeTruthy();
});

it('releases the camera and keeps the file picker when the phone cannot allocate a canvas', async () => {
  const camera = device();
  const { receive } = setup(camera);
  HTMLCanvasElement.prototype.getContext.mockReturnValue(null);
  await start(camera);
  click(shutter);
  expect(screen.getByText(/Не удалось сохранить снимок/)).toBeTruthy();
  expect(camera.track.stop).toHaveBeenCalledOnce();
  const file = new File(['jpeg'], 'other.jpg', { type: 'image/jpeg' });
  fireEvent.change(document.querySelector('.camera-error input[multiple]'), { target: { files: [file] } });
  expect(receive).toHaveBeenCalledWith([file]);
});

it('ignores a late JPEG after closing and reopening and accepts one new photo', async () => {
  const first = device();
  const next = device();
  const { receive, encode } = setup(first, next);
  await start(first);
  click(shutter);
  click(shutter);
  expect(encode).toHaveBeenCalledOnce();
  click('Закрыть камеру');
  click('Сфотографировать');
  await start(next);
  act(() => encode.mock.calls[0][0](new Blob(['old'])));
  expect(receive).not.toHaveBeenCalled();
  click(shutter);
  act(() => encode.mock.calls[1][0](new Blob(['new'])));
  expect(receive).toHaveBeenCalledOnce();
  expect(receive.mock.calls[0][0][0].name).toBe('Снимок.jpg');
  expect(next.track.stop).toHaveBeenCalledOnce();
});
