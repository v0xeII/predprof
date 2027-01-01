import { useRef, useState, useEffect } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Camera, Upload, ArrowLeft, CameraOff, Images, Zap, RotateCw } from 'lucide-react';
import { typeLabel } from '../lib/utils';
import { Button } from './ui/Button';

const cameraErrors = {
  insecure: 'Для съёмки откройте приложение по HTTPS. Можно выбрать готовую фотографию.',
  denied: 'Браузер запретил съёмку. Разрешите доступ к камере в настройках сайта или выберите снимок.',
  unavailable: 'Камера недоступна. Закройте другие приложения с камерой или выберите снимок.',
  lost: 'Связь с камерой потеряна. Включите её снова или выберите снимок.',
  failed: 'Не удалось сохранить снимок. Попробуйте ещё раз.',
};

const cameraHints = {
  opening: 'Открываем камеру…',
  paused: 'Камера на паузе',
  saving: 'Готовим снимок…',
};

function cameraGuide(meter) {
  const count = meter.scale_digits + meter.decimal_digits;
  const few = count >= 2 && count <= 4;
  if (meter.display_mode === 'multi_dial') {
    if (count === 1) return 'Снимите циферблат целиком, ноль вверху';
    return `Снимите все ${count} ${few ? 'циферблата' : 'циферблатов'}, нули вверху`;
  }
  if (count === 1) return 'Поместите цифру в рамку';
  return `Снимите все ${count} ${few ? 'цифры' : 'цифр'}, включая нули слева`;
}

function frameState(source, track) {
  if (!track || track.readyState !== 'live') return 'lost';
  if (track.muted) return 'paused';
  return source.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && source.videoWidth ? 'ready' : 'opening';
}

function encodeFrame(source, rect, onReady) {
  // Учитываем object-fit: cover, чтобы на распознавание попала только область рамки.
  const scale = Math.min(source.videoWidth / source.clientWidth, source.videoHeight / source.clientHeight);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(rect.width * scale);
  canvas.height = Math.round(rect.height * scale);
  const context = canvas.getContext('2d');
  if (!context) return onReady(null);
  context.drawImage(
    source,
    (source.videoWidth - canvas.width) / 2,
    (source.videoHeight - canvas.height) / 2,
    canvas.width, canvas.height,
    0, 0, canvas.width, canvas.height,
  );
  canvas.toBlob(onReady, 'image/jpeg', 0.94);
}

export function CameraCapture({ onFilesSelected, autoStart, hasImage, secondary, disabled, meter, children }) {
  const dial = meter.display_mode === 'multi_dial';
  const framingHint = cameraGuide(meter);
  const [torch, setTorch] = useState(null);
  const video = useRef(null);
  const frame = useRef(null);
  const [open, setOpen] = useState(autoStart);
  const [status, setStatus] = useState('opening');
  const error = cameraErrors[status];
  const retry = status === 'lost' || status === 'failed';

  useEffect(() => {
    if (!open || error) return;
    const controller = new AbortController();
    const { signal } = controller;
    let stream;
    let source;
    const stop = () => stream?.getTracks().forEach((track) => track.stop());
    const lost = () => setStatus('lost');
    async function start() {
      setTorch(null);
      if (!window.isSecureContext) {
        setStatus('insecure');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            // Сохраняем высоту вертикального потока до обрезки по рамке.
            resizeMode: { ideal: 'none' },
          },
          audio: false,
        });
        if (signal.aborted) return stop();
        source = video.current;
        const track = stream.getVideoTracks()[0];
        if (!source || !track || track.readyState !== 'live') return lost();
        const update = () => {
          const state = frameState(source, track);
          setStatus(current => current === 'saving' ? current : state);
        };
        stream.addEventListener('inactive', lost, { signal });
        track.addEventListener('ended', lost, { signal });
        track.addEventListener('mute', update, { signal });
        track.addEventListener('unmute', update, { signal });
        source.addEventListener('canplay', update, { signal });
        source.srcObject = stream;
        if (track.getCapabilities?.()?.torch) setTorch(false);
      } catch (reason) {
        if (signal.aborted) return;
        setStatus(reason.name === 'NotAllowedError' ? 'denied' : 'unavailable');
      }
    }
    start();
    return () => {
      controller.abort();
      if (source && source.srcObject === stream) source.srcObject = null;
      stop();
    };
  }, [open, error]);

  async function toggleTorch() {
    const track = video.current?.srcObject?.getVideoTracks()[0];
    if (!track) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch }] });
      if (video.current?.srcObject?.getVideoTracks()[0] === track) setTorch(!torch);
    } catch {
      if (video.current?.srcObject?.getVideoTracks()[0] === track) setTorch(null);
    }
  }

  function capture() {
    const source = video.current;
    const stream = source?.srcObject;
    const track = stream?.getVideoTracks()[0];
    const state = frameState(source, track);
    if (state !== 'ready') return setStatus(state);
    setStatus('saving');
    try {
      encodeFrame(source, frame.current.getBoundingClientRect(), blob => {
        // Пока браузер кодировал JPEG, пользователь мог закрыть окно и открыть камеру заново.
        if (video.current !== source || source.srcObject !== stream) return;
        if (track.readyState !== 'live') return setStatus('lost');
        if (!blob) return setStatus('failed');
        setOpen(false);
        onFilesSelected([new File([blob], 'Снимок.jpg', { type: 'image/jpeg' })]);
      });
    } catch {
      setStatus('failed');
    }
  }

  function select(e) {
    const files = Array.from(e.target.files);
    if (!files.length) return;
    e.target.value = '';
    setOpen(false);
    onFilesSelected(files);
  }

  const upload = (
    <label className="btn secondary" title="JPEG, PNG, WebP или BMP до 15 МиБ">
      <Upload size={18} />
      {hasImage ? 'Другое фото' : 'Загрузить фото'}
      <input
        type="file"
        accept="image/*"
        multiple
        disabled={disabled}
        onChange={select}
        className="sr-only"
      />
    </label>
  );

  return (
    <div className="capture-actions" role="group" aria-label="Действия с фото">
      {children}
      <Dialog.Root open={open} onOpenChange={next => {
        setStatus('opening');
        setOpen(next);
      }}>
        <Dialog.Trigger asChild>
          <Button disabled={disabled} variant={secondary ? 'secondary' : 'primary'}>
            <Camera size={19} />
            {hasImage ? 'Переснять' : 'Сфотографировать'}
          </Button>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70" />
          <Dialog.Content className="viewfinder">
            <Dialog.Title className="sr-only">Камера</Dialog.Title>
            <Dialog.Description className="sr-only">{framingHint}</Dialog.Description>
            <Dialog.Close aria-label="Закрыть камеру" className="camera-back">
              <ArrowLeft />
            </Dialog.Close>
            <video ref={video} playsInline autoPlay muted />
            {error ? (
              <div className="camera-error">
                <CameraOff size={32} />
                <p role="alert">{error}</p>
                {retry && (
                  <Button variant="primary" onClick={() => setStatus('opening')}>
                    <RotateCw size={18} />
                    Включить снова
                  </Button>
                )}
                <label className={retry ? 'btn secondary' : 'btn primary'}>
                  <Camera size={18} />
                  Камера телефона
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="sr-only"
                    onChange={select}
                  />
                </label>
                {upload}
              </div>
            ) : (
              <>
                <div className="camera-meter">
                  <strong>№ {meter.serial_number}</strong>
                  <span>{meter.location} · {typeLabel(meter.meter_type)}</span>
                </div>
                <div ref={frame} className={'camera-frame' + (dial ? ' multi' : '')}>
                  <div className="camera-tip" aria-live="polite">
                    {cameraHints[status] ?? framingHint}
                  </div>
                </div>
                <label className="camera-gallery" title="Выбрать фото">
                  <Images size={23} />
                  <input
                    aria-label="Выбрать фото"
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={select}
                    className="sr-only"
                  />
                </label>
                {torch !== null && (
                  <button
                    className="camera-torch"
                    type="button"
                    onClick={toggleTorch}
                    aria-pressed={torch}
                    aria-label="Фонарик"
                  >
                    <Zap size={22} fill={torch ? 'currentColor' : 'none'} />
                  </button>
                )}
                <button
                  type="button"
                  className="shutter"
                  aria-label="Сделать снимок"
                  disabled={status !== 'ready'}
                  onClick={capture}
                />
              </>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {upload}
    </div>
  );
}
