import { useState, useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  CalendarDays,
  MessageSquare,
  Check,
  ChevronDown,
  History,
  ScanLine,
  X,
  LoaderCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { readingsApi } from '../api/client';
import { CameraCapture } from '../components/CameraCapture';
import { MeterVisual } from '../components/MeterVisual';
import { ReadingField } from '../components/ReadingField';
import { Button } from '../components/ui/Button';
import { ResourceIcon } from '../components/ui/Badge';
import { formatRuNumber, formatRuDate, typeLabel, unitForType } from '../lib/utils';

function emptyReading(file = null) {
  return {
    file,
    pending: !!file,
    ok: false,
    value: '',
    recognized_value: null,
    date: new Date().toLocaleDateString('sv-SE'),
    comment: '',
    allowDecrease: false,
  };
}

function fromResult(item, result, decimals) {
  return {
    ...item,
    ...result,
    pending: false,
    value: result.ok ? result.recognized_value.toFixed(decimals).replace('.', ',') : '',
  };
}

export default function ScanPage({ meters, readings, onDataChanged, draft }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [initial] = useState(() => {
    const target = Number(params.get('meterId'));
    const saved = draft.current;
    const meterId = meters.find((m) => m.id === (target || saved?.meterId))?.id || meters[0]?.id;
    const useSaved = saved && (!saved.meterId || saved.meterId === meterId);
    const files = useSaved && saved.files?.length ? saved.files : [];
    const queue = (useSaved && saved.queue) || (files.length ? files.map(emptyReading) : [emptyReading()]);
    return { meterId, queue, index: useSaved ? saved.index || 0 : 0 };
  });
  const [meterId, setMeterId] = useState(initial.meterId);
  const meter = meters.find((m) => m.id === meterId) || meters[0];
  const [queue, setQueue] = useState(initial.queue);
  const [index, setIndex] = useState(initial.index);
  const [job, setJob] = useState(() => initial.queue.filter((r) => r.pending));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const item = queue[index];

  useEffect(() => {
    if (meter) draft.current = { meterId: meter.id, queue, index };
  }, [meter?.id, queue, index, draft]);

  useEffect(() => {
    if (!meter || !job.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    function receive(i, result) {
      if (signal.aborted) return;
      setQueue((prev) =>
        prev.map((row) => (row === job[i] ? fromResult(row, result, meter.decimal_digits) : row)),
      );
    }
    function failPending(message) {
      job.forEach((_, i) => receive(i, { ok: false, error: message }));
    }
    const timeout = setTimeout(
      () => {
        failPending('Распознавание заняло слишком много времени. Введите показание вручную.');
        controller.abort();
      },
      30000 + job.length * 5000,
    );
    async function run() {
      if (job[0].example) {
        const [result] = await readingsApi.recognize(meter.id, ['Пример'], job[0].example);
        receive(0, result);
      } else if (meter.display_mode === 'multi_dial') {
        failPending('Для стрелочного счётчика введите показание по фотографии вручную.');
      } else {
        const { readPhotos } = await import('../lib/readScale');
        if (!signal.aborted)
          await readPhotos(
            meter,
            job.map((r) => r.file),
            signal,
            receive,
          );
      }
    }
    run()
      .catch(() => failPending('Не удалось запустить распознавание. Введите цифры вручную.'))
      .finally(() => clearTimeout(timeout));
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [job, meter?.id]);

  function start(next) {
    setIndex(0);
    setError('');
    setQueue(next);
    setJob(next.filter((r) => r.pending));
  }
  function loadFiles(files) {
    start(files.map(emptyReading));
  }
  function example(mode) {
    start(mode ? [{ ...emptyReading(), example: mode, pending: true }] : [emptyReading()]);
  }
  function removePhoto() {
    const remaining = queue.filter((_, i) => i !== index);
    setQueue(remaining.length ? remaining : [emptyReading()]);
    setIndex(Math.max(0, Math.min(index, remaining.length - 1)));
    setError('');
    if (!remaining.length) setJob([]);
  }

  if (!meter)
    return (
      <section className="panel empty space-y-4">
        <h1>Съёмка</h1>
        <p>Сначала добавьте счётчик в справочник.</p>
        <Link className="btn primary" to="/meters?add=1">
          Добавить прибор
        </Link>
      </section>
    );

  const unit = unitForType(meter.meter_type);
  const decimals = meter.decimal_digits;
  const format = (val) => formatRuNumber(val, decimals) + ' ' + unit;
  const last = readings
    .filter((r) => r.meter_id === meter.id)
    .sort((a, b) => Date.parse(b.reading_date) - Date.parse(a.reading_date))[0];
  const value = Number(item.value.replace(',', '.'));
  const valid =
    /^\d+([.,]\d+)?$/.test(item.value) &&
    value < 10 ** meter.scale_digits &&
    (item.value.split(/[.,]/)[1]?.length || 0) <= decimals;
  const below = valid && last && value < last.final_value;
  const manual = valid && value !== item.recognized_value;
  const reviewing = Boolean(item.file || item.example || item.value);
  const hasImage = Boolean(item.file || item.example);
  function update(fields) {
    setError('');
    setQueue((prev) => prev.map((r, i) => (i === index ? { ...r, ...fields } : r)));
  }

  async function save(e) {
    e.preventDefault();
    if (!valid || !item.date || saving || item.pending || (below && !item.allowDecrease)) return;
    setSaving(true);
    try {
      const result = await readingsApi.create({
        meter_id: meter.id,
        reading_date: new Date(item.date + 'T12:00:00Z').toISOString(),
        recognized_value: item.recognized_value,
        final_value: value,
        is_manual_override: manual,
        manual_comment: item.comment.trim() || null,
        recognition_confidence: item.confidence,
        allow_decrease: item.allowDecrease,
      });
      await onDataChanged();
      if (result.anomalies?.length) toast.warning('Сохранено. ' + result.anomalies[0].message);
      else toast.success('Показание сохранено');
      if (queue.length === 1) {
        draft.current = null;
        navigate('/history?meterId=' + meter.id, { replace: true });
      } else {
        const nextIndex = Math.min(index, queue.length - 2);

        setIndex(nextIndex);
        setQueue((prev) => prev.filter((_, i) => i !== index));
        window.scrollTo(0, 0);
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }
  const compactStatus = queue.length === 1 && (item.pending || item.ok);
  const status = (
    <div className="result" role="status">
      {item.pending ? (
        <>
          <LoaderCircle className="animate-spin" size={16} />
          Распознаём цифры…
        </>
      ) : item.ok ? (
        <>
          <Check size={18} />
          {item.example ? 'Пример' : 'Распознано'} · уверенность {Math.round(item.confidence * 100)}%
        </>
      ) : (
        <span className="notice">{item.error || 'Введите цифры вручную или переснимите счётчик.'}</span>
      )}
    </div>
  );
  return (
    <div className="scan-page">
      <div className="page-title">
        <h1>Снять показания</h1>
        <label className="demo-mode">
          <ScanLine size={17} /> {item.example ? 'Демо' : 'Пример'} <ChevronDown size={15} />
          <select
            aria-label="Сценарий демо"
            value={item.example || ''}
            disabled={saving}
            onChange={(e) => example(e.target.value)}
          >
            <option value="">{item.example ? 'Закрыть пример' : 'Выберите пример'}</option>
            <option value="ok">Распознано</option>
            <option value="unrecognized">Не распознано</option>
            <option value="decrease">Ниже прошлого</option>
          </select>
        </label>
      </div>

      <form className="panel scanner" onSubmit={save}>
        <div className="meter-switch">
          <ResourceIcon type={meter.meter_type} />
          <div>
            <strong>{meter.location}</strong>
            <small>
              {typeLabel(meter.meter_type)} · № {meter.serial_number}
            </small>
          </div>
          <ChevronDown size={20} />
          <select
            id="scan-meter-select"
            aria-label="Прибор учёта"
            value={meter.id}
            disabled={saving}
            onChange={(e) => {
              setMeterId(Number(e.target.value));
              if (item.example) example(item.example);
              else if (item.file) loadFiles(queue.map((r) => r.file));
              else start([emptyReading()]);
            }}
          >
            {meters.map((m) => (
              <option key={m.id} value={m.id}>
                {m.location} · № {m.serial_number}
              </option>
            ))}
          </select>
        </div>
        <div className="scan-body">
          {hasImage && (
            <div className="photo-area">
              <div className="scan-line">
                {compactStatus ? (
                  status
                ) : (
                  <div className="queue">
                    {queue.length > 1 ? (
                      queue.map((r, i) => (
                        <button
                          type="button"
                          key={i}
                          title={r.file.name}
                          aria-pressed={i === index}
                          disabled={saving}
                          onClick={() => {
                            setIndex(i);
                            setError('');
                          }}
                        >
                          Фото {i + 1}
                        </button>
                      ))
                    ) : (
                      <span>{item.example ? 'Демонстрационный пример' : 'Снимок'}</span>
                    )}
                  </div>
                )}
                <button
                  type="button"
                  aria-label="Убрать снимок"
                  className="remove-photo"
                  disabled={saving}
                  onClick={removePhoto}
                >
                  <X size={18} />
                </button>
              </div>
              <MeterVisual item={item} meter={meter} />
              {!compactStatus && status}
            </div>
          )}
          <ReadingField
            item={item}
            meter={meter}
            disabled={saving || item.pending}
            onChange={(value) => update({ value, allowDecrease: false })}
          />
          <div className="prior">
            <Link to={'/history?meterId=' + meter.id}>
              <History size={17} />
              {last ? formatRuDate(last.reading_date) : 'История'}
            </Link>
            <span>{last ? format(last.final_value) : 'Первое показание'}</span>
            {last && valid && !below && <strong>+{format(value - last.final_value)}</strong>}
          </div>
          {below && (
            <div className="notice">
              <span className="flex gap-2">
                <AlertCircle size={18} />
                Показание меньше предыдущего. Проверьте цифры и номер прибора.
              </span>
              <label className="flex gap-2 items-center mt-3">
                <input
                  type="checkbox"
                  required
                  checked={item.allowDecrease}
                  onChange={(e) => update({ allowDecrease: e.target.checked })}
                />
                Подтверждаю замену или поверку
              </label>
            </div>
          )}
          <CameraCapture
            autoStart={params.has('camera')}
            onFilesSelected={loadFiles}
            hasImage={hasImage}
            secondary={reviewing}
            disabled={saving}
            meter={meter}
          />
          {reviewing && !item.pending && (
            <>
              <details className="reading-options">
                <summary>
                  <CalendarDays size={17} />
                  {item.date ? formatRuDate(item.date + 'T12:00:00') : 'Выберите дату'}
                  <MessageSquare size={16} /> <span>{item.comment.trim() || 'Комментарий'}</span>
                  <ChevronDown size={17} />
                </summary>
                <div className="reading-details">
                  <label>
                    Дата снятия
                    <input
                      id="reading-date"
                      type="date"
                      required
                      onInvalid={(e) => {
                        e.target.closest('details').open = true;
                      }}
                      className="ui-input"
                      value={item.date}
                      onChange={(e) => update({ date: e.target.value })}
                    />
                  </label>
                  <label>
                    Комментарий
                    <input
                      id="reading-comment"
                      className="ui-input"
                      value={item.comment}
                      placeholder="Необязательно"
                      onChange={(e) => update({ comment: e.target.value })}
                    />
                  </label>
                </div>
              </details>
              {error && (
                <div role="alert" className="notice">
                  {error}
                </div>
              )}
              <Button type="submit" variant="primary" size="lg" disabled={saving || !valid || !item.date}>
                <Check size={19} />
                {saving
                  ? 'Сохраняем…'
                  : queue.length > 1
                    ? 'Сохранить и продолжить'
                    : 'Сохранить показание'}
              </Button>
            </>
          )}
        </div>
      </form>
    </div>
  );
}
