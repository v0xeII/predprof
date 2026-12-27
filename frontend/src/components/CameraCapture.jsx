import { useRef, useState, useEffect } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Camera, Upload, X, CameraOff, Images, Flashlight } from 'lucide-react';
import { typeLabel } from '../lib/utils';
import { Button } from './ui/Button';

export function CameraCapture({ onFilesSelected, autoStart, hasImage, secondary, disabled, meter }) {
  const dial = meter.display_mode === 'multi_dial';
  const [torch, setTorch] = useState(null);
  const video = useRef(null);
  const frame = useRef(null);
  const [open, setOpen] = useState(autoStart);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let stream;
    const stop = () => stream?.getTracks().forEach((track) => track.stop());
    async function start() {
      setError('');
      setReady(false);
      setTorch(null);
      if (!window.isSecureContext) {
        setError('Для съёмки откройте приложение по HTTPS. Можно выбрать готовую фотографию.');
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
        if (cancelled) return stop();
        video.current.srcObject = stream;
        if (stream.getVideoTracks()[0]?.getCapabilities?.().torch) setTorch(false);
      } catch (reason) {
        if (cancelled) return;
        setError(reason.name === 'NotAllowedError'
          ? 'Браузер запретил съёмку. Разрешите доступ к камере в настройках сайта или выберите снимок.'
          : 'Камера недоступна. Закройте другие приложения с камерой или выберите снимок.');
      }
    }
    start();
    return () => {
      cancelled = true;
      stop();
    };
  }, [open]);

  async function toggleTorch() {
    const track = video.current?.srcObject?.getVideoTracks()[0];
    if (!track) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch }] });
      setTorch(!torch);
    } catch {
      setTorch(null);
    }
  }

  function capture() {
    const source = video.current;
    if (!source?.videoWidth) return;
    const canvas = document.createElement('canvas');
    // Account for object-fit: cover so OCR sees the area inside the guide.
    const rect = frame.current.getBoundingClientRect();
    const scale = Math.min(
      source.videoWidth / source.clientWidth,
      source.videoHeight / source.clientHeight,
    );
    canvas.width = Math.round(rect.width * scale);
    canvas.height = Math.round(rect.height * scale);
    canvas
      .getContext('2d')
      .drawImage(
        source,
        (source.videoWidth - canvas.width) / 2,
        (source.videoHeight - canvas.height) / 2,
        canvas.width,
        canvas.height,
        0,
        0,
        canvas.width,
        canvas.height,
      );
    canvas.toBlob(
      (blob) => {
        if (!blob) return setError('Не удалось сохранить снимок. Попробуйте ещё раз.');
        setOpen(false);
        onFilesSelected([new File([blob], 'Снимок.jpg', { type: 'image/jpeg' })]);
      },
      'image/jpeg',
      0.94,
    );
  }

  function select(e) {
    const files = Array.from(e.target.files);
    if (!files.length) return;
    e.target.value = '';
    setOpen(false);
    onFilesSelected(files);
  }

  const upload = (
    <label className="btn secondary">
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
    <div className="capture-actions">
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Trigger asChild>
          <Button disabled={disabled} variant={secondary ? 'secondary' : 'primary'}>
            <Camera size={19} />
            {hasImage ? 'Переснять' : secondary ? 'Снять фото' : 'Сфотографировать'}
          </Button>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70" />
          <Dialog.Content className="viewfinder">
            <Dialog.Title className="sr-only">Камера</Dialog.Title>
            <Dialog.Description className="sr-only">
              {dial ? 'Поместите циферблаты в рамку' : 'Поместите все цифры в рамку'}
            </Dialog.Description>
            <Dialog.Close aria-label="Закрыть камеру">
              <X />
            </Dialog.Close>
            <video ref={video} playsInline autoPlay muted onCanPlay={() => setReady(true)} />
            {error ? (
              <div className="camera-error">
                <CameraOff size={32} />
                <p>{error}</p>
                <label className="btn primary">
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
                  <strong>
                    {typeLabel(meter.meter_type)} · № {meter.serial_number}
                  </strong>
                  <span>{meter.location}</span>
                </div>
                <div ref={frame} className={'camera-frame' + (dial ? ' multi' : '')}>
                  <div className="camera-tip">
                    {ready
                      ? dial
                        ? 'Поместите циферблаты в рамку'
                        : 'Поместите все цифры в рамку'
                      : 'Открываем камеру…'}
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
                    <Flashlight size={22} />
                  </button>
                )}
                <button
                  type="button"
                  className="shutter"
                  aria-label="Сделать снимок"
                  disabled={!ready}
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
