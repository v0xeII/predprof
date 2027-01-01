import { useEffect, useRef, useState } from 'react';
import { ComparedNumber } from '../components/ComparedNumber';
import { useDashboard } from '../lib/useDashboard';
import { Link, useNavigate } from 'react-router-dom';
import {
  Search,
  ListFilter,
  Droplet,
  Zap,
  History,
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
import { hasDraft, formatAddress, formatRuNumber, formatRuDate, needsWideReading, readingDay, unitForType, typeLabel } from '../lib/utils';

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
        {expanded ? <span>Закрыть<span> поиск</span></span> : <Search size={20} />}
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
      ? 'Расход вырос на ' + growth.toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + '%'
      : 'Рост расхода');
  }
  if (issues.some(a => a.anomaly_type === 'decreasing_value')) labels.push('Снижение показания');
  if (period) {
    const days = period.details?.interval_days;
    const interval = days == null ? 'Интервал' : days + '\u00a0дн.';
    labels.push(days == null ? interval : 'Интервал ' + interval);
  }
  return labels.length ? labels.map(label => <span key={label}>{label}</span>) : 'На проверку';
}

const monthName = new Intl.DateTimeFormat('ru-RU', { month: 'long', timeZone: 'UTC' });
const plurals = new Intl.PluralRules('ru');
const monthsDative = [
  'январю', 'февралю', 'марту', 'апрелю', 'маю', 'июню',
  'июлю', 'августу', 'сентябрю', 'октябрю', 'ноябрю', 'декабрю',
];

function labelMonth(period) {
  const name = monthName.format(new Date(period + '-01T12:00:00Z'));
  return name[0].toUpperCase() + name.slice(1);
}

function MonthNav({ calendar, done, total, complete }) {
  const { period, today, shift, selectMonth, options, previousMonth, previousAlerts, filtered } = calendar;
  const reviewLink = period === today && !filtered && previousAlerts > 0;
  const word = { one: 'отклонение', few: 'отклонения', many: 'отклонений' }[plurals.select(previousAlerts)];
  return (
    <div className="month-nav">
      <div className="month-info">
        <div className="month-picker">
          <h1>{labelMonth(period)} <span>{period.slice(0, 4)}</span></h1>
          <ChevronDown size={19} />
          <select aria-label="Месяц обхода" value={period} onChange={e => selectMonth(e.target.value)}>
            {options.map(key => (
              <option key={key} value={key}>
                {labelMonth(key)} {key.slice(0, 4)}{key === today && ' · текущий'}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="turn-month">
        <button aria-label="Предыдущий месяц" disabled={period === '1000-01'} onClick={() => shift(-1)}><ChevronLeft size={21} /></button>
        <button aria-label="Следующий месяц" disabled={period === today} onClick={() => shift(1)}><ChevronRight size={21} /></button>
      </div>
      <div className="month-summary">
        <p aria-live="polite">Снято <strong>{done} из {total}</strong>{complete && ' · Обход завершён'}</p>
        {reviewLink && (
          <Link to={'/?month=' + previousMonth + '&status=check'}>
            <TriangleAlert size={15} />{labelMonth(previousMonth)} · {previousAlerts} {word}<ChevronRight size={15} />
          </Link>
        )}
        {period !== today && (
          <Link to="/">К {monthsDative[Number(today.slice(5)) - 1]} {today.slice(0, 4)}<ChevronRight size={15} /></Link>
        )}
      </div>
    </div>
  );
}

function Amounts({ reading, unit, decimals, before }) {
  const corrected = reading.is_manual_override && reading.recognized_value != null
    && reading.recognized_value !== reading.final_value;
  const format = value => formatRuNumber(value, decimals);
  return (
    <div className="entry-amounts">
      <div className="entry-value">
        <span className="amount-label">Показание </span>
        <strong>{format(reading.final_value)} <span>{unit}</span></strong>
        {corrected && (
          <small>Распознано <b><ComparedNumber value={reading.recognized_value}
            reference={reading.final_value} decimals={decimals} /> <span>{unit}</span></b></small>
        )}
      </div>
      {reading.consumption_delta != null && (
        <div className="entry-delta">
          <span className="amount-label">Расход </span>
          <strong>{format(reading.consumption_delta)} <span>{unit}</span></strong>
          {before != null && <small>Прошлый расход <b>{format(before)} <span>{unit}</span></b></small>}
        </div>
      )}
    </div>
  );
}

function MeterRow({ meter, reading, previous, status, admin, pending }) {
  const unit = unitForType(meter.meter_type);
  const scan = '/scan?meterId=' + meter.id;
  const action = pending ? 'К черновику' : 'Снять показания';
  const review = status === 'check';
  const before = reading?.anomalies?.find(a => a.anomaly_type === 'consumption_spike')?.details?.previous_delta;
  const Resource = meter.meter_type === 'water' ? Droplet : Zap;
  return (
    <li className="reading-entry" data-long={needsWideReading(reading, meter.decimal_digits)
      || needsWideReading({ final_value: reading?.recognized_value, consumption_delta: before }, meter.decimal_digits) || undefined}>
      <Link className="meter-row" state={!reading && !pending ? { manualEntry: true } : null} to={reading
        ? `/history?meterId=${meter.id}&readingId=${reading.id}` : scan}>
        <div className="entry-meter">
          <b className="place">{formatAddress(meter.location)}</b>
          <small id={'meter-info-' + meter.id}>
            <span className="entry-kind"><Resource size={15} />{typeLabel(meter.meter_type)}</span>
            <span>№ {meter.serial_number}</span>
            {reading && (
              <span className="entry-stamp">
                <time dateTime={readingDay(reading.reading_date)}>{formatRuDate(reading.reading_date)}</time>
                {reading.is_manual_override && <PencilLine size={14} aria-label="Ручная правка" />}
              </span>
            )}
            {admin && meter.owner_name && <span>{meter.owner_name}</span>}
          </small>
          {review && (
            <span className="status check" title={reading.anomalies.map(a => a.message).join('\n')}>
              <TriangleAlert size={16} /><span>{statusText(reading)}</span>
            </span>
          )}
        </div>
        {reading ? (
          <Amounts reading={reading} decimals={meter.decimal_digits} unit={unit} before={before} />
        ) : (
          <div className="entry-previous">
            {previous ? <>
              <span>Было </span><b>{formatRuNumber(previous.final_value, meter.decimal_digits)} {unit}</b>
              <span className="previous-date"><span> · </span>{formatRuDate(previous.reading_date)}</span>
            </> : 'Нет показаний'}
          </div>
        )}
        {review && <span className="row-action">Сверить <ChevronRight size={17} /></span>}
        {!reading && !pending && <span className="row-action"><PencilLine size={17} />Ввести вручную</span>}
        {status === 'normal' && <span className="row-action"><History size={17} />История</span>}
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

function TaskGroup({ status, label, rows, filter, setFilter, admin, draftId, canFilter }) {
  if (!rows.length) return null;
  const selected = filter === status;
  return (
    <section className={'task-group ' + status} aria-labelledby={'group-' + status}>
      <h2 id={'group-' + status}>
        {canFilter ? <button aria-pressed={selected} onClick={() => setFilter(selected ? '' : status)}
          title={selected ? 'Показать все группы' : 'Показать только эту группу'}>
          {label} <span>{rows.length}</span>
          <span className="group-filter">{selected ? <><X size={16} />Все группы</> : <><ListFilter size={16} />Только эти</>}</span>
        </button> : <>{label} <span>{rows.length}</span></>}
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
  const dashboard = useDashboard(meters, readings, user);
  const { filter, setFilter, kind, setKind, query, setQuery, reset, rows, shown, filtered } = dashboard;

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
        <MonthNav calendar={dashboard} done={done} total={rows.length} complete={complete} />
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
            {(filter || kind) && <button className="link" onClick={reset}>Сбросить фильтры</button>}
          </div>
        )}
        {groups.map(([status, label]) => (
          <TaskGroup key={status} status={status} label={label}
            canFilter={Boolean(filter) || shown.some(row => row.status !== status)}
            rows={shown.filter(row => row.status === status)} filter={filter} setFilter={setFilter}
            admin={user?.role === 'admin'} draftId={draftId} />
        ))}
        {!shown.length && <div className="empty" role="status">
          {query.trim() ? 'Ничего не нашли. Проверьте адрес или номер прибора.' : 'Нет приборов с такими фильтрами.'}
        </div>}
      </section>
    </div>
  );
}
