import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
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
import { readingsApi } from '../api/client';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { FlapReadout } from '../components/FlapReadout';
import { formatRuDate, formatRuNumber, unitForType, displayModeLabel } from '../lib/utils';

export default function MeterHistoryPage({ meters = [], readings = [], settings, onDataChanged }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeMeterId = Number(searchParams.get('meterId')) || meters[0]?.id;
  const meter = meters.find((m) => m.id === activeMeterId) || meters[0];

  const meterReadings = useMemo(() => {
    if (!meter) return [];
    return readings
      .filter((r) => r.meter_id === meter.id)
      .sort((a, b) => new Date(b.reading_date) - new Date(a.reading_date));
  }, [readings, meter]);

  const chartData = useMemo(() => {
    const asc = [...meterReadings].reverse();
    return asc
      .filter((r) => r.consumption_delta != null)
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
    if (chartData.length < 2) return null;
    const prev = chartData[chartData.length - 2].delta;
    if (prev <= 0) return null;
    return Number((prev * (1 + (settings?.max_growth_percent ?? 50) / 100)).toFixed(2));
  }, [chartData, settings]);

  async function handleExport(format) {
    if (!meter) return;
    await readingsApi.exportMeter(meter.id, format);
    toast.success(`Файл ${format === 'xlsx' ? 'Excel' : 'CSV'} сохранён`);
  }

  async function handleSendBilling(readingId) {
    try {
      await readingsApi.sendToBilling(readingId);
      await onDataChanged?.();
      toast.success('Показание передано в биллинг');
    } catch (err) {
      toast.error(err.message || 'Ошибка отправки');
    }
  }

  if (!meter) {
    return (
      <div className="py-12 text-center text-[14px] text-muted">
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
        <Link className="btn primary" to={'/scan?meterId=' + meter.id + '&camera=1'}>
          <Camera size={18} />
          Снять<span className="hidden sm:inline">показания</span>
        </Link>
      </div>
      {/* Control bar */}
      <div className="history-filter">
        <div className="space-y-1.5 flex-1 min-w-0 max-w-xl">
          <label htmlFor="history-meter-select" className="block text-[13px] font-medium text-soft">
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
                  № {m.serial_number} · {m.location}
                </option>
              ))}
            </select>
            <div className="chosen-meter">
              {meter.location} · № {meter.serial_number}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={() => handleExport('csv')}>
            <Download className="h-4 w-4" strokeWidth={1.75} />
            CSV
          </Button>
          <Button variant="secondary" onClick={() => handleExport('xlsx')}>
            <Download className="h-4 w-4" strokeWidth={1.75} />
            Excel
          </Button>
        </div>
      </div>

      {/* Active readout & consumption chart */}
      <section className="panel sheet mb-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
          <div>
            <h2>Расход, {unit}</h2>
            <p className="mt-0.5 text-[13px] text-muted">
              <span className="font-mono-num">№ {meter.serial_number}</span> · шкала {meter.scale_digits}+
              {dec} · {displayModeLabel(meter.display_mode)}
            </p>
          </div>
          {meterReadings[0] && (
            <FlapReadout
              value={meterReadings[0].final_value}
              meterType={meter.meter_type}
              scaleDigits={meter.scale_digits}
              decimalDigits={dec}
              size="sm"
            />
          )}
        </div>

        {chartData.length === 0 ? (
          <div className="py-10 text-center text-[14px] text-muted">
            Для графика расхода нужно минимум два показания.
          </div>
        ) : (
          <div className="h-[210px] w-full">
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
                    stroke="#ef7840"
                    strokeDasharray="4 4"
                    strokeWidth={1.25}
                    label={{
                      value: `Порог +${settings?.max_growth_percent ?? 50}%`,
                      position: 'insideBottomLeft',
                      dy: -6,
                      fill: 'var(--color-negative)',
                      fontSize: 11,
                      fontWeight: 500,
                    }}
                  />
                )}
                <Bar dataKey="delta" radius={[8, 8, 0, 0]} maxBarSize={64} isAnimationActive={false}>
                  {chartData.map((entry, index) => (
                    <Cell
                      key={`cell-${index}`}
                      fill={entry.isSpike ? '#f07836' : entry.isPeriod ? '#D97706' : 'var(--color-chart)'}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      {/* Readings history ledger */}
      <section className="panel records">
        <h2 className="section-title">История показаний ({meterReadings.length})</h2>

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
            <tbody className="divide-y divide-border border-b border-border">
              {meterReadings.map((r) => (
                <tr key={r.id} className="hover:bg-subtle/70">
                  <td data-label="Дата" className="py-3 pr-4 tabular-nums text-[13px] whitespace-nowrap">
                    {formatRuDate(r.reading_date)}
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
                      {r.is_manual_override && <Badge tone="ultra">Ручная правка</Badge>}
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
                    {r.billing_status === 'sent' ? (
                      <Badge tone="ok">Передано</Badge>
                    ) : (
                      <Button variant="secondary" size="sm" onClick={() => handleSendBilling(r.id)}>
                        Отправить
                      </Button>
                    )}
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
