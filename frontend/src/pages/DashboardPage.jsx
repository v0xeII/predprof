import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Search,
  ChevronDown,
  X,
  CheckCircle2,
  Clock3,
  SlidersHorizontal,
  CalendarDays,
  Camera,
  ChevronLeft,
  ChevronRight,
  Upload,
  TriangleAlert,
  Plus,
  PencilLine,
} from 'lucide-react';
import { ResourceIcon } from '../components/ui/Badge';
import { newestFirst, readingDay, hasDraft, formatRuNumber, unitForType } from '../lib/utils';

const states = [
  ['normal', 'В норме'],
  ['check', 'На проверку'],
  ['missing', 'Без показаний'],
];

function Progress({ rows, filter, setFilter }) {
  const total = rows.length;
  const counts = states.map(([key]) => rows.filter((row) => row.status === key).length);
  const done = total - counts[2];
  return (
    <section className="progress-panel" aria-label="Ход обхода">
      <img className="quarter" src="/quarter.svg" alt="" />
      {!total ? (
        <div className="round-start">
          <h2>Первый обход</h2>
          <p>
            Добавьте счётчик воды или электроэнергии. Укажите адрес, заводской номер и число разрядов на
            шкале.
          </p>
          <Link className="btn primary" to="/meters?add=1">
            <Plus size={19} />
            Добавить прибор
          </Link>
        </div>
      ) : (
        <div className="progress-summary">
          <h2>Показания сняты</h2>
          <div className="progress-count">
            <strong>
              {done} из {total}
            </strong>
            <span>{total % 10 === 1 && total % 100 !== 11 ? 'прибора' : 'приборов'}</span>
          </div>
          <div className="progress-track" aria-hidden="true">
            {states.map(
              ([key], i) => counts[i] > 0 && <span className={key} key={key} style={{ flex: counts[i] }} />
            )}
          </div>
          <div className="legend" role="group" aria-label="Фильтр по статусу">
            {states.map(([key, label], i) => (
              <button
                key={key}
                className={key}
                aria-pressed={filter === key}
                disabled={!counts[i]}
                onClick={() => setFilter(key === filter ? '' : key)}
              >
                <i />
                <span>{label}</span>
                <b>{counts[i]}</b>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function statusText(reading) {
  if (!reading) return 'Нет показаний';
  const issues = reading.anomalies || [];
  if (!issues.length) return 'В норме';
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
    labels.push(!labels.length && days != null ? 'Интервал ' + interval : interval);
  }
  return labels.join(' · ') || 'На проверку';
}

function MeterRow({ meter, reading, status, admin }) {
  const unit = unitForType(meter.meter_type);
  const format = (value) => formatRuNumber(value, meter.decimal_digits);
  const delta = reading?.consumption_delta;
  const date =
    reading &&
    new Date(reading.reading_date).toLocaleDateString('ru-RU', {
      day: 'numeric',
      month: 'long',
      timeZone: 'Europe/Moscow',
    });
  return (
    <Link className="meter-row" to={`/${reading ? 'history' : 'scan'}?meterId=${meter.id}`}>
      <ResourceIcon type={meter.meter_type} />
      <div className="place">
        {meter.location}
        <small>
          № {meter.serial_number}
          {admin && meter.owner_name && ' · ' + meter.owner_name}
        </small>
      </div>
      <span className="when">{date || '—'}</span>
      <div className="value">
        {reading ? (
          <>
            {reading.is_manual_override && <PencilLine size={14} aria-label="Ручная правка" />}
            {format(reading.final_value)} <span>{unit}</span>
          </>
        ) : (
          '—'
        )}
      </div>
      <div className="consumption">
        {delta != null ? (
          <>
            {format(delta)} <span>{unit}</span>
          </>
        ) : (
          '—'
        )}
      </div>
      <span className={'status ' + status} title={reading?.anomalies?.map((a) => a.message).join(' · ')}>
        {status === 'check' ? (
          <TriangleAlert size={15} />
        ) : status === 'missing' ? (
          <Clock3 size={15} />
        ) : (
          <CheckCircle2 size={15} />
        )}
        {statusText(reading)}
      </span>
      <ChevronRight className="next" size={18} />
    </Link>
  );
}

export default function DashboardPage({ meters, readings, draft, user }) {
  const navigate = useNavigate();
  const [month, setMonth] = useState(() => {
    const latest = readings.filter((r) => meters.some((m) => m.id === r.meter_id)).sort(newestFirst)[0];
    return new Date(readingDay(latest?.reading_date).slice(0, 7) + '-01T12:00:00');
  });
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  function reset() {
    setFilter('');
    setQuery('');
    setKind('');
  }
  function shift(n) {
    setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
    setFilter('');
  }
  const latest = new Map();
  for (const r of readings) {
    const date = new Date(readingDay(r.reading_date) + 'T12:00:00');
    if (date.getMonth() !== month.getMonth() || date.getFullYear() !== month.getFullYear()) continue;
    const prev = latest.get(r.meter_id);
    if (!prev || newestFirst(r, prev) < 0) latest.set(r.meter_id, r);
  }
  const rows = meters
    .map((meter) => {
      const reading = latest.get(meter.id);
      return {
        meter,
        reading,
        status: !reading ? 'missing' : reading.anomalies?.length ? 'check' : 'normal',
      };
    })
    .sort((a, b) => {
      if (a.status !== b.status)
        return (
          ['check', 'missing', 'normal'].indexOf(a.status) - ['check', 'missing', 'normal'].indexOf(b.status)
        );
      return a.reading
        ? newestFirst(a.reading, b.reading)
        : a.meter.location.localeCompare(b.meter.location, 'ru');
    });
  const term = query.trim().toLocaleLowerCase('ru');
  const shown = rows.filter(
    ({ status, meter }) =>
      (!filter || status === filter) &&
      (!kind || kind === meter.meter_type) &&
      [meter.location, meter.serial_number, meter.owner_name].some((value) =>
        value?.toLocaleLowerCase('ru').includes(term)
      )
  );
  const filtered = Boolean(filter || term || kind);

  return (
    <>
      <div className="page-title round-toolbar">
        <h1>
          Обход<span> приборов</span>
        </h1>
        {meters.length > 0 && (
          <>
            <div className="period">
              <button aria-label="Предыдущий месяц" onClick={() => shift(-1)}>
                <ChevronLeft size={17} />
              </button>
              <span aria-live="polite">
                <CalendarDays size={17} />
                {month.toLocaleDateString('ru-RU', { month: 'long' })} {month.getFullYear()}
              </span>
              <button aria-label="Следующий месяц" onClick={() => shift(1)}>
                <ChevronRight size={17} />
              </button>
            </div>
            <div className="capture-actions">
              <label className="btn secondary">
                <Upload size={18} />
                Загрузить фото
                <input
                  className="sr-only"
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={(e) => {
                    const files = Array.from(e.target.files);
                    if (files.length) {
                      e.target.value = '';
                      if (
                        hasDraft(draft.current) &&
                        !window.confirm('Заменить несохранённые снимки и правки?')
                      )
                        return;
                      draft.current = { files };
                      navigate('/scan');
                    }
                  }}
                />
              </label>
              <Link className="btn primary" to="/scan?camera=1">
                <Camera size={19} />
                <span className="camera-wide">Снять показания</span>
                <span className="camera-short">Камера</span>
              </Link>
            </div>
          </>
        )}
      </div>
      <Progress rows={rows} filter={filter} setFilter={setFilter} />
      {meters.length > 0 && (
        <section className="paper ledger">
          <div className="journal-head">
            <h2>Журнал показаний</h2>
            {filtered && (
              <button className="link" onClick={reset}>
                Сбросить
              </button>
            )}
            <div className="journal-tools">
              <div className="search-field">
                <Search size={18} />
                <input
                  className="ui-input"
                  value={query}
                  placeholder="Адрес или номер"
                  aria-label="Поиск по адресу, номеру или владельцу"
                  onChange={(e) => setQuery(e.target.value)}
                />
                {query && (
                  <button aria-label="Очистить поиск" onClick={() => setQuery('')}>
                    <X size={16} />
                  </button>
                )}
              </div>
              <label className="kind-filter">
                <SlidersHorizontal size={17} />
                <span>{kind === 'water' ? 'Вода' : kind ? 'Электроэнергия' : 'Все ресурсы'}</span>
                <ChevronDown size={16} />
                <select aria-label="Ресурс" value={kind} onChange={(e) => setKind(e.target.value)}>
                  <option value="">Все ресурсы</option>
                  <option value="water">Вода</option>
                  <option value="electricity">Электроэнергия</option>
                </select>
              </label>
            </div>
          </div>
          <div className="meter-row column-head" aria-hidden="true">
            <span className="place">Место установки</span>
            <span>Дата</span>
            <span>Показание</span>
            <span>Расход</span>
            <span>Статус</span>
          </div>
          {shown.map((row) => (
            <MeterRow key={row.meter.id} {...row} admin={user?.role === 'admin'} />
          ))}
          {!shown.length && (
            <div className="empty" role="status">
              Приборов с такими параметрами нет.
            </div>
          )}
        </section>
      )}
    </>
  );
}
