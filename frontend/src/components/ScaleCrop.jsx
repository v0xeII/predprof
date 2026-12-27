import { useEffect, useRef, useState } from 'react';
import { Crop, RotateCw, ScanLine, Undo2, ZoomIn, ZoomOut } from 'lucide-react';
import { Button } from './ui/Button';
import { Dialog, DialogClose, DialogContent, DialogTrigger } from './ui/Dialog';

const corners = {
  lt: 'Левый верхний угол',
  rt: 'Правый верхний угол',
  lb: 'Левый нижний угол',
  rb: 'Правый нижний угол',
};
const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));

// Все координаты относятся к пикселям исходного кадра после поворота.
function initialBox(w, h, dial) {
  const x = Math.round(w * 0.1);
  const y = Math.max(0, Math.round((h - Math.max(h * 0.18, (w - 2 * x) / (dial ? 2 : 4))) / 2));
  return { l: x, r: w - x, t: y, b: h - y };
}

function rotateBox(box, h) {
  return { l: h - box.b, t: box.l, r: h - box.t, b: box.r };
}

function closeUp(box, w, h, stage) {
  // Вокруг выделения оставляем место для пальца. Ограничиваем увеличение
  // восьмикратным, в том числе при случайном выделении пары пикселей.
  const aspect = stage.width / stage.height || w / h;
  const pad = (span, size) => Math.max(size / 8, span + Math.min(span, size - span) / 4);
  const dx = pad(box.r - box.l, w);
  const dy = pad(box.b - box.t, h);
  const width = Math.min(w, Math.ceil(Math.max(dx, dy * aspect)));
  const height = Math.min(h, Math.ceil(Math.max(dy, dx / aspect)));
  const l = clamp(Math.round((box.l + box.r - width) / 2), 0, w - width);
  const t = clamp(Math.round((box.t + box.b - height) / 2), 0, h - height);
  return { l, t, r: l + width, b: t + height };
}

function shift(box, grip, dx, dy, view) {
  const { l, r, t, b } = box;
  if (grip === 'move') {
    const x = clamp(dx, view.l - l, view.r - r);
    const y = clamp(dy, view.t - t, view.b - b);
    return { l: l + x, r: r + x, t: t + y, b: b + y };
  }
  return {
    l: grip.includes('l') ? clamp(l + dx, view.l, r - 1) : l,
    r: grip.includes('r') ? clamp(r + dx, l + 1, view.r) : r,
    t: grip.includes('t') ? clamp(t + dy, view.t, b - 1) : t,
    b: grip.includes('b') ? clamp(b + dy, t + 1, view.b) : b,
  };
}

async function makeFragment(image, box, turns, w, h) {
  const width = box.r - box.l;
  const height = box.b - box.t;
  const scale = Math.min(1, 2560 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.translate(-box.l, -box.t);
  ctx.translate([0, w, w, 0][turns], [0, 0, h, h][turns]);
  ctx.rotate(turns * Math.PI / 2);
  ctx.drawImage(image, 0, 0);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.96));
  if (!blob?.size) throw new Error();
  return new File([blob], 'Шкала.jpg', { type: blob.type });
}

function Editor({ item, dial, onApply, manual, demo }) {
  const source = item.originalFile || item.file;
  const [url, setUrl] = useState('');
  const [turns, setTurns] = useState(item.crop?.turns || 0);
  const [box, setBox] = useState(item.crop?.box);
  const [zoom, setZoom] = useState(null);
  const [sourceSize, setSourceSize] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const image = useRef(null);
  const stage = useRef(null);
  const drag = useRef(null);

  useEffect(() => {
    const link = URL.createObjectURL(source);
    setUrl(link);
    return () => URL.revokeObjectURL(link);
  }, [source]);

  const w = sourceSize?.[turns % 2];
  const h = sourceSize?.[1 - turns % 2];
  // Меняется только видимая область. Рамка и JPEG хранят координаты оригинала.
  const view = zoom || { l: 0, t: 0, r: w, b: h };
  const viewWidth = view.r - view.l;
  const viewHeight = view.b - view.t;
  const ready = Boolean(w && h && box);
  const small = ready && (box.r - box.l < 16 || box.b - box.t < 16);
  function loaded() {
    const { naturalWidth, naturalHeight } = image.current;
    setSourceSize([naturalWidth, naturalHeight]);
    setBox(prev => prev || initialBox(naturalWidth, naturalHeight, dial));
  }

  function rotate() {
    setBox(rotateBox(box, h));
    if (zoom) setZoom(rotateBox(zoom, h));
    setTurns((turns + 1) % 4);
  }

  function toggleZoom() {
    setZoom(zoom ? null : closeUp(box, w, h, stage.current.getBoundingClientRect()));
  }

  function begin(e) {
    if (busy || e.button !== 0 || drag.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const grip = e.target.dataset.grip;
    drag.current = { id: e.pointerId, rect, box, grip, x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId || busy) return;
    const sx = viewWidth / d.rect.width;
    const sy = viewHeight / d.rect.height;
    const dx = Math.round((e.clientX - d.x) * sx);
    const dy = Math.round((e.clientY - d.y) * sy);
    if (d.grip) {
      setBox(shift(d.box, d.grip, dx, dy, view));
    } else {
      const x = view.l + Math.round((d.x - d.rect.left) * sx);
      const y = view.t + Math.round((d.y - d.rect.top) * sy);
      const endX = clamp(x + dx, view.l, view.r);
      const endY = clamp(y + dy, view.t, view.b);
      if (Math.abs(endX - x) < 2 || Math.abs(endY - y) < 2) return;
      setBox({ l: Math.min(x, endX), t: Math.min(y, endY), r: Math.max(x, endX), b: Math.max(y, endY) });
    }
  }
  function adjust(e) {
    const arrow = directions[e.key];
    if (!arrow || !e.target.dataset.grip || busy) return;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    setBox(shift(box, e.target.dataset.grip, arrow[0] * step, arrow[1] * step, view));
  }

  async function apply() {
    if (!ready || busy || small) return;
    setBusy(true);
    setError('');
    try {
      const file = await makeFragment(image.current, box, turns, w, h);
      if (image.current) onApply({ file, originalFile: source, crop: { box, turns } });
    } catch {
      setError('Не удалось подготовить фрагмент. Измените рамку или выберите другое фото.');
      setBusy(false);
    }
  }

  const position = ready ? {
    left: (box.l - view.l) / viewWidth * 100 + '%', top: (box.t - view.t) / viewHeight * 100 + '%',
    width: (box.r - box.l) / viewWidth * 100 + '%', height: (box.b - box.t) / viewHeight * 100 + '%',
  } : null;
  return (
    <div className="crop-editor">
      <div className="crop-stage" ref={stage}>
        {!ready && !error && <span role="status">Открываем фото…</span>}
        <div
          className="crop-photo"
          style={ready ? {
            aspectRatio: viewWidth / viewHeight,
            width: 'min(100%, calc(var(--crop-height) * ' + viewWidth / viewHeight + '))',
          } : undefined}
          onPointerDown={begin}
          onPointerMove={move}
          onLostPointerCapture={e => { if (drag.current?.id === e.pointerId) drag.current = null; }}
          onKeyDown={adjust}
        >
          {url && <div className="crop-source"><img ref={image} src={url} alt="Исходный снимок счётчика" draggable={false}
            onLoad={loaded}
            onError={() => setError('Не удалось открыть снимок. Проверьте формат файла.')}
            style={ready ? {
              left: (w / 2 - view.l) / viewWidth * 100 + '%', top: (h / 2 - view.t) / viewHeight * 100 + '%',
              width: sourceSize[0] / viewWidth * 100 + '%', height: sourceSize[1] / viewHeight * 100 + '%',
              transform: 'translate(-50%, -50%) rotate(' + turns * 90 + 'deg)',
            } : { visibility: 'hidden' }}
          /></div>}
          {ready && <>
            <div className="crop-mask" aria-hidden="true"><div style={position} /></div>
            <div className="crop-box" style={position} role="group" tabIndex={0} data-grip="move"
              aria-label="Переместить рамку" aria-describedby="crop-keys crop-size">
              {Object.entries(corners).map(([key, label]) => (
                <div key={key} role="group" className="crop-grip" tabIndex={0} data-grip={key}
                  aria-label={label} aria-describedby="crop-keys crop-size" />
              ))}
            </div>
          </>}
        </div>
      </div>
      <div className="crop-tools">
        <button type="button" className="link crop-zoom" onClick={toggleZoom}
          disabled={!ready || busy || (!zoom && (box.r - box.l === w || box.b - box.t === h))}>
          {zoom ? <><ZoomOut size={18} /> Весь кадр</> : <><ZoomIn size={18} /> Приблизить</>}
        </button>
        <button type="button" className="link crop-icon" aria-label="Повернуть" title="Повернуть"
          disabled={!ready || busy} onClick={rotate}>
          <RotateCw size={18} /> <span>Повернуть</span>
        </button>
        <button type="button" className="link crop-icon" aria-label="Сбросить" title="Сбросить" disabled={!ready || busy} onClick={() => {
          setTurns(0);
          setZoom(null);
          setBox(initialBox(...sourceSize, dial));
          setError('');
        }}>
          <Undo2 size={18} /> <span>Сбросить</span>
        </button>
        {ready && <output id="crop-size">
          {box.r - box.l} × {box.b - box.t}
          <span className="sr-only"> пикселей. Слева {box.l}, сверху {box.t}.</span>
        </output>}
      </div>
      <p className="crop-keys" id="crop-keys">Стрелки двигают рамку или выбранный угол на пиксель. С Shift шаг равен 10 пикселям.</p>
      <p>{demo
        ? 'Фрагмент распознаётся на этом устройстве. В демо фотографии в историю не попадают.'
        : 'Фрагмент отправится на сервер как новый снимок. В истории останется только выделенная область.'}</p>
      {manual && <p className="crop-manual">Ваше число останется в поле. Сверьте его с новым результатом.</p>}
      {(error || small) && <p className="notice" role="alert">{error || 'Рамка слишком мала. Захватите всю шкалу.'}</p>}
      <div className="crop-actions">
        <DialogClose asChild><Button>Отмена</Button></DialogClose>
        <Button variant="primary" disabled={!ready || busy || small} onClick={apply}>
          <ScanLine size={17} /> {busy ? 'Готовим…' : 'Распознать'}
        </Button>
      </div>
    </div>
  );
}

export function ScaleCrop({ item, dial, disabled, onCrop, demo }) {
  const [open, setOpen] = useState(false);
  const manual = Boolean(item.value && Number(item.value.replace(',', '.')) !== item.recognized_value);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger type="button" className="link crop-trigger" disabled={disabled}>
        <Crop size={17} /> Выделить шкалу
      </DialogTrigger>
      {open && (
        <DialogContent className="crop-dialog" title="Выделить шкалу"
          description={'Перетащите рамку за середину или за углы. Оставьте ' +
            (dial ? 'все циферблаты' : 'все цифры') + ' без заводского номера.'}>
          <Editor item={item} dial={dial} manual={manual} demo={demo} onApply={fragment => {
            setOpen(false);
            onCrop(fragment, manual ? item.value : '');
          }} />
        </DialogContent>
      )}
    </Dialog>
  );
}
