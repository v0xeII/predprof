import { UnavailableMeter } from '../components/UnavailableMeter';
import { useState, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { scanQueue } from '../lib/scanQueue';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertCircle, CalendarDays, Check, ChevronDown, History, ImageOff, ScanLine, X, LoaderCircle } from 'lucide-react';
import { toast } from 'sonner';
import { readingsApi, isDemo } from '../api/client';
import { ScaleCrop } from '../components/ScaleCrop';
import { CameraCapture } from '../components/CameraCapture';
import { MeterVisual } from '../components/MeterVisual';
import { ReadingField } from '../components/ReadingField';
import { Button } from '../components/ui/Button';
import { ResourceIcon } from '../components/ui/Badge';
import {
  newestFirst,
  readingDay,
  hasDraft,
  formatAddress,
  formatConfidence,
  formatRuNumber,
  formatRuDate,
  typeLabel,
  unitForType,
} from '../lib/utils';

const MAX_PHOTO_BYTES = 15 * 1024 * 1024;

function requestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // На локальном HTTP доступен getRandomValues, даже когда randomUUID скрыт браузером.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(
    bytes,
    (b, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + b.toString(16).padStart(2, '0')
  ).join('');
}

function emptyReading(file = null) {
  return {
    file,
    localId: requestId(),
    pending: !!file && file.size <= MAX_PHOTO_BYTES,
    error: file?.size > MAX_PHOTO_BYTES ? 'Файл больше 15 МиБ. Выберите другой снимок.' : null,
    ok: false,
    value: '',
    recognized_value: null,
    date: readingDay(),
    dateChanged: false,
    comment: '',
    allowDecrease: false,
  };
}

function fromResult(item, result, decimals) {
  return {
    ...item,
    ...result,
    pending: false,
    // У повторно выделенной шкалы мог остаться ручной ввод.
    value: item.value || (result.ok ? result.recognized_value.toFixed(decimals).replace('.', ',') : ''),
  };
}

function DigitHint({ item, whole, correction }) {
  const mask = item.digit_hint;
  const digits = item.ok ? item.raw_digits : mask;
  const original = [...mask].flatMap((digit, i) => digit === '?' ? [i + 1] : []);
  // Сопоставляем разряды с учётом нулей в начале шкалы и после запятой.
  const current = correction == null ? digits
    : correction.toFixed(mask.length - whole).replace('.', '').padStart(mask.length, '0');
  const positions = original.filter(p => digits[p - 1] === current[p - 1]);
  const spoken = [...digits].map(digit => digit === '?' ? 'неясно' : digit).join(', ');
  const marked = positions.length === 1 ? 'Отмечена позиция ' : 'Отмечены позиции ';
  const label = 'Разряды слева направо. ' + spoken + '.' + (positions.length ? ' ' + marked + positions.join(', ') : '');
  let message = positions.length === 1
    ? 'Сверьте все цифры по фото, особенно подчёркнутую.'
    : 'Сверьте все цифры по фото, особенно подчёркнутые.';
  if (!positions.length) {
    const i = original[0] - 1;
    const where = i === digits.length - 1 ? 'Последняя цифра' : 'Цифра на позиции ' + original[0];
    message = original.length === 1
      ? where + ' изменена с ' + digits[i] + ' на ' + current[i] + '.'
      : 'Вы изменили все спорные цифры.';
  }
  return (
    <div className="digit-hint">
      <span className="hint-value" role="img" aria-label={label}>
        {[...digits].map((digit, i) => (
          <span key={i}>
            {i === whole && ','}
            {positions.includes(i + 1) ? <mark>{digit}</mark> : digit}
          </span>
        ))}
      </span>
      <span>{item.ok ? message : 'Сверьте все цифры по фото и введите показание целиком.'}</span>
    </div>
  );
}

export default function ScanPage(props) {
  const [params] = useSearchParams();
  const target = params.get('meterId');
  const [, setRefresh] = useState(0);
  const navigate = useNavigate();
  const saved = props.draft.current;
  if (target !== null && !props.meters.some((m) => String(m.id) === target)) return <UnavailableMeter />;
  if (
    !target &&
    !saved?.meterId &&
    props.meters.length > 1 &&
    (params.has('camera') || saved?.files?.length)
  ) {
    return (
      <section className="scan-page scan-choice">
        <h1>Выберите прибор</h1>
        <div className="paper">
          {props.meters.map((meter) => (
            <button
              key={meter.id}
              className="meter-switch w-full text-left"
              onClick={() =>
                navigate('/scan?meterId=' + meter.id + (params.has('camera') ? '&camera=1' : ''), {
                  replace: true,
                })
              }
            >
              <ResourceIcon type={meter.meter_type} />
              <div>
                <strong>{formatAddress(meter.location)}</strong>
                <small>
                  <span>№ {meter.serial_number}</span>
                  <span>{typeLabel(meter.meter_type)}</span>
                </small>
              </div>
              <ChevronDown size={18} className="-rotate-90" />
            </button>
          ))}
        </div>
      </section>
    );
  }
  if (target && saved?.meterId && String(saved.meterId) !== target && hasDraft(saved)) {
    return (
      <section className="paper empty space-y-4">
        <h1>Остались несохранённые показания</h1>
        <Link className="btn primary" to="/scan">
          Вернуться к черновику
        </Link>
        <Button
          onClick={() => {
            props.draft.current = null;
            setRefresh((n) => n + 1);
          }}
        >
          Удалить черновик и сменить прибор
        </Button>
      </section>
    );
  }
  const source = props.meters.find(m => m.id === saved?.meterId);
  if (source && saved.scaleVersion != null && saved.scaleVersion !== source.scale_version) {
    return (
      <section className="paper empty space-y-4">
        <h1>Параметры прибора изменились</h1>
        <p>Проверьте номер {source.serial_number}, ресурс и разряды. Перед сохранением нужно сверить цифры заново.</p>
        <p>Снимки останутся в очереди. Ручные значения будут сброшены.</p>
        <Button variant="primary" onClick={() => {
          const queue = saved.queue.map(row => ({ ...emptyReading(row.file), date: row.date, comment: row.comment }));
          props.draft.current = scanQueue(source.id, source.scale_version, queue);
          setRefresh(n => n + 1);
        }}>
          Начать сверку заново
        </Button>
      </section>
    );
  }
  return <ScanForm key={target} {...props} />;
}

function ScanForm({ meters, readings, onDataChanged, draft }) {
  const [params] = useSearchParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const [session] = useState(() => {
    const target = Number(params.get('meterId'));
    const saved = draft.current;
    const meterId = target || (hasDraft(saved) && saved.meterId) || meters[0]?.id;
    const useSaved = saved && (!saved.meterId || saved.meterId === meterId);
    if (useSaved && saved.snapshot) return saved;
    const files = useSaved && saved.files?.length ? saved.files : [];
    const queue = (useSaved && saved.queue) || (files.length ? files.map(emptyReading) : [emptyReading()]);
    const meter = meters.find(m => m.id === meterId);
    return scanQueue(meterId, meter?.scale_version, queue, useSaved ? saved.index || 0 : 0);
  });
  const meterId = session.meterId;
  const meter = meters.find((m) => m.id === meterId);
  const { queue, index, saving, error } = useSyncExternalStore(session.subscribe, session.snapshot);
  const [job, setJob] = useState(() => queue.filter((r) => r.pending));
  const setError = error => session.update({ error });
  const setIndex = index => session.update({ index });
  const setQueue = next => session.update({ queue: typeof next === 'function' ? next(session.queue) : next });
  const item = queue[index];
  const pending = useRef(new Set());

  useEffect(() => {
    pending.current = new Set(queue.filter((row) => row.pending).map((row) => row.localId));
    // Новые фрагменты ждут завершения текущей пачки, не прерывая соседние запросы.
    if (pending.current.size && !job.some(row => pending.current.has(row.localId))) {
      setJob(queue.filter(row => row.pending));
    }
  }, [queue, job]);

  useLayoutEffect(() => {
    if (!meter) return;
    if (hasDraft({ queue }) || queue.some(row => row.example)) draft.current = session;
    else if (draft.current === session) draft.current = null;
  }, [meter?.id, queue, session, draft]);

  useEffect(() => {
    if (!meter || !job.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    function receive(i, result) {
      if (signal.aborted) return;
      setQueue((prev) =>
        prev.map((row) =>
          row.pending && row.localId === job[i].localId ? fromResult(row, result, meter.decimal_digits) : row
        )
      );
    }
    function failPending(message) {
      job.forEach((_, i) => receive(i, { ok: false, error: message }));
    }
    const timeout =
      isDemo &&
      setTimeout(
        () => {
          failPending('Распознавание заняло слишком много времени. Введите показание вручную.');
          controller.abort();
        },
        30000 + job.length * 5000
      );
    async function run() {
      if (!isDemo) {
        for (const [index, row] of job.entries()) {
          if (signal.aborted) break;
          if (!pending.current.has(row.localId)) continue;
          const photo = new AbortController();
          const abort = () => photo.abort();
          const timer = setTimeout(abort, 40000);
          signal.addEventListener('abort', abort);
          try {
            receive(index, await readingsApi.recognize(meter.id, row.file, photo.signal));
          } catch (err) {
            receive(index, {
              ok: false,
              error: photo.signal.aborted
                ? 'Сервер долго не отвечает. Попробуйте ещё раз или введите цифры вручную.'
                : err.status
                  ? err.message
                  : 'Не удалось загрузить фото. Проверьте соединение.',
            });
          } finally {
            clearTimeout(timer);
            signal.removeEventListener('abort', abort);
          }
        }
      } else if (job[0].example) {
        const [result] = await readingsApi.recognize(meter.id, ['Пример'], job[0].example);
        receive(0, result);
      } else if (meter.display_mode === 'multi_dial') {
        failPending('Для стрелочного счётчика введите показание по фотографии вручную.');
      } else {
        if (!signal.aborted)
          await readingsApi.readPhotos(
            meter,
            job.map((r) => r.file),
            signal,
            receive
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
    return (
      !hasDraft({ queue }) || window.confirm('Заменить текущую очередь? Несохранённые правки будут потеряны.')
    );
  }
  function loadFiles(files) {
    if (files.length === 1 && canReplaceFile) {
      replacePhoto({ file: files[0] }, item.value);
      return;
    }
    const firstUpload = queue.length === 1 && !item.file && !item.example && !item.value;
    if (!firstUpload && !confirmReplace()) return;
    const next = files.map(emptyReading);
    if (firstUpload && next.length) {
      Object.assign(next[0], { date: item.date, dateChanged: item.dateChanged, comment: item.comment });
    }
    start(next);
  }
  function example(mode) {
    start(mode ? [{ ...emptyReading(), example: mode, pending: true }] : [emptyReading()]);
  }
  function replacePhoto(fragment, manualValue) {
    if (session.snapshot().saving || !session.open) return;
    const next = {
      ...emptyReading(fragment.file),
      ...fragment,
      date: item.date,
      dateChanged: item.dateChanged,
      comment: item.comment,
      value: manualValue,
    };
    setError('');
    setQueue(rows => rows.map(row => row.localId === item.localId ? next : row));
  }
  function previewFailed() {
    setQueue(rows => rows.map(row => row.localId === item.localId ? { ...row, previewFailed: true } : row));
  }
  function removePhoto() {
    pending.current.delete(item.localId);
    const remaining = queue.filter((_, i) => i !== index);
    setQueue(remaining.length ? remaining : [emptyReading()]);
    setIndex(Math.max(0, Math.min(index, remaining.length - 1)));
    setError('');
    if (!remaining.length) setJob([]);
  }

  if (!item) return null;
  if (!meter && meterId) return <UnavailableMeter />;
  if (!meter)
    return (
      <section className="paper empty space-y-4">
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
  const value = Number(item.value.replace(',', '.'));
  const comment = item.comment.trim() || null;
  // После потери ответа в истории уже может быть этот замер. При повторе
  // прежними остаются и ключ, и предыдущий замер, в том числе у первого фото.
  const sent = item.unconfirmed?.payload;
  const retry = sent && sent.final_value === value && sent.manual_comment === comment &&
    sent.reading_date.slice(0, 10) === item.date && item.unconfirmed.reset === item.allowDecrease;
  const last = retry
    ? item.unconfirmed.previous
    : readings.filter((r) => r.meter_id === meter.id).sort(newestFirst)[0];
  const valid =
    /^\d+([.,]\d+)?$/.test(item.value) &&
    value < 10 ** meter.scale_digits &&
    (item.value.split(/[.,]/)[1]?.length || 0) <= decimals;
  const below = valid && last && value < last.final_value;
  const beforeLast = last && item.date && item.date < readingDay(last.reading_date);
  const future = item.date && item.date > readingDay();
  const canSave =
    valid &&
    item.date &&
    !beforeLast &&
    !future &&
    !saving &&
    !item.pending &&
    (!below || (item.allowDecrease && item.comment.trim()));
  const manual = valid && value !== item.recognized_value;
  const reviewing = Boolean(item.file || item.example || item.value);
  const hasImage = Boolean(item.file || item.example);
  const canPreview = item.file && item.file.size <= MAX_PHOTO_BYTES && !item.previewFailed;
  const canReplaceFile = item.file && !item.pending && !item.recognition_id && !item.unconfirmed &&
    !item.ok && (item.error || item.previewFailed);
  function update(fields) {
    setError('');
    setQueue((prev) => prev.map((r, i) => (i === index ? { ...r, ...fields } : r)));
  }

  async function save(e) {
    e.preventDefault();
    if (!canSave || session.snapshot().saving) return;
    session.update({ saving: true, error: '' });
    let payload;
    try {
      payload = retry ? sent : {
        request_id: requestId(),
        previous_reading_id: last?.id ?? null,
        expected_scale_version: session.scaleVersion,
        recognition_id: item.recognition_id ?? null,
        meter_id: meter.id,
        reading_date: new Date(item.date + 'T12:00:00Z').toISOString(),
        recognized_value: item.recognized_value,
        final_value: value,
        is_manual_override: manual,
        manual_comment: comment,
        recognition_confidence: item.confidence,
        allow_decrease: Boolean(below && item.allowDecrease),
      };
      const result = await readingsApi.create(payload);
      payload = null;
      const active = draft.current === session && session.open;
      session.confirm(item.localId);
      if (!session.queue.length && draft.current === session) draft.current = null;
      if (active) {
        if (result.anomalies?.length) toast.warning('Сохранено. ' + result.anomalies[0].message);
        else if (session.queue.length) toast.success('Показание сохранено');
        if (!session.queue.length) navigate('/history?meterId=' + meter.id, { replace: true });
        else window.scrollTo(0, 0);
      } else if (draft.current === session) toast.success('Показание сохранено');
      try {
        await onDataChanged();
      } catch {
        toast.error('Показание сохранено. Не удалось обновить историю.', {
          action: {
            label: 'Обновить',
            onClick: () => onDataChanged().catch(() => toast.error('История недоступна')),
          },
        });
      }
    } catch (e) {
      if (payload && ((!isDemo && !e.status) || e.status === 408 || e.status >= 500)) {
        update({ unconfirmed: { payload, previous: last, reset: item.allowDecrease } });
        return;
      }
      if (sent) update({ unconfirmed: null });
      if (e.code === 'stale_previous' || e.code === 'scale_changed') {
        update({ allowDecrease: false });
        await onDataChanged().catch(() => {});
      }
      setError(
        e.status || isDemo
          ? e.message
          : 'Не удалось сохранить показание. Проверьте соединение и повторите попытку.'
      );
    } finally {
      session.update({ saving: false });
    }
  }
  const showHint = item.digit_hint?.includes('?') &&
    item.digit_hint.length === meter.scale_digits + decimals &&
    (!item.ok || item.raw_digits?.length === item.digit_hint.length);
  const photoTools = canPreview && queue.length === 1 && showHint;
  const compactStatus = queue.length === 1 && (item.pending || (item.ok && !showHint));
  const status = (
    <div className="result" role="status">
      {item.pending ? (
        <>
          <LoaderCircle className="animate-spin" size={16} />
          Распознаём цифры…
        </>
      ) : showHint ? (
        <DigitHint item={item} whole={meter.scale_digits} correction={item.ok && manual ? value : null} />
      ) : item.ok ? (
        <>
          <Check size={18} />
          {item.example ? 'Пример' : 'Распознано'}
          {item.confidence != null && <span>уверенность {formatConfidence(item.confidence)}</span>}
        </>
      ) : (
        <span className="notice">{item.error || 'Введите цифры вручную или переснимите счётчик.'}</span>
      )}
    </div>
  );
  return (
    <div className={hasImage ? 'scan-page' : 'scan-page scan-entry'}>
      <div className="page-title">
        <h1>{hasImage ? 'Сверьте цифры' : 'Снять показания'}</h1>
        {isDemo && (
          <label className="demo-mode">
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
          </label>
        )}
      </div>

      <form className="scanner" onSubmit={save}>
        <div className="meter-switch">
          <ResourceIcon type={meter.meter_type} />
          <div>
            <strong>{formatAddress(meter.location)}</strong>
            <small>
              <span>№ {meter.serial_number}</span>
              <span>{typeLabel(meter.meter_type)}</span>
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
              draft.current = item.file ? { files: queue.map((row) => row.file) } : null;
              navigate('/scan?meterId=' + e.target.value, { replace: true });
            }}
          >
            {meters.map((m) => (
              <option key={m.id} value={m.id}>
                № {m.serial_number} {m.location}
              </option>
            ))}
          </select>
        </div>
        <div className="scan-body">
          <div className="capture-side">
            {hasImage && (
              <div className="photo-area" data-inline-tools={photoTools || undefined}>
                <div className="scan-line">
                  {compactStatus ? (
                    status
                  ) : (
                    <div className="queue">
                      {queue.length > 1 ? (
                        queue.map((r, i) => (
                          <button
                            type="button"
                            key={r.localId}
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
                        <span>{item.example ? 'Пример' : 'Снимок'}</span>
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
                {!item.file || canPreview ? (
                  <MeterVisual key={item.localId} item={item} meter={meter} onPreviewError={previewFailed} />
                ) : (
                  <div className="unreadable-photo">
                    <ImageOff size={18} aria-hidden="true" />
                    <bdi>{item.file.name}</bdi>
                  </div>
                )}
                {!compactStatus && status}
                {canReplaceFile && queue.length > 1 && (
                  <small>Выберите одно фото для замены. Остальные останутся в очереди.</small>
                )}
                {!isDemo && !item.pending && !item.recognition_id && (
                  <small className="mt-1">При ручном вводе этот снимок не сохранится.</small>
                )}
              </div>
            )}
            <CameraCapture
              autoStart={params.has('camera')}
              onFilesSelected={loadFiles}
              hasImage={hasImage}
              secondary={reviewing}
              disabled={saving}
              meter={meter}
            >
              {canPreview && !(isDemo && meter.display_mode === 'multi_dial') && (
                <ScaleCrop
                  item={item}
                  demo={isDemo}
                  dial={meter.display_mode === 'multi_dial'}
                  disabled={saving || item.pending}
                  onCrop={replacePhoto}
                />
              )}
            </CameraCapture>
          </div>
          <ReadingField
            autoFocus={state?.manualEntry === true && !item.file}
            item={item}
            meter={meter}
            disabled={saving || item.pending}
            onChange={(value) => update({ value, allowDecrease: false })}
          />
          <div className="entry-side">
            <div className="prior">
              <Link to={'/history?meterId=' + meter.id}
                aria-label={last ? 'Предыдущее показание за ' + formatRuDate(last.reading_date) : 'История'}>
                <History size={17} />
                {last ? formatRuDate(last.reading_date) : 'История'}
              </Link>
              <span>{last ? format(last.final_value) : 'Первое показание'}</span>
              {last && valid && !below && (
                <>
                  <span>Расход</span>
                  <strong>+{format(value - last.final_value)}</strong>
                </>
              )}
            </div>
            {future && <p className="notice" role="alert">Дата снятия не может быть позже сегодняшней.</p>}
            {beforeLast && (
              <p className="notice" role="alert">Выберите дату не раньше {formatRuDate(last.reading_date)}.</p>
            )}
            {below && (
              <div className="notice decrease-notice" role="alert">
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
            <div className="reading-details">
              <div>
                <label htmlFor="reading-date">Дата снятия</label>
                <div className="local-date">
                  <input
                    id="reading-date"
                    disabled={saving}
                    type="date"
                    lang="ru"
                    required
                    min={last ? readingDay(last.reading_date) : '0001-01-01'}
                    max={readingDay()}
                    className="ui-input"
                    value={item.date}
                    onChange={(e) => update({ date: e.target.value, dateChanged: true })}
                  />
                  {item.date && (
                    <span className="ui-input" aria-hidden="true">
                      {item.date.split('-').reverse().join('.')}
                      <CalendarDays size={16} />
                    </span>
                  )}
                </div>
              </div>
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

            {sent && !saving && (
              <p role="alert" className="notice">
                {retry ? 'Сервер не подтвердил запись. Повторите отправку. Если замер уже принят, второй записи не будет.' : (
                  <>Ответ на первую отправку не пришёл. Перед сохранением правок проверьте{' '}
                    <Link className="underline" to={'/history?meterId=' + meter.id}>историю прибора</Link>.
                  </>
                )}
              </p>
            )}
            {error && (
              <div role="alert" className="notice">
                {error}
              </div>
            )}
            <div className="scan-save">
              <Button type="submit" variant="primary" size="lg" disabled={!canSave}>
                {saving ? <LoaderCircle className="animate-spin" size={19} /> : <Check size={19} />}
                {saving ? 'Сохраняем…' : retry ? 'Повторить отправку' : queue.length > 1 ? 'Сохранить и продолжить' : 'Сохранить показание'}
              </Button>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
