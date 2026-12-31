import { useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { newestFirst, readingDay } from './utils';

const statuses = ['check', 'missing', 'normal'];

function latestMonth(meters, readings) {
  const active = new Set(meters.map(meter => meter.id));
  let latest = '';
  for (const reading of readings) {
    if (!active.has(reading.meter_id)) continue;
    const day = readingDay(reading.reading_date);
    if (day > latest) latest = day;
  }
  return (latest || readingDay()).slice(0, 7);
}

function monthlyRows(meters, readings, period) {
  const latest = new Map();
  const earlier = new Map();
  for (const reading of readings) {
    const month = readingDay(reading.reading_date).slice(0, 7);
    if (month > period) continue;
    const records = month === period ? latest : earlier;
    const prev = records.get(reading.meter_id);
    if (!prev || newestFirst(reading, prev) < 0) records.set(reading.meter_id, reading);
  }
  return meters.map(meter => {
    const reading = latest.get(meter.id);
    const status = !reading ? 'missing' : reading.anomalies?.length ? 'check' : 'normal';
    return { meter, reading, status, previous: reading ? null : earlier.get(meter.id) };
  }).sort((a, b) => {
    if (a.status !== b.status) return statuses.indexOf(a.status) - statuses.indexOf(b.status);
    return a.reading
      ? newestFirst(a.reading, b.reading)
      : a.meter.location.localeCompare(b.meter.location, 'ru');
  });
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
  const period = useMemo(() => (
    /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(requested) ? requested : latestMonth(meters, readings)
  ), [requested, meters, readings]);
  const month = new Date(period + '-01T12:00:00');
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
  function shift(n) {
    const date = new Date(month.getFullYear(), month.getMonth() + n, 1);
    if (date.getFullYear() < 1000 || date.getFullYear() > 9999) return;
    const monthKey = date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0');
    update({ monthKey, status: '' });
  }

  const rows = useMemo(() => monthlyRows(meters, readings, period), [meters, readings, period]);
  const term = query.trim().toLocaleLowerCase('ru');
  const shown = useMemo(() => rows.filter(({ status, meter }) =>
    (!filter || status === filter) &&
    (!kind || kind === meter.meter_type) &&
    (!term || [meter.location, meter.serial_number, meter.owner_name].some(value =>
      value?.toLocaleLowerCase('ru').includes(term)
    ))
  ), [rows, filter, kind, term]);
  return {
    month, shift, query, setQuery, rows, shown,
    filter, setFilter: status => update({ status }),
    kind, setKind: resource => update({ resource }),
    filtered: Boolean(filter || term || kind),
    reset: () => update({ status: '', resource: '', text: '' }),
  };
}
