import { useState, useEffect } from 'react';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { adminApi } from '../api/client';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { formatRuDate } from '../lib/utils';

export default function AdminPage({ user, setUser, onDataChanged }) {
  const [users, setUsers] = useState([]);
  const [settings, setSettings] = useState({
    max_growth_percent: 50,
    min_interval_days: 20,
    max_interval_days: 35,
  });
  const [report, setReport] = useState(null);
  const [billingLogs, setBillingLogs] = useState([]);
  const [savingSettings, setSavingSettings] = useState(false);

  const [loadError, setLoadError] = useState('');
  const [changing, setChanging] = useState(false);

  async function loadAll() {
    const results = await Promise.allSettled([
      adminApi.listUsers(), adminApi.getSettings(), adminApi.getSummaryReport(), adminApi.getBillingLogs(),
    ]);
    const setters = [setUsers, setSettings, setReport, setBillingLogs];
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') setters[index](result.value);
    });
    setLoadError(results.slice(0, 3).some(r => r.status === 'rejected') ? 'Не все данные загрузились.' : '');
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleSaveSettings(e) {
    e.preventDefault();
    if (settings.max_growth_percent <= 0 || settings.min_interval_days >= settings.max_interval_days) {
      toast.error('Рост должен быть больше нуля, а минимальный интервал меньше максимального.');
      return;
    }
    setSavingSettings(true);
    try {
      await adminApi.updateSettings(settings);
      await onDataChanged?.();
      await loadAll();
      toast.success('Пороги сохранены');
    } catch (err) {
      toast.error(err.message || 'Ошибка сохранения');
    } finally {
      setSavingSettings(false);
    }
  }

  async function changeUser(u, changes) {
    if (changing) return;
    const action = changes.role ? 'Сменить роль' : changes.is_blocked ? 'Заблокировать' : 'Разблокировать';
    if (!window.confirm(action + ' для пользователя ' + u.full_name + '?')) return;
    setChanging(true);
    try {
      const updated = await adminApi.updateUser(u.id, changes);
      if (user?.id === u.id) setUser(updated.is_blocked ? null : updated);
      await loadAll();
      await onDataChanged?.();
      toast.success('Пользователь обновлён');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setChanging(false);
    }
  }

  async function exportSummary(format) {
    try {
      await adminApi.exportSummary(format);
      toast.success('Отчёт подготовлен');
    } catch (err) {
      toast.error(err.message);
    }
  }

  const lastAdmin = users.filter(u => u.role === 'admin' && !u.is_blocked);
  return (
    <div className="admin">
      {loadError && <p role="alert">{loadError} <button className="link" onClick={loadAll}>Повторить</button></p>}
      <div className="page-title">
        <h1>Управление</h1>
      </div>
      <div className="admin-grid">
        {/* Anomaly threshold settings */}
        <section className="panel sheet space-y-4">
          <div>
            <h2>Пороги аномалий</h2>
            <p className="mt-1 text-[13px] text-muted">
              После сохранения приложение проверит все показания заново.
            </p>
          </div>

          <form onSubmit={handleSaveSettings} className="space-y-4">
            <div className="grid sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="cfg-growth" className="block text-[13px] font-medium">
                  Макс. рост, %
                </label>
                <input
                  id="cfg-growth"
                  type="number"
                  min={0}
                  step="any"
                  max={1000}
                  required
                  value={settings.max_growth_percent}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, max_growth_percent: Number(e.target.value) }))
                  }
                  className="ui-input tabular-nums"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="cfg-min-days" className="block text-[13px] font-medium">
                  Мин. интервал, дн.
                </label>
                <input
                  id="cfg-min-days"
                  required
                  type="number"
                  min={1}
                  max={364}
                  value={settings.min_interval_days}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, min_interval_days: Number(e.target.value) }))
                  }
                  className="ui-input tabular-nums"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="cfg-max-days" className="block text-[13px] font-medium">
                  Макс. интервал, дн.
                </label>
                <input
                  id="cfg-max-days"
                  required
                  type="number"
                  min={2}
                  max={365}
                  value={settings.max_interval_days}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, max_interval_days: Number(e.target.value) }))
                  }
                  className="ui-input tabular-nums"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <Button type="submit" variant="primary" disabled={savingSettings}>
                Сохранить и пересчитать
              </Button>
            </div>
          </form>
        </section>

        {/* Summary report export */}
        <section className="panel sheet summary">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="w-full">
              <h2>Сводный отчёт</h2>
              <dl>
                {[
                  ['Приборы', report?.total_meters],
                  ['Показания', report?.total_readings],
                  ['Аномалии', report?.total_anomalies],
                  ['Ручные правки', report?.manual_overrides],
                  ['Передано в биллинг', report?.billing_sent],
                ].map(([label, count]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{count ?? '…'}</dd>
                  </div>
                ))}
              </dl>
            </div>
            <div className="flex gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => exportSummary('csv')}
              >
                <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                CSV
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => exportSummary('xlsx')}
              >
                <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                Excel
              </Button>
            </div>
          </div>
        </section>
      </div>
      {/* Users table */}
      <section className="records mt-5">
        <h2 className="section-title">Пользователи ({users.length})</h2>
        <div className="data-wrap">
          <table className="data user-data">
            <thead>
              <tr className="border-b border-border text-left text-[12px] font-medium text-muted">
                <th className="py-2.5 pr-4 font-medium">Имя</th>
                <th className="px-4 py-2.5 font-medium">Почта</th>
                <th className="px-4 py-2.5 text-right font-medium">Приборов</th>
                <th className="px-4 py-2.5 font-medium">Роль</th>
                <th className="px-4 py-2.5 font-medium">Статус</th>
                <th className="py-2.5 pl-4 text-right font-medium">Действия</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className="hover:bg-subtle/70">
                  <td data-label="Имя" className="py-3 pr-4 font-medium whitespace-nowrap">
                    {u.full_name}
                  </td>
                  <td data-label="Почта" className="px-4 py-3 text-[13px] text-soft">
                    {u.email}
                  </td>
                  <td data-label="Приборов" className="px-4 py-3 text-right tabular-nums">
                    {u.meters_count}
                  </td>
                  <td data-label="Роль" className="px-4 py-3 text-[13px] text-soft whitespace-nowrap">
                    {u.role === 'admin' ? 'Администратор' : 'Обходчик'}
                  </td>
                  <td data-label="Статус" className="px-4 py-3 whitespace-nowrap">
                    <Badge tone={u.is_blocked ? 'danger' : 'ok'}>
                      {u.is_blocked ? 'Заблокирован' : 'Активен'}
                    </Badge>
                  </td>
                  <td data-label="Действия" className="py-3 pl-4 text-right whitespace-nowrap">
                    <div className="inline-flex gap-1">
                      <Button size="sm" variant="ghost" disabled={changing || (lastAdmin.length === 1 && lastAdmin[0].id === u.id)}
                        onClick={() => changeUser(u, { role: u.role === 'admin' ? 'user' : 'admin' })}>
                        Сменить роль
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={changing || (lastAdmin.length === 1 && lastAdmin[0].id === u.id)}
                        onClick={() => changeUser(u, { is_blocked: !u.is_blocked })}
                        className={
                          u.is_blocked
                            ? 'text-positive hover:bg-positivebg'
                            : 'text-negative hover:bg-negativebg'
                        }
                      >
                        {u.is_blocked ? 'Разблокировать' : 'Блокировать'}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Billing integration logs */}
      <section className="records mt-5">
        <h2 className="section-title">Журнал отправки в биллинг ({billingLogs.length})</h2>
        <div className="data-wrap">
          <table className="data billing-data">
            <thead>
              <tr className="border-b border-border text-left text-[12px] font-medium text-muted">
                <th className="py-2 pr-4 font-medium">Дата</th>
                <th className="px-4 py-2 font-medium">ID показания</th>
                <th className="px-4 py-2 font-medium">Статус</th>
                <th className="py-2 pl-4 font-medium">Ответ</th>
              </tr>
            </thead>
            <tbody>
              {billingLogs.slice(0, 8).map((l) => (
                <tr key={l.id}>
                  <td
                    data-label="Дата"
                    className="py-2.5 pr-4 tabular-nums text-soft whitespace-nowrap"
                  >
                    {formatRuDate(l.created_at)}
                  </td>
                  <td data-label="ID показания" className="px-4 py-2.5 font-mono-num">
                    #{l.reading_id}
                  </td>
                  <td data-label="Статус" className="px-4 py-2.5 whitespace-nowrap">
                    <Badge tone={l.status === 'sent' ? 'ok' : 'danger'}>
                      HTTP {l.status_code ?? 'ERR'}
                    </Badge>
                  </td>
                  <td
                    data-label="Ответ"
                    className="py-2.5 pl-4 font-mono-num text-[12px] text-muted truncate max-w-[320px]"
                  >
                    {l.response_text}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
