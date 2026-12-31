import { useEffect, useRef, useState } from 'react';
import { useDashboard } from '../lib/useDashboard';
import { Link, useNavigate } from 'react-router-dom';
import {
  Search,
  ListFilter,
  ChevronDown,
  X,
  Camera,
  ChevronLeft,
  ChevronRight,
  ImagePlus,
  TriangleAlert,
  Plus,
  PencilLine,
} from 'lucide-react';
import { hasDraft, formatRuNumber, formatRuDate, needsWideReading, readingDay, unitForType, typeLabel } from '../lib/utils';

const groups = [
  ['check', 'На проверку'],
  ['missing', 'Осталось снять'],
  ['normal', 'В норме'],
];

function JournalSearch({ query, setQuery }) {
  const [editing, setEditing] = useState(false);
  const trigger = useRef(null);
  const input = useRef(null);
  const expanded = editing || !!query;
  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  function close() {
    if (query) setQuery('');
    setEditing(false);
    trigger.current?.focus();
  }

  return (
    <>
      <button className="search-toggle" ref={trigger} aria-expanded={expanded}
        aria-controls="journal-search" aria-label={expanded ? 'Закрыть поиск' : 'Открыть поиск'}
        onClick={() => expanded ? close() : setEditing(true)}>
        {expanded ? <X size={20} /> : <Search size={20} />}
      </button>
      <div className="search-field" id="journal-search">
        <Search size={20} />
        <input ref={input} value={query} placeholder="Адрес или номер"
          aria-label="Поиск по адресу, номеру или владельцу" onChange={e => setQuery(e.target.value)}
          onKeyDown={e => { if (e.key === 'Escape') close(); }} />
        {query && <button aria-label="Очистить поиск" onClick={() => {
          setEditing(true);
          setQuery('');
          input.current.focus();
        }}><X size={18} /></button>}
      </div>
    </>
  );
}

function statusText(reading) {
  const issues = reading.anomalies;
  const spike = issues.find(a => a.anomaly_type === 'consumption_spike');
  const period = issues.find(a => ['period_too_long', 'period_too_short'].includes(a.anomaly_type));
  const labels = [];
  if (spike) {
    const growth = spike.details?.growth_percent;
    labels.push(growth != null && growth >= 0.1 && growth < 10000
      ? 'Рост ' + growth.toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + '%'
      : 'Рост расхода');
  }
  if (issues.some(a => a.anomaly_type === 'decreasing_value')) labels.push('Снижение');
  if (period) {
    const days = period.details?.interval_days;
    const interval = days == null ? 'Интервал' : days + '\u00a0дн.';
    labels.push(days == null ? interval : 'Интервал ' + interval);
  }
  return labels.length ? labels.map(label => <span key={label}>{label}</span>) : 'На проверку';
}

function Amounts({ reading, unit, format, review }) {
  const spike = reading.anomalies?.find(a => a.anomaly_type === 'consumption_spike');
  const before = spike?.details?.previous_delta;
  const corrected = review && reading.is_manual_override && reading.recognized_value != null
    && reading.recognized_value !== reading.final_value;
  return (
    <div className="entry-amounts">
      {reading.consumption_delta != null && (
        <span className="entry-delta">
          <span className="amount-label">Расход </span>
          <strong>{format(reading.consumption_delta)} {unit}</strong>
          {before != null && <small>Было {format(before)} {unit}</small>}
        </span>
      )}
      <span className="entry-value">
        <span className="amount-label">Показание </span>
        <strong>{format(reading.final_value)} {unit}</strong>
        {corrected && <small>Распознано {format(reading.recognized_value)}</small>}
      </span>
    </div>
  );
}

function MeterRow({ meter, reading, previous, status, admin, pending }) {
  const unit = unitForType(meter.meter_type);
  const format = value => formatRuNumber(value, meter.decimal_digits);
  const scan = '/scan?meterId=' + meter.id;
  const action = pending ? 'К черновику' : 'Снять показания';
  const review = status === 'check';
  return (
    <li className="reading-entry" data-long={needsWideReading(reading, meter.decimal_digits) || undefined}>
      <Link className="meter-row" state={!reading && !pending ? { manualEntry: true } : null} to={reading
        ? `/history?meterId=${meter.id}&readingId=${reading.id}` : scan}>
        <div className="entry-meter">
          <b className="place">{meter.location}</b>
          <small id={'meter-info-' + meter.id}>
            <span>{typeLabel(meter.meter_type)} № {meter.serial_number}</span>
            {reading && <time dateTime={readingDay(reading.reading_date)}>{formatRuDate(reading.reading_date)}</time>}
            {reading?.is_manual_override && <PencilLine size={14} aria-label="Ручная правка" />}
            {admin && meter.owner_name && <span>{meter.owner_name}</span>}
          </small>
          {review && (
            <span className="status check" title={reading.anomalies.map(a => a.message).join('\n')}>
              <TriangleAlert size={16} /><span>{statusText(reading)}</span>
            </span>
          )}
          {!reading && (
            <small className="entry-previous">
              {previous
                ? 'Было ' + format(previous.final_value) + ' ' + unit + ' · ' + formatRuDate(previous.reading_date)
                : 'Нет показаний'}
            </small>
          )}
        </div>
        {reading && <Amounts reading={reading} format={format} unit={unit} review={review} />}
        {review && <span className="row-action">Сверить <ChevronRight size={17} /></span>}
        {!reading && !pending && <span className="row-action">Ввести вручную</span>}
      </Link>
      <Link className={'entry-camera' + (pending ? ' resume' : '')}
        aria-label={action + ' · ' + meter.location} title={action}
        aria-describedby={'meter-info-' + meter.id}
        to={pending ? scan : scan + '&camera=1'}>
        {pending ? <><PencilLine size={18} />Черновик</> : <><Camera size={20} />{!reading && 'Снять'}</>}
      </Link>
    </li>
  );
}

function TaskGroup({ status, label, rows, filter, setFilter, admin, draftId }) {
  if (!rows.length) return null;
  const selected = filter === status;
  return (
    <section className={'task-group ' + status} aria-labelledby={'group-' + status}>
      <h2 id={'group-' + status}>
        <button aria-pressed={selected} onClick={() => setFilter(selected ? '' : status)}
          title={selected ? 'Показать все группы' : 'Показать только эту группу'}>
          {label} <span>{rows.length}</span>
          {selected ? <X size={17} /> : <ListFilter size={17} />}
        </button>
      </h2>
      <ul className="entries">
        {rows.map(row => (
          <MeterRow key={row.meter.id} {...row} admin={admin} pending={draftId === row.meter.id} />
        ))}
      </ul>
    </section>
  );
}

export default function DashboardPage({ meters, readings, draft, user }) {
  const navigate = useNavigate();
  const { month, shift, filter, setFilter, kind, setKind, query, setQuery,
    reset, rows, shown, filtered } =
    useDashboard(meters, readings, user);

  if (!meters.length) {
    return (
      <section className="round-start">
        <h1>Первый обход</h1>
        <p>Добавьте счётчик воды или электроэнергии. Понадобятся адрес, заводской номер и число разрядов на шкале.</p>
        <Link className="btn primary" to="/meters?add=1"><Plus size={19} />Добавить прибор</Link>
      </section>
    );
  }

  const done = rows.filter(row => row.reading).length;
  const complete = rows.every(row => row.status === 'normal');
  const draftId = hasDraft(draft?.current) ? draft.current.meterId : null;
  // Без однозначного выбора сделаем привязку файла на экране съёмки.
  function upload(event) {
    const files = Array.from(event.target.files);
    event.target.value = '';
    if (!files.length) return;
    if (hasDraft(draft.current) && !window.confirm('Заменить несохранённые снимки и правки?')) return;
    const meterId = shown.length === 1 ? shown[0].meter.id : null;
    draft.current = { files, meterId };
    navigate(meterId ? '/scan?meterId=' + meterId : '/scan');
  }

  return (
    <div className="reading-home">
      <header className="reading-head">
        <div className="month-nav">
          <div aria-live="polite">
            <h1>{month.toLocaleDateString('ru-RU', { month: 'long' })} {month.getFullYear()}</h1>
            <p>Снято <strong>{done} из {rows.length}</strong>{complete && ' · Обход завершён'}</p>
          </div>
          <button aria-label="Предыдущий месяц" onClick={() => shift(-1)}><ChevronLeft size={21} /></button>
          <button aria-label="Следующий месяц" onClick={() => shift(1)}><ChevronRight size={21} /></button>
        </div>
        <div className="journal-tools">
          <label className="kind-filter">
            <span aria-hidden="true">{kind ? typeLabel(kind) : 'Все ресурсы'}</span>
            <ChevronDown size={18} />
            <select aria-label="Ресурс" value={kind} onChange={e => setKind(e.target.value)}>
              <option value="">Все ресурсы</option>
              <option value="water">Вода</option>
              <option value="electricity">Электроэнергия</option>
            </select>
          </label>
          <JournalSearch query={query} setQuery={setQuery} />
          <label className="btn import-readings" title="Загрузить фото">
            <ImagePlus size={21} />
            <span>Загрузить фото</span>
            <input type="file" className="sr-only" multiple accept="image/*" onChange={upload} />
          </label>
        </div>
      </header>
      <section className="reading-list" aria-label="Журнал показаний">
        {filtered && (
          <div className="match-count">
            <span role="status">В списке {shown.length} из {rows.length}</span>
            <button className="link" onClick={reset}>Сбросить</button>
          </div>
        )}
        {groups.map(([status, label]) => (
          <TaskGroup key={status} status={status} label={label}
            rows={shown.filter(row => row.status === status)} filter={filter} setFilter={setFilter}
            admin={user?.role === 'admin'} draftId={draftId} />
        ))}
        {!shown.length && <div className="empty" role="status">Таких приборов нет. Измените поиск или сбросьте фильтры.</div>}
      </section>
    </div>
  );
}
