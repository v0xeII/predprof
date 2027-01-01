import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { newestFirst, readingDay } from './utils';

const statuses = ['check', 'missing', 'normal'];

function moscowMonth() {
  return readingDay().slice(0, 7);
}

function offsetMonth(period, offset) {
  const [year, month] = period.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1 + offset, 1));
  return date.toISOString().slice(0, 7);
}

function monthlyRows(meters, readings, period) {
  const latest = new Map();
  const earlier = new Map();
  const active = new Set(meters.map(meter => meter.id));
  const months = new Set([period]);
  for (const reading of readings) {
    if (!active.has(reading.meter_id)) continue;
    const month = readingDay(reading.reading_date).slice(0, 7);
    months.add(month);
    if (month > period) continue;
    const records = month === period ? latest : earlier;
    const prev = records.get(reading.meter_id);
    if (!prev || newestFirst(reading, prev) < 0) records.set(reading.meter_id, reading);
  }
  const rows = meters.map(meter => {
    const reading = latest.get(meter.id);
    const status = !reading ? 'missing' : reading.anomalies?.length ? 'check' : 'normal';
    return { meter, reading, status, previous: reading ? null : earlier.get(meter.id) };
  }).sort((a, b) => {
    if (a.status !== b.status) return statuses.indexOf(a.status) - statuses.indexOf(b.status);
    return a.reading
      ? newestFirst(a.reading, b.reading)
      : a.meter.location.localeCompare(b.meter.location, 'ru');
  });
  // Сразу после смены месяца оставляем путь к отклонениям прошлого обхода.
  const previousMonth = offsetMonth(period, -1);
  const previousAlerts = latest.size ? 0 : rows.filter(({ previous }) =>
    previous?.anomalies?.length && readingDay(previous.reading_date).startsWith(previousMonth)
  ).length;
  return { rows, months, previousMonth, previousAlerts };
}

export function useDashboard(meters, readings, user) {
  const location = useLocation();
  const navigate = useNavigate();
  // React Router может ещё показывать старый URL, когда после смены месяца
  // уже пришёл ввод. Берём все фильтры из одного и того же состояния.
  const [pending, setPending] = useState(null);
  const current = pending?.key === location.key ? pending : location;
  const params = new URLSearchParams(current.search);
  const requested = params.get('month');
  const [today, setToday] = useState(moscowMonth);
  useEffect(() => {
    function checkMonth() { setToday(moscowMonth()); }
    const timer = window.setInterval(checkMonth, 60_000);
    window.addEventListener('focus', checkMonth);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', checkMonth);
    };
  }, []);
  const period = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(requested) && requested <= today
    ? requested : today;
  const filter = statuses.includes(params.get('status')) ? params.get('status') : '';
  const kind = ['water', 'electricity'].includes(params.get('resource')) ? params.get('resource') : '';

  // В поиске бывают имена и адреса. Оставляем его в состоянии записи истории этого профиля.
  const profile = user?.id + ':' + user?.role;
  const saved = current.state?.dashboard?.profile === profile ? current.state.dashboard : null;
  const query = typeof saved?.query === 'string' ? saved.query : '';

  function update({ monthKey = period, status = filter, resource = kind, text = query }) {
    const next = new URLSearchParams(location.search);
    next.set('month', monthKey);
    if (status) next.set('status', status);
    else next.delete('status');
    if (resource) next.set('resource', resource);
    else next.delete('resource');
    const search = next.toString();
    const state = { ...location.state, dashboard: text ? { profile, query: text } : null };
    setPending({ key: location.key, search, state });
    navigate({ search, hash: location.hash }, { replace: true, state });
  }
  function setQuery(text) {
    update({ text });
  }
  function selectMonth(monthKey) {
    if (monthKey < '1000-01' || monthKey > today) return;
    update({ monthKey, status: '' });
  }

  const { rows, months, previousMonth, previousAlerts } =
    useMemo(() => monthlyRows(meters, readings, period), [meters, readings, period]);
  const options = useMemo(() => {
    const available = new Set(months);
    for (let n = 0; n < 12; n++) available.add(offsetMonth(today, -n));
    return [...available].filter(key => key <= today).sort().reverse();
  }, [months, today]);
  const term = query.trim().toLocaleLowerCase('ru');
  const shown = useMemo(() => rows.filter(({ status, meter }) =>
    (!filter || status === filter) &&
    (!kind || kind === meter.meter_type) &&
    (!term || [meter.location, meter.serial_number, meter.owner_name].some(value =>
      value?.toLocaleLowerCase('ru').includes(term)
    ))
  ), [rows, filter, kind, term]);
  return {
    period, today, options, selectMonth, shift: n => selectMonth(offsetMonth(period, n)),
    query, setQuery, rows, shown, previousMonth, previousAlerts,
    filter, setFilter: status => update({ status }),
    kind, setKind: resource => update({ resource }),
    filtered: Boolean(filter || term || kind),
    reset: () => update({ status: '', resource: '', text: '' }),
  };
}
