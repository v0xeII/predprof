import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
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
  ['normal', 'В норме', 'var(--color-chart)'],
  ['check', 'На проверку', '#ff9249'],
  ['missing', 'Без показаний', 'var(--color-track)'],
];

function Progress({ rows, filter, setFilter }) {
  const total = rows.length;
  const counts = states.map(([key]) => rows.filter((row) => row.status === key).length);
  const done = total - counts[2];
  const gap = counts.filter(Boolean).length > 1 ? 1.2 : 0;
  let offset = 0;
  return (
    <header className="progress-panel">
      <div className="progress-body">
        <div className="donut">
          <svg viewBox="0 0 120 120" aria-hidden="true">
            {!total && <circle cx="60" cy="60" r="52" stroke="var(--color-track)" />}
            {counts.map((count, i) => {
              if (!count) return null;
              const size = (count / total) * 100;
              const start = offset;
              offset += size;
              return (
                <circle
                  key={i}
                  cx="60"
                  cy="60"
                  r="52"
                  stroke={states[i][2]}
                  pathLength="100"
                  strokeDasharray={`${Math.max(0.15, size - gap)} 100`}
                  strokeDashoffset={-start - gap / 2}
                />
              );
            })}
          </svg>
        </div>
        <div className="progress-summary">
          <h2>Ход обхода</h2>
          <span>
            Снято{' '}
            <strong>
              {done} из {total}
            </strong>
          </span>
        </div>
      </div>
      <div className="legend" role="group" aria-label="Фильтр по статусу">
        {states.map(([key, label, color], i) => (
          <button
            key={key}
            aria-pressed={filter === key}
            disabled={!counts[i]}
            onClick={() => setFilter(key === filter ? '' : key)}
          >
            <i style={{ background: color }} />
            <span>{label}</span>
            <b>{counts[i]}</b>
          </button>
        ))}
      </div>
      {filter ? (
        <button className="link" onClick={() => setFilter('')}>
          Показать все
        </button>
      ) : (
        <Link className="link" to="/meters">
          Все приборы <ArrowRight size={16} />
        </Link>
      )}
    </header>
  );
}

function statusText(reading) {
  const issue = reading?.anomalies?.find(a => a.severity === 'critical') || reading?.anomalies?.[0];
  if (!reading) return 'Нет показаний';
  if (!issue) return 'В норме';
  if (issue.anomaly_type === 'consumption_spike')
    return 'Рост ' + (issue.message.match(/\+[\d.,]+%/)?.[0] || 'расхода');
  return issue.anomaly_type === 'decreasing_value' ? 'Снижение' : 'Интервал';
}

function MeterRow({ meter, reading, status }) {
  const unit = unitForType(meter.meter_type);
  const format = (value) => formatRuNumber(value, meter.decimal_digits);
  const delta = reading?.consumption_delta;
  const date =
    reading &&
    new Date(reading.reading_date).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'Europe/Moscow' });
  return (
    <Link className="meter-row" to={`/${reading ? 'history' : 'scan'}?meterId=${meter.id}`}>
      <ResourceIcon type={meter.meter_type} />
      <div className="place">
        {meter.location}
        <small>№ {meter.serial_number}</small>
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
        {status === 'check' ? <TriangleAlert size={15} /> : <i />}
        {statusText(reading)}
        {reading?.anomalies?.length > 1 && ' +' + (reading.anomalies.length - 1)}
      </span>
      <ChevronRight className="next" size={18} />
    </Link>
  );
}

export default function DashboardPage({ meters, readings, draft }) {
  const navigate = useNavigate();
  const [month, setMonth] = useState(() => {
    const latest = readings.filter(r => meters.some(m => m.id === r.meter_id)).sort(newestFirst)[0];
    return new Date(readingDay(latest?.reading_date).slice(0, 7) + '-01T12:00:00');
  });
  const [filter, setFilter] = useState('');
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
    .sort(
      (a, b) => (Date.parse(b.reading?.reading_date) || 0) - (Date.parse(a.reading?.reading_date) || 0),
    );
  const shown = rows.filter((r) => !filter || r.status === filter);

  return (
    <>
      <div className="page-title round-toolbar">
        <h1>Обзор</h1>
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
          {meters.length ? (
            <>
              <Link className="btn primary" to="/scan?camera=1">
                <Camera size={19} />
                Камера
              </Link>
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
                      if (hasDraft(draft.current) && !window.confirm('Заменить несохранённые снимки и правки?')) return;
                      draft.current = { files };
                      navigate('/scan');
                    }
                  }}
                />
              </label>
            </>
          ) : (
            <Link className="btn primary" to="/meters?add=1">
              <Plus size={18} />
              Добавить прибор
            </Link>
          )}
        </div>
      </div>
      <section className="panel ledger">
        <Progress rows={rows} filter={filter} setFilter={setFilter} />
        <div className="meter-row column-head" aria-hidden="true">
          <span className="place">Место установки</span>
          <span>Дата</span>
          <span>Показание</span>
          <span>Расход</span>
          <span>Статус</span>
        </div>
        {shown.map((row) => (
          <MeterRow key={row.meter.id} {...row} />
        ))}
        {!shown.length && <div className="empty">{meters.length ? 'По этому фильтру нет приборов.' : 'Добавьте первый прибор, чтобы начать обход.'}</div>}
      </section>
    </>
  );
}
