import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Search, Camera, Pencil, Trash2, History, Archive, ArrowLeft } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from './ui/Button';
import { ResourceIcon } from './ui/Badge';
import { Dialog, DialogContent } from './ui/Dialog';
import { displayModeLabel, formatAddress, formatRuNumber, unitForType } from '../lib/utils';

const EMPTY_FORM = {
  meter_type: 'water',
  serial_number: '',
  location: '',
  scale_digits: 5,
  decimal_digits: 3,
  display_mode: 'drum',
};

export function MeterHeader({ archived, archiveCount, onAdd }) {
  return (
    <div className="page-title directory-title">
      <h1>{archived ? 'Архив' : 'Приборы'}</h1>
      {archived ? (
        <Link className="btn secondary" to="/meters">
          <ArrowLeft size={17} />К приборам
        </Link>
      ) : (
        <>
          {archiveCount > 0 && (
            <Link className="link" to="/meters?archive=1">
              <Archive size={16} /> Архив ({archiveCount})
            </Link>
          )}
          <Button variant="primary" data-testid="add-meter-btn" onClick={onAdd}>
            <Plus size={18} />
            Добавить<span className="hidden sm:inline">прибор</span>
          </Button>
        </>
      )}
    </div>
  );
}

export function MeterFilters({ query, onQuery, type, onType }) {
  return (
    <div className="filters">
      <div className="relative">
        <Search size={18} className="absolute left-3 top-3 text-muted" />
        <input
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder="Адрес, номер, владелец"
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
          <button key={key} type="button" aria-pressed={type === key} onClick={() => onType(key)}>
            {title}
          </button>
        ))}
      </div>
    </div>
  );
}

export function MeterTable({ empty, children }) {
  return (
    <div className="directory" role="region" aria-label="Список приборов">
      <div className="device device-head">
        <span>Место установки</span>
        <span>Владелец</span>
        <span>Шкала</span>
        <span>Показание</span>
        <span>Действия</span>
      </div>
      {children}
      {empty && (
        <div role="status" className="empty">
          {empty}
        </div>
      )}
    </div>
  );
}

export function MeterRow({ meter: m, archived, onEdit, onRemove }) {
  return (
    <article className="device" data-testid="meter-row">
      <Link className="device-name" to={'/history?meterId=' + m.id}>
        <ResourceIcon type={m.meter_type} />
        <div>
          {formatAddress(m.location)}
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
        {!archived && (
          <Link
            aria-label="Снять показания"
            title="Снять показания"
            to={'/scan?meterId=' + m.id + '&camera=1'}
          >
            <Camera /><span>Снять</span>
          </Link>
        )}
        <Link aria-label="История" title="История" to={'/history?meterId=' + m.id}>
          <History /><span>История</span>
        </Link>
        {!archived && (
          <>
            <button
              type="button"
              title="Изменить"
              aria-label="Изменить"
              data-testid="edit-meter-btn"
              onClick={() => onEdit(m)}
            >
              <Pencil /><span>Изменить</span>
            </button>
            <button
              type="button"
              title={m.readings_count ? 'В архив' : 'Удалить'}
              aria-label={m.readings_count ? 'В архив' : 'Удалить'}
              data-testid="delete-meter-btn"
              onClick={() => onRemove(m)}
            >
              {m.readings_count ? <Archive /> : <Trash2 />}
              <span>{m.readings_count ? 'В архив' : 'Удалить'}</span>
            </button>
          </>
        )}
      </div>
    </article>
  );
}

// Диалоги монтируются только на время операции и сохраняют поля при отказе API.
export function MeterEditor({ meter, onClose, onSave }) {
  const [form, setForm] = useState(() =>
    meter
      ? {
          meter_type: meter.meter_type,
          serial_number: meter.serial_number,
          location: meter.location,
          scale_digits: meter.scale_digits,
          decimal_digits: meter.decimal_digits,
          display_mode: meter.display_mode || 'drum',
        }
      : EMPTY_FORM
  );
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const locked = meter?.readings_count > 0;

  async function submit(event) {
    event.preventDefault();
    if (submitting) return;
    if (!form.serial_number.trim() || !form.location.trim()) {
      setError('Заполните заводской номер и место установки.');
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      const payload = {
        ...form,
        serial_number: form.serial_number.trim(),
        location: form.location.trim(),
        scale_digits: Number(form.scale_digits),
        decimal_digits: Number(form.decimal_digits),
      };
      await onSave(payload);
      toast.success(`Прибор № ${payload.serial_number} ${meter ? 'обновлён' : 'добавлен'}`);
    } catch (err) {
      setError(err.message || 'Не удалось сохранить прибор');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !submitting && onClose()}>
      <DialogContent
        title={meter ? `Редактировать прибор № ${meter.serial_number}` : 'Новый прибор учёта'}
        description={
          locked
            ? 'У прибора с историей можно изменить только адрес.'
            : 'Сверьте номер и разряды с надписями на счётчике.'
        }
        className="meter-editor"
      >
        <form data-testid="meter-form" onSubmit={submit} className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label htmlFor="meter-type" className="block text-[13px] font-medium">
                Тип ресурса
              </label>
              <select
                id="meter-type"
                disabled={locked}
                value={form.meter_type}
                onChange={(e) => {
                  const mt = e.target.value;
                  setForm((f) => ({
                    ...f,
                    meter_type: mt,
                    decimal_digits: f.display_mode === 'multi_dial' ? 0 : mt === 'electricity' ? 1 : 3,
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
                disabled={locked}
                value={form.display_mode}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    display_mode: e.target.value,
                    ...(e.target.value === 'multi_dial'
                      ? { scale_digits: 4, decimal_digits: 0 }
                      : { scale_digits: 5, decimal_digits: f.meter_type === 'electricity' ? 1 : 3 }),
                  }))
                }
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
              maxLength={80}
              disabled={locked}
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
              maxLength={255}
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
                disabled={locked}
                type="number"
                inputMode="numeric"
                required
                min={2}
                max={10}
                value={form.scale_digits}
                onChange={(e) => setForm((f) => ({ ...f, scale_digits: e.target.value }))}
                className="ui-input tabular-nums"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="meter-dec" className="block text-[13px] font-medium">
                Дробных разрядов
              </label>
              <input
                id="meter-dec"
                disabled={locked}
                type="number"
                inputMode="numeric"
                required
                min={0}
                max={4}
                value={form.decimal_digits}
                onChange={(e) => setForm((f) => ({ ...f, decimal_digits: e.target.value }))}
                className="ui-input tabular-nums"
              />
            </div>
          </div>
          <div className="scale-hint">
            {form.display_mode === 'multi_dial'
              ? 'Укажите число циферблатов до и после запятой. Старший разряд должен быть слева.'
              : 'Дробные разряды обычно выделены красным. Если их нет, укажите 0.'}
          </div>
          {error && (
            <div role="alert" className="notice">
              {error}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="secondary" disabled={submitting} onClick={onClose}>
              Отмена
            </Button>
            <Button type="submit" variant="primary" data-testid="meter-submit-btn" disabled={submitting}>
              {submitting ? 'Сохраняем…' : meter ? 'Сохранить' : 'Добавить'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function MeterRemoval({ meter, onClose, onConfirm }) {
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const archiving = meter.readings_count > 0;
  async function confirm() {
    if (submitting) return;
    setError('');
    setSubmitting(true);
    try {
      const result = await onConfirm();
      toast.success(
        `Прибор № ${meter.serial_number} ${(result?.archived ?? archiving) ? 'в архиве' : 'удалён'}`
      );
    } catch (err) {
      setError(err.message || 'Не удалось изменить список приборов.');
    } finally {
      setSubmitting(false);
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !submitting && onClose()}>
      <DialogContent
        title={archiving ? 'Перенести прибор в архив?' : 'Удалить прибор?'}
        description={
          archiving
            ? 'Прибор исчезнет из обхода. История и экспорт останутся доступны в архиве.'
            : 'У прибора нет показаний. Отменить удаление нельзя.'
        }
      >
        <p className="text-[14px] text-soft break-words">
          Счётчик № {meter.serial_number} · {meter.location}
        </p>
        {error && (
          <div role="alert" className="notice">
            {error}
          </div>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Отмена
          </Button>
          <Button variant={archiving ? 'primary' : 'danger'} disabled={submitting} onClick={confirm}>
            {archiving ? 'В архив' : 'Удалить'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
