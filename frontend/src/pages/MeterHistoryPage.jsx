import { UnavailableMeter } from '../components/UnavailableMeter';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ConsumptionChart } from '../components/ConsumptionChart';
import { Camera, ChevronDown, Clock3, Download, RotateCcw, TrendingUp } from 'lucide-react';
import { toast } from 'sonner';
import { ReadingPhoto, BillingAction } from '../components/ReadingActions';
import { readingsApi } from '../api/client';
import { Button } from '../components/ui/Button';
import { ComparedNumber } from '../components/ComparedNumber';
import { newestFirst, formatAddress, formatRuDate, needsWideReading, unitForType, typeLabel, displayModeLabel, readingDay } from '../lib/utils';

const periodNames = {
  period_too_short: 'короткий интервал',
  period_too_long: 'долгий интервал',
};

function ReadingNotes({ reading }) {
  return (
    <div className="record-labels">
      {reading.is_manual_override && (
        <span>{reading.recognized_value == null ? 'Ручной ввод' : 'Ручная правка'}</span>
      )}
      {reading.anomalies?.map((issue) => {
        const Icon = issue.anomaly_type === 'consumption_spike' ? TrendingUp
          : issue.anomaly_type === 'decreasing_value' ? RotateCcw : Clock3;
        return (
          <span key={issue.anomaly_type} className="record-warning">
            <Icon size={16} aria-hidden="true" />{issue.message}
          </span>
        );
      })}
      {reading.manual_comment && <span className="record-note">{reading.manual_comment}</span>}
    </div>
  );
}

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

// Оставляем рядом с замером целый график или хотя бы заголовок таблицы.
function focusReading(row) {
  if (!row) return;
  row.focus({ preventScroll: true });
  const padding = getComputedStyle(document.documentElement);
  const available = window.innerHeight - parseFloat(padding.scrollPaddingTop) - parseFloat(padding.scrollPaddingBottom);
  const bottom = row.getBoundingClientRect().bottom;
  const sections = row.closest('.history-page').querySelectorAll('.meter-plot, .records');
  const context = [...sections].find(section => bottom - section.getBoundingClientRect().top <= available);
  if (context) context.scrollIntoView?.({ block: 'start' });
  else row.scrollIntoView?.({ block: 'center' });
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
    const frame = requestAnimationFrame(() => focusReading(rowRef.current));
    return () => cancelAnimationFrame(frame);
  }, [selected, navigation]);

  const chartData = useMemo(() => {
    const asc = [...meterReadings].reverse();
    return asc
      .slice(1)
      .map((r) => {
        const fullDate = formatRuDate(r.reading_date);
        const isSpike = r.anomalies?.some((a) => a.anomaly_type === 'consumption_spike');
        const period = r.anomalies?.find(a => periodNames[a.anomaly_type]);
        return {
          id: r.id,
          fullDate,
          delta: r.consumption_delta,
          isSpike,
          period: period && periodNames[period.anomaly_type],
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
  const latest = meterReadings[0];
  const hasPeriods = chartData.some(row => row.delta != null);
  const measurement = (value, reference) => value == null ? '—' : (
    <><ComparedNumber value={value} reference={reference} decimals={dec} />{' '}<span className="measurement-unit">{unit}</span></>
  );

  return (
    <div className="history-page">
      <div className="history-heading">
        <h1 className="sr-only">История</h1>
        <div className="history-meter">
          <label htmlFor="history-meter-select" className="sr-only">Прибор учёта</label>
          <select
            id="history-meter-select"
            value={meter.id}
            onChange={(e) => setSearchParams({ meterId: e.target.value })}
            className="ui-input"
          >
            {meters.map((m) => (
              <option key={m.id} value={m.id}>
                {m.archived_at ? 'В архиве ' : ''}№ {m.serial_number} {m.location}
              </option>
            ))}
          </select>
          <div className="history-address" aria-hidden="true">
            {formatAddress(meter.location)}
            <ChevronDown size={22} />
          </div>
          <small>
            <span>{typeLabel(meter.meter_type)} № {meter.serial_number}</span>
            <span>{displayModeLabel(meter.display_mode)} {meter.scale_digits}+{dec}</span>
          </small>
        </div>
        {meter.archived_at ? <Link className="link" to="/meters?archive=1">К архиву</Link> : (
          <Link className="history-camera" to={'/scan?meterId=' + meter.id + '&camera=1'}
            aria-label="Снять показания" title="Снять показания">
            <Camera size={21} /><span>Снять показания</span>
          </Link>
        )}
      </div>

      <section className="meter-plot">
        <div className="plot-heading">
          <h2>Расход, {unit}</h2>
          {latest && (
            <div className="latest-digits">
              <small>Последнее показание <b>{formatRuDate(latest.reading_date)}</b></small>
              <strong>{measurement(latest.final_value)}</strong>
            </div>
          )}
        </div>

        {!hasPeriods ? (
          <div className="py-10 text-center text-[14px] text-muted">
            {meterReadings.length < 2 ? 'Для графика расхода нужно минимум два показания.' : 'После сброса расход появится со следующим замером.'}
          </div>
        ) : (
          <ConsumptionChart
            key={meter.id} data={chartData} threshold={thresholdValue} decimals={dec} unit={unit}
            selected={selected} onSelect={id => setSearchParams({ meterId: meter.id, readingId: id })}
          />
        )}
        {hasPeriods && (
          <div className="plot-key">
            {chartData.some(row => row.isSpike) && <span><TrendingUp size={16} />Рост выше порога</span>}
            {chartData.some(row => row.period) && <span><Clock3 size={15} />Интервал вне нормы</span>}
            {thresholdValue != null && <span><i className="limit" />Порог на {formatRuDate(latest.reading_date)}
              {' · '}{thresholdValue.toLocaleString('ru-RU', { maximumFractionDigits: Math.min(dec + 4, 8) })} {unit}
              {' '}(+{(settings?.max_growth_percent ?? 50).toLocaleString('ru-RU', {maximumFractionDigits: 8})}%)</span>}
          </div>
        )}
      </section>

      <section className="records">
        <div className="records-heading">
          <h2 id="history-caption">Замеры <span>{meterReadings.length}</span></h2>
          <div className="history-export" role="group" aria-label="Скачать историю">
            <Download size={16} aria-hidden="true" />
            <Button variant="ghost" disabled={exporting} onClick={() => handleExport('csv')}>CSV</Button>
            <Button variant="ghost" disabled={exporting} onClick={() => handleExport('xlsx')}>Excel</Button>
          </div>
        </div>

        <table className="history-data" aria-labelledby="history-caption">
          <thead>
            <tr>
              <th scope="col">Дата</th>
              <th scope="col" className="number-heading">Показание<small aria-hidden="true"> {unit}</small></th>
              <th scope="col" className="number-heading">Расход<small aria-hidden="true"> {unit}</small></th>
              <th scope="col" className="sr-only">Распознано</th>
              <th scope="col" className="sr-only">Статус</th>
              <th scope="col" className="billing-heading">Действия</th>
            </tr>
          </thead>
          <tbody>
            {meterReadings.map((r) => (
              <tr key={r.id}
                data-long={needsWideReading(r, dec) || needsWideReading({final_value: r.recognized_value}, dec) || undefined}
                aria-current={r.id === selected ? 'true' : undefined}
                ref={r.id === selected ? rowRef : null}
                tabIndex={r.id === selected ? -1 : undefined}>
                <td data-label="Дата" className="record-date">
                  {r.id === selected && (
                    <div className="record-meter">
                      <strong>{formatAddress(meter.location)}</strong>
                      <span>{typeLabel(meter.meter_type)} № {meter.serial_number}</span>
                    </div>
                  )}
                  <time dateTime={readingDay(r.reading_date)}>{formatRuDate(r.reading_date)}</time>
                </td>
                <td data-label="Показание" className="record-value">{measurement(r.final_value)}</td>
                <td data-label="Расход" className="record-delta">{measurement(r.consumption_delta)}</td>
                <td className={r.recognized_value != null && r.recognized_value !== r.final_value ? 'record-source' : 'sr-only'}>
                  <span aria-hidden="true">Распознано</span>
                  <span>{measurement(r.recognized_value, r.final_value)}</span>
                </td>
                <td className="record-status"><ReadingNotes reading={r} /></td>
                <td className="record-actions">
                  <ReadingPhoto reading={r} meter={meter} />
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
      </section>
    </div>
  );
}
