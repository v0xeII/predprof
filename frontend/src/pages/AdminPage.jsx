import { useState, useEffect, useRef } from 'react';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { adminApi } from '../api/client';
import { Dialog, DialogContent } from '../components/ui/Dialog';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { formatRuDate, formatRuNumber } from '../lib/utils';

const sections = { users: 'Пользователи', report: 'Показания', billing: 'Биллинг' };

function Report({ rows }) {
  const [issuesOnly, setIssuesOnly] = useState(false);
  const visible = issuesOnly ? rows.filter((r) => r.anomalies.length) : rows;
  return (
    <div className="report-table">
      <label className="report-focus">
        <input
          type="checkbox"
          checked={issuesOnly}
          onChange={(event) => setIssuesOnly(event.target.checked)}
        />
        Только с аномалиями
      </label>
      <div className="data-wrap">
        <table className="data" aria-label="Сводный отчёт по показаниям">
          <thead>
            <tr>
              <th>Дата</th>
              <th>Прибор</th>
              <th>Владелец</th>
              <th>Показание</th>
              <th>Расход</th>
              <th>Аномалии</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.reading_id}>
                <td data-label="Дата">{formatRuDate(r.reading_date)}</td>
                <td data-label="Прибор">
                  {r.location}
                  <small>№ {r.serial_number}</small>
                </td>
                <td data-label="Владелец">{r.owner_name}</td>
                <td data-label="Показание">
                  {formatRuNumber(r.final_value, r.decimal_digits)} {r.unit}
                  {r.is_manual_override && (
                    <small>
                      {r.recognized_value == null
                        ? 'Ручной ввод'
                        : 'Было ' + formatRuNumber(r.recognized_value, r.decimal_digits)}
                    </small>
                  )}
                </td>
                <td data-label="Расход">
                  {r.consumption_delta == null
                    ? '—'
                    : formatRuNumber(r.consumption_delta, r.decimal_digits) + ' ' + r.unit}
                </td>
                <td data-label="Аномалии" className="text-warn">
                  {r.anomalies.join(' ') || '—'}
                </td>
              </tr>
            ))}
            {!visible.length && (
              <tr>
                <td className="empty" colSpan={6}>
                  {issuesOnly ? 'Аномалий нет' : 'Показаний пока нет'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function AdminPage({ user, setUser, onDataChanged }) {
  const [users, setUsers] = useState([]);
  const [settings, setSettings] = useState(null);
  const [section, setSection] = useState('users');
  const [confirmation, setConfirmation] = useState(null);
  const [settingError, setSettingError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const number = useRef(0);
  const [report, setReport] = useState(null);
  const [billingLogs, setBillingLogs] = useState([]);
  const [savingSettings, setSavingSettings] = useState(false);

  const [loadError, setLoadError] = useState('');
  const [changing, setChanging] = useState(false);

  async function loadAll(keepSettings = false) {
    const id = ++number.current;
    const results = await Promise.allSettled([
      adminApi.listUsers(),
      adminApi.getSettings(),
      adminApi.getSummaryReport(),
      adminApi.getBillingLogs(),
    ]);
    if (number.current !== id) return;
    const setters = [setUsers, setSettings, setReport, setBillingLogs];
    results.forEach((result, index) => {
      if (keepSettings && index === 1) return;
      if (result.status === 'fulfilled') setters[index](result.value);
    });
    setLoadError(results.some((r) => r.status === 'rejected') ? 'Не все данные загрузились.' : '');
  }

  useEffect(() => {
    loadAll();
    return () => {
      number.current++;
    };
  }, []);

  async function handleSaveSettings(e) {
    e.preventDefault();
    if (savingSettings) return;
    const body = {
      max_growth_percent: Number(settings.max_growth_percent),
      min_interval_days: Number(settings.min_interval_days),
      max_interval_days: Number(settings.max_interval_days),
    };
    if (body.max_growth_percent <= 0 || body.min_interval_days >= body.max_interval_days) {
      setSettingError('Рост должен быть больше нуля, а минимальный интервал меньше максимального.');
      return;
    }
    setSettingError('');
    setSavingSettings(true);
    try {
      await adminApi.updateSettings(body);
      await onDataChanged?.();
      await loadAll();
      toast.success('Пороги сохранены');
    } catch (err) {
      setSettingError(err.message || 'Ошибка сохранения');
    } finally {
      setSavingSettings(false);
    }
  }

  function changeUser(u, changes) {
    const action = changes.role
      ? changes.role === 'admin'
        ? 'Назначить администратором'
        : 'Назначить обходчиком'
      : changes.is_blocked
        ? 'Заблокировать'
        : 'Разблокировать';
    setConfirmation({ u, changes, action });
  }

  async function applyChange() {
    if (changing || !confirmation) return;
    const { u, changes } = confirmation;
    setChanging(true);
    try {
      const updated = await adminApi.updateUser(u.id, changes);
      setConfirmation(null);
      if (user?.id === u.id) {
        setUser(updated.is_blocked ? null : updated);
        return;
      }
      await loadAll(true);
      await onDataChanged?.();
      toast.success('Пользователь обновлён');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setChanging(false);
    }
  }

  async function exportSummary(format) {
    if (downloading) return;
    setDownloading(true);
    try {
      await adminApi.exportSummary(format);
      toast.success('Отчёт подготовлен');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setDownloading(false);
    }
  }

  const lastAdmin = users.filter((u) => u.role === 'admin' && !u.is_blocked);
  return (
    <div className="admin">
      <div className="page-title">
        <h1>Управление</h1>
      </div>
      {loadError && (
        <p className="notice" role="alert">
          {loadError}{' '}
          <button className="link" onClick={() => loadAll()}>
            Повторить
          </button>
        </p>
      )}
      {!settings && !loadError && <p role="status">Загружаем настройки…</p>}
      {settings && (
        <div className="admin-grid">
          {/* Anomaly threshold settings */}
          <section className="paper sheet rules-panel">
            <div>
              <h2>Пороги аномалий</h2>
              <p className="mt-1 text-[13px] text-muted">
                После сохранения приложение проверит все показания заново.
              </p>
            </div>

            <form onSubmit={handleSaveSettings}>
              <fieldset disabled={savingSettings} className="threshold-fields">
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
                    onChange={(e) => setSettings((s) => ({ ...s, max_growth_percent: e.target.value }))}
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
                    onChange={(e) => setSettings((s) => ({ ...s, min_interval_days: e.target.value }))}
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
                    onChange={(e) => setSettings((s) => ({ ...s, max_interval_days: e.target.value }))}
                    className="ui-input tabular-nums"
                  />
                </div>
              </fieldset>
              {settingError && (
                <div className="notice" role="alert">
                  {settingError}
                </div>
              )}
              <div>
                <Button type="submit" variant="primary" disabled={savingSettings}>
                  {savingSettings ? 'Пересчитываем…' : 'Сохранить и пересчитать'}
                </Button>
              </div>
            </form>
          </section>

          {/* Summary report export */}
          <section className="paper sheet summary">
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
                  disabled={!report || downloading}
                  onClick={() => exportSummary('csv')}
                >
                  <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                  CSV
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!report || downloading}
                  onClick={() => exportSummary('xlsx')}
                >
                  <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                  Excel
                </Button>
              </div>
            </div>
          </section>
        </div>
      )}
      <section className="paper admin-lists">
        <div className="segments" role="group" aria-label="Раздел управления">
          {Object.entries(sections).map(([key, title]) => (
            <button key={key} aria-pressed={section === key} onClick={() => setSection(key)}>
              {title}{' '}
              <span>
                {{ users: users.length, report: report?.rows.length, billing: billingLogs.length }[key]}
              </span>
            </button>
          ))}
        </div>
        {section === 'report' && report && <Report rows={report.rows} />}
        {section === 'users' && (
          <div className="data-wrap">
            <table className="data user-data" aria-label="Пользователи">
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
                    <td data-label="Имя" className="py-3 pr-4 font-medium">
                      {u.full_name}
                      <small>@{u.username}</small>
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
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={changing || (lastAdmin.length === 1 && lastAdmin[0].id === u.id)}
                          onClick={() => changeUser(u, { role: u.role === 'admin' ? 'user' : 'admin' })}
                        >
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
        )}
        {section === 'billing' && (
          <div className="data-wrap">
            <table className="data billing-data" aria-label="Журнал отправки в биллинг">
              <thead>
                <tr className="border-b border-border text-left text-[12px] font-medium text-muted">
                  <th className="py-2 pr-4 font-medium">Дата</th>
                  <th className="px-4 py-2 font-medium">ID показания</th>
                  <th className="px-4 py-2 font-medium">Статус</th>
                  <th className="py-2 pl-4 font-medium">Ответ</th>
                </tr>
              </thead>
              <tbody>
                {!billingLogs.length && (
                  <tr>
                    <td colSpan={4} className="empty">
                      Передач пока нет
                    </td>
                  </tr>
                )}
                {billingLogs.map((l) => (
                  <tr key={l.id}>
                    <td data-label="Дата" className="py-2.5 pr-4 tabular-nums text-soft whitespace-nowrap">
                      {formatRuDate(l.created_at)}
                    </td>
                    <td data-label="ID показания" className="px-4 py-2.5 font-mono-num">
                      #{l.reading_id}
                    </td>
                    <td data-label="Статус" className="px-4 py-2.5 whitespace-nowrap">
                      <Badge
                        tone={l.status === 'error' ? 'danger' : l.status === 'sending' ? 'warning' : 'ok'}
                      >
                        {l.mode === 'mock'
                          ? 'Локальная проверка'
                          : l.status_code != null
                            ? 'HTTP ' + l.status_code
                            : l.status === 'sending'
                              ? 'Отправляем'
                              : 'Нет ответа'}
                      </Badge>
                    </td>
                    <td data-label="Ответ" className="py-2.5 pl-4 text-[13px] text-muted">
                      {l.response_text || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {confirmation && (
        <Dialog open onOpenChange={(open) => !open && !changing && setConfirmation(null)}>
          <DialogContent
            title={confirmation.action + '?'}
            description={confirmation.u.full_name + ' · @' + confirmation.u.username}
          >
            {confirmation.changes.role === 'admin' && (
              <p>Пользователь получит доступ ко всем приборам, сводным отчётам и настройкам.</p>
            )}
            {confirmation.changes.is_blocked && <p>Пользователь потеряет доступ к приложению.</p>}
            <div className="flex justify-end gap-2 mt-4">
              <Button disabled={changing} onClick={() => setConfirmation(null)}>
                Отмена
              </Button>
              <Button variant="primary" disabled={changing} onClick={applyChange}>
                Подтвердить
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
