import { useState, useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Plus, Search, Camera, Pencil, Trash2, History } from 'lucide-react';
import { toast } from 'sonner';
import { metersApi } from '../api/client';
import { Button } from '../components/ui/Button';
import { ResourceIcon } from '../components/ui/Badge';
import { Dialog, DialogContent } from '../components/ui/Dialog';
import { displayModeLabel, formatRuNumber, unitForType } from '../lib/utils';

const EMPTY_FORM = {
  meter_type: 'water',
  serial_number: '',
  location: '',
  scale_digits: 5,
  decimal_digits: 3,
  display_mode: 'drum',
};

export default function MetersPage({ meters = [], onDataChanged }) {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [params, setParams] = useSearchParams();
  const [dialogOpen, setDialogOpen] = useState(params.has('add'));
  function closeDialog() {
    setDialogOpen(false);
    if (params.has('add')) setParams({}, { replace: true });
  }
  const [editingMeter, setEditingMeter] = useState(null);
  const [deletingMeter, setDeletingMeter] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return meters.filter((m) => {
      if (typeFilter !== 'all' && m.meter_type !== typeFilter) return false;
      if (!q) return true;
      return (
        m.serial_number.toLowerCase().includes(q) ||
        m.location.toLowerCase().includes(q) ||
        (m.owner_name || '').toLowerCase().includes(q)
      );
    });
  }, [meters, search, typeFilter]);

  function openCreate() {
    setEditingMeter(null);
    setForm(EMPTY_FORM);
    setFormError('');
    setDialogOpen(true);
  }

  function openEdit(meter) {
    setEditingMeter(meter);
    setForm({
      meter_type: meter.meter_type,
      serial_number: meter.serial_number,
      location: meter.location,
      scale_digits: meter.scale_digits,
      decimal_digits: meter.decimal_digits,
      display_mode: meter.display_mode || 'drum',
    });
    setFormError('');
    setDialogOpen(true);
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setFormError('');
    if (!form.serial_number.trim() || !form.location.trim()) {
      setFormError('Заполните заводской номер и место установки.');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        ...form,
        serial_number: form.serial_number.trim(),
        location: form.location.trim(),
        scale_digits: Number(form.scale_digits),
        decimal_digits: Number(form.decimal_digits),
      };
      if (editingMeter) {
        await metersApi.update(editingMeter.id, payload);
        toast.success(`Прибор № ${payload.serial_number} обновлён`);
      } else {
        await metersApi.create(payload);
        toast.success(`Прибор № ${payload.serial_number} добавлен`);
      }
      closeDialog();
      await onDataChanged?.();
    } catch (err) {
      setFormError(err.message || 'Не удалось сохранить прибор');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deletingMeter) return;
    try {
      await metersApi.remove(deletingMeter.id);
      toast.success(`Прибор № ${deletingMeter.serial_number} удалён`);
      setDeletingMeter(null);
      await onDataChanged?.();
    } catch (err) {
      toast.error(err.message || 'Ошибка удаления');
    }
  }

  return (
    <>
      <div className="page-title">
        <h1>Приборы</h1>
        <Button variant="primary" data-testid="add-meter-btn" onClick={openCreate}>
          <Plus size={18} />
          Добавить<span className="hidden sm:inline">прибор</span>
        </Button>
      </div>
      <section className="panel directory">
        <div className="filters">
          <div className="relative">
            <Search size={18} className="absolute left-3 top-3 text-muted" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Адрес, номер или владелец"
              aria-label="Поиск приборов"
              className="ui-input pl-10"
            />
          </div>
          <div className="segments">
            {[
              ['all', 'Все'],
              ['water', 'Вода'],
              ['electricity', 'Электроэнергия'],
            ].map(([key, title]) => (
              <button
                key={key}
                type="button"
                aria-pressed={typeFilter === key}
                onClick={() => setTypeFilter(key)}
              >
                {title}
              </button>
            ))}
          </div>
        </div>
        <div className="device device-head">
          <span>Место установки</span>
          <span>Владелец</span>
          <span>Шкала</span>
          <span>Показание</span>
          <span>Действия</span>
        </div>
        {filtered.map((m) => (
          <article key={m.id} className="device" data-testid="meter-row">
            <Link className="device-name" to={'/history?meterId=' + m.id}>
              <ResourceIcon type={m.meter_type} />
              <div>
                {m.location}
                <small>
                  № {m.serial_number} · {m.meter_type === 'water' ? 'Вода' : 'Электроэнергия'}
                </small>
              </div>
            </Link>
            <div className="owner">{m.owner_name}</div>
            <div className="scale">
              {m.scale_digits}+{m.decimal_digits}
              <small>{displayModeLabel(m.display_mode)}</small>
            </div>
            <strong>
              {m.latest_value != null
                ? formatRuNumber(m.latest_value, m.decimal_digits) + ' ' + unitForType(m.meter_type)
                : 'Нет показаний'}
            </strong>
            <div className="actions" data-testid="meter-row-mobile">
              <Link
                aria-label="Снять показания"
                title="Снять показания"
                to={'/scan?meterId=' + m.id + '&camera=1'}
              >
                <Camera />
              </Link>
              <Link aria-label="История" title="История" to={'/history?meterId=' + m.id}>
                <History />
              </Link>
              <button
                type="button"
                title="Изменить"
                aria-label="Изменить"
                data-testid="edit-meter-btn"
                onClick={() => openEdit(m)}
              >
                <Pencil />
              </button>
              <button
                type="button"
                title="Удалить"
                aria-label="Удалить"
                data-testid="delete-meter-btn"
                onClick={() => setDeletingMeter(m)}
              >
                <Trash2 />
              </button>
            </div>
          </article>
        ))}
        {!filtered.length && (
          <div className="empty">
            {meters.length
              ? 'По этому запросу ничего нет. Измените фильтр или текст поиска.'
              : 'Добавьте первый счётчик, чтобы снять показания.'}
          </div>
        )}
      </section>

      <Dialog open={dialogOpen} onOpenChange={(open) => !open && closeDialog()}>
        <DialogContent
          title={
            editingMeter ? `Редактировать прибор № ${editingMeter.serial_number}` : 'Новый прибор учёта'
          }
          description="Укажите тип ресурса, заводской номер, адрес и параметры шкалы."
        >
          <form data-testid="meter-form" onSubmit={handleSubmit} className="space-y-4">
            {formError && (
              <div className="rounded-[6px] border border-[#FECACA] bg-negativebg px-3 py-2 text-[13px] text-negative">
                {formError}
              </div>
            )}

            <div className="grid sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label htmlFor="meter-type" className="block text-[13px] font-medium">
                  Тип ресурса
                </label>
                <select
                  id="meter-type"
                  value={form.meter_type}
                  onChange={(e) => {
                    const mt = e.target.value;
                    setForm((f) => ({
                      ...f,
                      meter_type: mt,
                      decimal_digits: mt === 'electricity' ? 1 : 3,
                    }));
                  }}
                  className="ui-input"
                >
                  <option value="water">Вода (м³)</option>
                  <option value="electricity">Электроэнергия (кВт·ч)</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="meter-display" className="block text-[13px] font-medium">
                  Индикация
                </label>
                <select
                  id="meter-display"
                  value={form.display_mode}
                  onChange={(e) => setForm((f) => ({ ...f, display_mode: e.target.value }))}
                  className="ui-input"
                >
                  <option value="drum">Барабанное табло</option>
                  <option value="multi_dial">Стрелочные циферблаты</option>
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="meter-serial" className="block text-[13px] font-medium">
                Заводской номер
              </label>
              <input
                id="meter-serial"
                data-testid="meter-serial-input"
                required
                value={form.serial_number}
                onChange={(e) => setForm((f) => ({ ...f, serial_number: e.target.value }))}
                placeholder="30918472"
                className="ui-input font-mono-num"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="meter-location" className="block text-[13px] font-medium">
                Место установки
              </label>
              <input
                id="meter-location"
                data-testid="meter-location-input"
                required
                value={form.location}
                onChange={(e) => setForm((f) => ({ ...f, location: e.target.value }))}
                placeholder="Адрес, подъезд, квартира"
                className="ui-input"
              />
            </div>

            <div className="grid grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label htmlFor="meter-scale" className="block text-[13px] font-medium">
                  Целых разрядов
                </label>
                <input
                  id="meter-scale"
                  type="number"
                  min={2}
                  max={10}
                  value={form.scale_digits}
                  onChange={(e) => setForm((f) => ({ ...f, scale_digits: Number(e.target.value) }))}
                  className="ui-input tabular-nums"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="meter-dec" className="block text-[13px] font-medium">
                  Дробных разрядов
                </label>
                <input
                  id="meter-dec"
                  type="number"
                  min={0}
                  max={4}
                  value={form.decimal_digits}
                  onChange={(e) => setForm((f) => ({ ...f, decimal_digits: Number(e.target.value) }))}
                  className="ui-input tabular-nums"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-border">
              <Button variant="secondary" onClick={closeDialog}>
                Отмена
              </Button>
              <Button type="submit" variant="primary" data-testid="meter-submit-btn" disabled={submitting}>
                {editingMeter ? 'Сохранить' : 'Добавить'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(deletingMeter)} onOpenChange={(v) => !v && setDeletingMeter(null)}>
        <DialogContent
          title="Удалить прибор?"
          description="Вместе с прибором удалятся его показания и уведомления. Отменить удаление нельзя."
        >
          <p className="text-[14px] text-soft">
            Счётчик{' '}
            <span className="font-mono-num font-medium text-ink">
              № {deletingMeter?.serial_number}
            </span>{' '}
            — {deletingMeter?.location}.
          </p>
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDeletingMeter(null)}>
              Отмена
            </Button>
            <Button variant="danger" onClick={handleConfirmDelete}>
              Удалить
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
