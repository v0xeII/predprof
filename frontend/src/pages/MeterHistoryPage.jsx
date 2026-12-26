import { UnavailableMeter } from '../components/UnavailableMeter';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
} from 'recharts';
import { Camera, Download } from 'lucide-react';
import { toast } from 'sonner';
import { ReadingPhoto, BillingAction } from '../components/ReadingActions';
import { readingsApi } from '../api/client';
import { Button } from '../components/ui/Button';
import { Badge, ResourceIcon } from '../components/ui/Badge';
import { FlapReadout } from '../components/FlapReadout';
import { newestFirst, formatRuDate, formatRuNumber, unitForType, displayModeLabel } from '../lib/utils';

export default function MeterHistoryPage({ archive = [], ...props }) {
  const [params] = useSearchParams();
  const archived = archive.find(m => String(m.id) === params.get('meterId'));
  if (!archived) return <History {...props} />;
  return <ArchivedHistory key={archived.id} meter={archived} settings={props.settings} />;
}

function ArchivedHistory({ meter, settings }) {
  const [readings, setReadings] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    readingsApi.listForMeter(meter.id)
      .then(rows => { if (!cancelled) setReadings(rows); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [meter.id]);
  if (failed) return <UnavailableMeter />;
  if (!readings) return <p role="status">Загружаем историю…</p>;
  return <History meters={[meter]} readings={readings} settings={settings} />;
}

function History({ meters = [], readings = [], settings, onDataChanged }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [exporting, setExporting] = useState(false);
  const target = searchParams.get('meterId');
  const { key: navigation } = useLocation();
  const rowRef = useRef(null);
  const meter = target === null ? meters[0] : meters.find(m => String(m.id) === target);

  const meterReadings = useMemo(() => {
    if (!meter) return [];
    return readings
      .filter((r) => r.meter_id === meter.id)
      .sort(newestFirst);
  }, [readings, meter]);

  const selected = target && meterReadings.find(r => String(r.id) === searchParams.get('readingId'))?.id;
  useEffect(() => {
    if (!selected || !rowRef.current) return;
    // Шапка возвращает страницу наверх при смене раздела. Переходим к строке после этого.
    const frame = requestAnimationFrame(() => {
      rowRef.current?.focus({ preventScroll: true });
      rowRef.current?.scrollIntoView?.({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [selected, navigation]);

  const chartData = useMemo(() => {
    const asc = [...meterReadings].reverse();
    return asc
      .slice(1)
      .map((r) => {
        const isSpike = r.anomalies?.some((a) => a.anomaly_type === 'consumption_spike');
        const isPeriod = r.anomalies?.some(
          (a) => a.anomaly_type === 'period_too_short' || a.anomaly_type === 'period_too_long',
        );
        return {
          date: formatRuDate(r.reading_date).slice(0, 5),
          fullDate: formatRuDate(r.reading_date),
          delta: r.consumption_delta,
          isSpike,
          isPeriod,
        };
      });
  }, [meterReadings]);

  const thresholdValue = useMemo(() => {
    if (chartData.length < 2 || chartData.at(-1).delta == null) return null;
    const prev = chartData[chartData.length - 2].delta;
    if (prev <= 0) return null;
    return prev * (1 + (settings?.max_growth_percent ?? 50) / 100);
  }, [chartData, settings]);

  async function handleExport(format) {
    if (!meter) return;
    setExporting(true);
    try {
      await readingsApi.exportMeter(meter.id, format);
      toast.success('Файл подготовлен');
    } catch (error) {
      toast.error(error.message || 'Не удалось скачать историю');
    } finally {
      setExporting(false);
    }
  }

  if (!meter && target !== null) return <UnavailableMeter />;
  if (!meter) {
    return (
      <div className="paper py-12 text-center text-[14px] text-muted">
        <h1 className="text-ink mb-2">История</h1>
        <p className="mb-4">Добавьте прибор, чтобы вести историю показаний.</p>
        <Link className="btn primary" to="/meters?add=1">
          Добавить прибор
        </Link>
      </div>
    );
  }

  const dec = meter.decimal_digits ?? (meter.meter_type === 'electricity' ? 1 : 3);
  const unit = unitForType(meter.meter_type);

  return (
    <div className="history-page">
      <div className="page-title">
        <h1>История</h1>
        {meter.archived_at ? <Link className="link" to="/meters?archive=1">К архиву</Link> : <Link className="btn primary" to={'/scan?meterId=' + meter.id + '&camera=1'}>
          <Camera size={18} />
          Снять<span className="hidden sm:inline">показания</span>
        </Link>}
      </div>
      <div className="history-filter">
        <div className="flex-1 min-w-0 max-w-xl">
          <label htmlFor="history-meter-select" className="sr-only">
            Прибор учёта
          </label>
          <div className="meter-choice">
            <select
              id="history-meter-select"
              value={meter.id}
              onChange={(e) => setSearchParams({ meterId: e.target.value })}
              className="ui-input"
            >
              {meters.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.archived_at ? 'Архив · ' : ''}№ {m.serial_number} · {m.location}
                </option>
              ))}
            </select>
            <div className="chosen-meter">
              {meter.location} · № {meter.serial_number}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="secondary" disabled={exporting} onClick={() => handleExport('csv')}>
            <Download className="h-4 w-4" strokeWidth={1.75} />
            CSV
          </Button>
          <Button variant="secondary" disabled={exporting} onClick={() => handleExport('xlsx')}>
            <Download className="h-4 w-4" strokeWidth={1.75} />
            Excel
          </Button>
        </div>
      </div>

      <section className="paper meter-plot">
        <div className="plot-heading">
          <div className="plot-resource">
            <ResourceIcon type={meter.meter_type} />
            <div>
              <h2>Расход, {unit}</h2>
              <small>№ {meter.serial_number} · {displayModeLabel(meter.display_mode)} · {meter.scale_digits}+{dec}</small>
            </div>
          </div>
          {meterReadings[0] && (
            <div className="latest-digits" aria-label="Последнее показание">
            <small>На {formatRuDate(meterReadings[0].reading_date)}</small>
            <FlapReadout
              value={meterReadings[0].final_value}
              meterType={meter.meter_type}
              scaleDigits={meter.scale_digits}
              decimalDigits={dec}
              size="sm"
            />
            </div>
          )}
        </div>

        {!chartData.some(row => row.delta != null) ? (
          <div className="py-10 text-center text-[14px] text-muted">
            {meterReadings.length < 2 ? 'Для графика расхода нужно минимум два показания.' : 'После сброса расход появится со следующим замером.'}
          </div>
        ) : (
          <div className="consumption-chart" aria-label="Динамика потребления" role="img">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 20, right: 12, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" vertical={false} />
                <XAxis
                  dataKey="date"
                  tick={{ fill: 'var(--color-muted)', fontSize: 12 }}
                  axisLine={{ stroke: 'var(--color-border)' }}
                  tickLine={false}
                />
                <YAxis
                  width={72}
                  tickFormatter={value => value.toLocaleString('ru-RU', { maximumFractionDigits: 6, notation: Math.abs(value) > 99999 ? 'compact' : 'standard' })}
                  tick={{ fill: 'var(--color-muted)', fontSize: 12 }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  itemStyle={{ color: 'var(--color-ink)' }}
                  cursor={{ fill: 'var(--color-subtle)' }}
                  formatter={(value) => [`${formatRuNumber(value, dec)} ${unit}`, 'Расход']}
                  labelFormatter={(_, payload) => payload?.[0]?.payload?.fullDate || ''}
                  contentStyle={{
                    backgroundColor: 'var(--color-surface)',
                    border: '1px solid var(--color-border)',
                    borderRadius: '8px',
                    boxShadow: '0 8px 24px rgba(0,0,0,0.08)',
                    fontSize: '13px',
                  }}
                />
                {thresholdValue != null && (
                  <ReferenceLine
                    y={thresholdValue}
                    ifOverflow="extendDomain"
                    stroke="var(--color-warn)"
                    strokeDasharray="4 4"
                    strokeWidth={1.25}
                  />
                )}
                <Bar dataKey="delta" radius={[7, 7, 0, 0]} maxBarSize={72} isAnimationActive={false}>
                  {chartData.map((entry, index) => (
                    <Cell
                      key={`cell-${index}`}
                      fill={entry.isSpike || entry.isPeriod ? '#db842e' : 'var(--color-chart)'}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
        {chartData.some(row => row.delta != null) && (
          <div className="plot-key">
            <span><i />Расход</span>
            {chartData.some(row => row.isSpike || row.isPeriod) && <span><i className="alert" />Аномалия</span>}
            {thresholdValue != null && <span><i className="limit" />Порог для последнего замера
              {' '}{thresholdValue.toLocaleString('ru-RU', { maximumFractionDigits: Math.min(dec + 4, 8) })} {unit}
              {' '}(+{String(settings?.max_growth_percent ?? 50).replace('.', ',')}%)</span>}
          </div>
        )}
      </section>

      <section className="records paper">
        <h2 className="section-title">История показаний <span>{meterReadings.length}</span></h2>

        <div className="data-wrap">
          <table className="data history-data">
            <thead>
              <tr className="border-b border-border text-left text-[12px] font-medium text-muted">
                <th className="py-2.5 pr-4 font-medium">Дата</th>
                <th className="px-4 py-2.5 text-right font-medium">Распознано</th>
                <th className="px-4 py-2.5 text-right font-medium">Сохранено</th>
                <th className="px-4 py-2.5 text-right font-medium">Расход</th>
                <th className="px-4 py-2.5 font-medium">Статус</th>
                <th className="py-2.5 pl-4 text-right font-medium">Биллинг</th>
              </tr>
            </thead>
            <tbody>
              {meterReadings.map((r) => (
                <tr key={r.id} className="hover:bg-subtle/70"
                  aria-current={r.id === selected ? 'true' : undefined}
                  ref={r.id === selected ? rowRef : null}
                  tabIndex={r.id === selected ? -1 : undefined}>
                  <td data-label="Дата" className="py-3 pr-4 tabular-nums text-[13px] whitespace-nowrap">
                    <div className="date-with-photo">
                      {formatRuDate(r.reading_date)}
                      <ReadingPhoto reading={r} meter={meter} />
                    </div>
                  </td>
                  <td
                    data-label="Распознано"
                    className="px-4 py-3 text-right tabular-nums text-[13px] text-muted whitespace-nowrap"
                  >
                    {r.recognized_value != null ? formatRuNumber(r.recognized_value, dec) : '—'}
                  </td>
                  <td
                    data-label="Сохранено"
                    className="px-4 py-3 text-right tabular-nums font-medium whitespace-nowrap"
                  >
                    {formatRuNumber(r.final_value, dec)}{' '}
                    <span className="text-[12px] font-normal text-muted">{unit}</span>
                  </td>
                  <td
                    data-label="Расход"
                    className="px-4 py-3 text-right tabular-nums text-soft whitespace-nowrap"
                  >
                    {r.consumption_delta == null ? '—' : formatRuNumber(r.consumption_delta, dec)}
                  </td>
                  <td data-label="Статус" className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      {r.is_manual_override && <Badge tone="ultra">
                        {r.recognized_value == null ? 'Ручной ввод' : 'Ручная правка'}
                      </Badge>}
                      {r.anomalies?.map((a, idx) => (
                        <Badge key={idx} tone={a.severity === 'critical' ? 'danger' : 'warning'}>
                          {a.message}
                        </Badge>
                      ))}
                      {!r.is_manual_override && (!r.anomalies || r.anomalies.length === 0) && (
                        <Badge tone="ok">Норма</Badge>
                      )}
                    </div>
                    {r.manual_comment && (
                      <div className="mt-1 text-[12px] text-muted">{r.manual_comment}</div>
                    )}
                  </td>
                  <td data-label="Биллинг" className="py-3 pl-4 text-right whitespace-nowrap">
                    <BillingAction reading={r} meter={meter} onDataChanged={onDataChanged} />
                  </td>
                </tr>
              ))}
              {!meterReadings.length && (
                <tr>
                  <td className="empty" colSpan={6}>
                    Вы ещё не снимали показания
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
