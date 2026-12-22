import { UnavailableMeter } from '../components/UnavailableMeter';
import { useState, useEffect, useRef } from 'react';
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
import { readingsApi, isDemo } from '../api/client';
import { CameraCapture } from '../components/CameraCapture';
import { MeterVisual } from '../components/MeterVisual';
import { ReadingField } from '../components/ReadingField';
import { Button } from '../components/ui/Button';
import { ResourceIcon } from '../components/ui/Badge';
import { newestFirst, readingDay, hasDraft, formatRuNumber, formatRuDate, typeLabel, unitForType } from '../lib/utils';

function emptyReading(file = null) {
  return {
    file,
    pending: !!file && file.size <= 15 * 1024 * 1024,
    error: file?.size > 15 * 1024 * 1024 ? 'Файл больше 15 МиБ. Выберите другой снимок.' : null,
    ok: false,
    value: '',
    recognized_value: null,
    date: readingDay(),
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

export default function ScanPage(props) {
  const [params] = useSearchParams();
  const target = params.get('meterId');
  const [, setRefresh] = useState(0);
  const navigate = useNavigate();
  const saved = props.draft.current;
  if (target !== null && !props.meters.some(m => String(m.id) === target)) return <UnavailableMeter />;
  if (!target && !saved?.meterId && props.meters.length > 1 && (params.has('camera') || saved?.files?.length)) {
    return (
      <section className="scan-page space-y-4">
        <h1>Выберите прибор</h1>
        {props.meters.map(meter => (
          <button key={meter.id} className="meter-switch w-full text-left" onClick={() =>
            navigate('/scan?meterId=' + meter.id + (params.has('camera') ? '&camera=1' : ''), { replace: true })
          }>
            <ResourceIcon type={meter.meter_type} />
            <div>
              <strong>{meter.location}</strong>
              <small>{typeLabel(meter.meter_type)} · № {meter.serial_number}</small>
            </div>
          </button>
        ))}
      </section>
    );
  }
  if (target && saved?.meterId && String(saved.meterId) !== target && hasDraft(saved)) {
    return (
      <section className="panel empty space-y-4">
        <h1>Остались несохранённые показания</h1>
        <Link className="btn primary" to="/scan">Вернуться к черновику</Link>
        <Button onClick={() => { props.draft.current = null; setRefresh(n => n + 1); }}>
          Удалить черновик и сменить прибор
        </Button>
      </section>
    );
  }
  return <ScanForm key={target} {...props} />;
}

function ScanForm({ meters, readings, onDataChanged, draft }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [initial] = useState(() => {
    const target = Number(params.get('meterId'));
    const saved = draft.current;
    const meterId = target || (hasDraft(saved) && saved.meterId) || meters[0]?.id;
    const useSaved = saved && (!saved.meterId || saved.meterId === meterId);
    const files = useSaved && saved.files?.length ? saved.files : [];
    const queue = (useSaved && saved.queue) || (files.length ? files.map(emptyReading) : [emptyReading()]);
    return { meterId, queue, index: useSaved ? saved.index || 0 : 0 };
  });
  const meterId = initial.meterId;
  const meter = meters.find((m) => m.id === meterId);
  const attempt = useRef(null);
  const [queue, setQueue] = useState(initial.queue);
  const [index, setIndex] = useState(initial.index);
  const [job, setJob] = useState(() => initial.queue.filter((r) => r.pending));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const item = queue[index];

  useEffect(() => {
    if (meter) draft.current = hasDraft({queue}) || queue.some(row => row.example)
      ? { meterId: meter.id, queue, index } : null;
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
      if (!isDemo) {
        for (const [index, row] of job.entries()) {
          if (signal.aborted) break;
          try {
            receive(index, await readingsApi.recognize(meter.id, row.file, signal));
          } catch (err) {
            receive(index, { ok: false, error: err.message || 'Не удалось обработать фото.' });
          }
        }
      } else if (job[0].example) {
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
  function confirmReplace() {
    return !hasDraft({ queue }) || window.confirm('Заменить текущую очередь? Несохранённые правки будут потеряны.');
  }
  function loadFiles(files) {
    if (!confirmReplace()) return;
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

  if (!meter && meterId) return <UnavailableMeter />;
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
    .sort(newestFirst)[0];
  const value = Number(item.value.replace(',', '.'));
  const valid =
    /^\d+([.,]\d+)?$/.test(item.value) &&
    value < 10 ** meter.scale_digits &&
    (item.value.split(/[.,]/)[1]?.length || 0) <= decimals;
  const below = valid && last && value < last.final_value;
  const beforeLast = last && item.date && item.date < readingDay(last.reading_date);
  const canSave = valid && item.date && !beforeLast && !saving && !item.pending &&
    (!below || (item.allowDecrease && item.comment.trim()));
  const manual = valid && value !== item.recognized_value;
  const reviewing = Boolean(item.file || item.example || item.value);
  const hasImage = Boolean(item.file || item.example);
  function update(fields) {
    setError('');
    setQueue((prev) => prev.map((r, i) => (i === index ? { ...r, ...fields } : r)));
  }

  async function save(e) {
    e.preventDefault();
    if (!canSave) return;
    setSaving(true);
    try {
      const payload = {
        previous_reading_id: last?.id ?? null,
        recognition_id: item.recognition_id ?? null,
        meter_id: meter.id,
        reading_date: new Date(item.date + 'T12:00:00Z').toISOString(),
        recognized_value: item.recognized_value,
        final_value: value,
        is_manual_override: manual,
        manual_comment: item.comment.trim() || null,
        recognition_confidence: item.confidence,
        allow_decrease: Boolean(below && item.allowDecrease),
      };
      const signature = JSON.stringify(payload);
      if (attempt.current?.signature !== signature || attempt.current?.item !== item) {
        attempt.current = { signature, item, id: isDemo && !crypto.randomUUID
          ? Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
          : crypto.randomUUID() };
      }
      const result = await readingsApi.create({ ...payload, request_id: attempt.current.id });
      attempt.current = null;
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
      try {
        await onDataChanged();
      } catch {
        toast.error('Показание сохранено. Не удалось обновить историю.', {
          action: { label: 'Обновить', onClick: () => onDataChanged().catch(() => toast.error('История недоступна')) },
        });
      }
    } catch (e) {
      if (e.code === 'stale_previous') {
        update({ allowDecrease: false });
        await onDataChanged().catch(() => {});
      }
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
          {item.example ? 'Пример' : 'Распознано'}{item.confidence != null && ' · уверенность ' + Math.round(item.confidence * 100) + '%'}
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
        {isDemo && <label className="demo-mode">
          <ScanLine size={17} /> {item.example ? 'Демо' : 'Пример'} <ChevronDown size={15} />
          <select
            aria-label="Сценарий демо"
            value={item.example || ''}
            disabled={saving}
            onChange={(e) => confirmReplace() && example(e.target.value)}
          >
            <option value="">{item.example ? 'Закрыть пример' : 'Выберите пример'}</option>
            <option value="ok">Распознано</option>
            <option value="unrecognized">Не распознано</option>
            <option value="decrease">Ниже прошлого</option>
          </select>
        </label>}
      </div>

      <form className="scanner" onSubmit={save}>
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
              if (!confirmReplace()) return;
              draft.current = item.file ? { files: queue.map(row => row.file) } : null;
              navigate('/scan?meterId=' + e.target.value, { replace: true });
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
              {(!item.file || item.file.size <= 15 * 1024 * 1024) && <MeterVisual item={item} meter={meter} />}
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
          {beforeLast && <p className="notice" role="alert">Дата не может быть раньше последнего замера.</p>}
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
                  disabled={saving}
                  checked={item.allowDecrease}
                  onChange={(e) => update({ allowDecrease: e.target.checked })}
                />
                Подтверждаю сброс шкалы. Укажу причину в комментарии.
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
              <details className="reading-options" open={below || undefined}>
                <summary>
                  <CalendarDays size={17} />
                  {item.date ? formatRuDate(item.date + 'T12:00:00Z') : 'Выберите дату'}
                  <MessageSquare size={16} /> <span>{item.comment.trim() || 'Комментарий'}</span>
                  <ChevronDown size={17} />
                </summary>
                <div className="reading-details">
                  <label>
                    Дата снятия
                    <input
                      id="reading-date"
                      disabled={saving}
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
                      disabled={saving}
                      maxLength={500}
                      required={Boolean(below)}
                      className="ui-input"
                      value={item.comment}
                      placeholder={below ? 'Причина сброса' : 'Необязательно'}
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
              <Button type="submit" variant="primary" size="lg" disabled={!canSave}>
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
