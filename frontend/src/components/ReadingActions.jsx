import { useState } from 'react';
import { Image as Photo, Send, ZoomIn, ZoomOut, Check } from 'lucide-react';
import { toast } from 'sonner';
import { readingsApi, isDemo } from '../api/client';
import { formatConfidence, formatRuDate, formatRuNumber, unitForType } from '../lib/utils';
import { Button } from './ui/Button';
import { Badge } from './ui/Badge';
import { Dialog, DialogContent, DialogTrigger } from './ui/Dialog';
import { ComparedNumber } from './ComparedNumber';

export function ReadingPhoto({ reading, meter }) {
  const [zoom, setZoom] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!reading.image_url) return null;
  const date = formatRuDate(reading.reading_date);
  const unit = unitForType(meter.meter_type);
  const recognized = reading.recognized_value;
  return (
    <Dialog
      onOpenChange={() => {
        setZoom(false);
        setFailed(false);
      }}
    >
      <DialogTrigger className="view-reading" aria-label={'Сверить с фото за ' + date}>
        <Photo size={17} />Сверить с фото
      </DialogTrigger>
      <DialogContent
        className="reading-photo"
        title={'Снимок за ' + date}
        description={'№ ' + meter.serial_number + ' · ' + meter.location}
      >
        {failed ? (
          <p role="alert" className="notice">
            Не удалось загрузить фото. Закройте окно и попробуйте ещё раз.
          </p>
        ) : (
          <div className={'reading-image' + (zoom ? ' enlarged' : '')}>
            <button
              type="button"
              onClick={() => setZoom((value) => !value)}
              aria-label={zoom ? 'Уменьшить фото' : 'Увеличить фото'}
            >
              <img
                src={reading.image_url}
                onError={() => setFailed(true)}
                alt={'Шкала счётчика № ' + meter.serial_number}
              />
              {zoom ? <ZoomOut size={21} /> : <ZoomIn size={21} />}
            </button>
          </div>
        )}
        <dl className="photo-comparison">
          <div>
            <dt>Показание</dt>
            <dd>{formatRuNumber(reading.final_value, meter.decimal_digits)} {unit}</dd>
            <dd className="photo-caption">{reading.is_manual_override
              ? recognized == null ? 'Введено вручную' : 'Исправлено вручную'
              : 'Без изменений'}</dd>
          </div>
          <div>
            <dt>Распознано</dt>
            <dd>{recognized == null ? 'Нет результата' : (
              <><ComparedNumber value={recognized} reference={reading.final_value} decimals={meter.decimal_digits} /> {unit}</>
            )}</dd>
            {reading.recognition_confidence != null && recognized != null && (
              <dd className="photo-caption">Уверенность {formatConfidence(reading.recognition_confidence)}</dd>
            )}
          </div>
        </dl>
        {reading.manual_comment && <p className="mt-4 text-soft break-words">{reading.manual_comment}</p>}
      </DialogContent>
    </Dialog>
  );
}

export function BillingAction({ reading, meter, onDataChanged }) {
  const [sending, setSending] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const mode = isDemo ? 'mock' : reading.billing_mode;
  const external = mode === 'external';
  const status = reading.billing_status;
  if (status === 'sent' || (status === 'tested' && !external)) {
    return (
      <Badge tone="ok" dot={false}>
        <Check size={15} />
        {isDemo || status === 'tested' ? 'Тест пройден' : 'Передано'}
      </Badge>
    );
  }
  if (meter.archived_at) return <span className="text-muted">Не передано</span>;

  async function send() {
    if (sending) return;
    setSending(true);
    setError('');
    try {
      const result = await readingsApi.sendToBilling(reading.id, mode);
      setOpen(false);
      toast.success(
        isDemo || result.mode === 'mock'
          ? 'Тест биллинга пройден. Данные остались в приложении.'
          : 'Биллинг принял показание'
      );
    } catch (err) {
      setError(err.message || 'Ошибка передачи. Проверьте соединение.');
    } finally {
      setSending(false);
    }
    try {
      await onDataChanged?.();
    } catch {
      // Общая плашка обновления уже показана в Workspace.
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!sending) {
          setOpen(value);
          setError('');
        }
      }}
    >
      <DialogTrigger className="btn sm secondary">
        {external && <Send size={14} />}
        {!external ? 'Тест биллинга' : status === 'error' || status === 'sending' ? 'Повторить' : 'Отправить'}
      </DialogTrigger>
      <DialogContent
        title={external ? 'Передать в биллинг?' : 'Тест биллинга'}
        description={
          external
            ? 'Сервер отправит подтверждённое показание во внешнюю систему.'
            : 'Внешний приёмник не подключён. Данные останутся в приложении.'
        }
      >
        <p className="break-words">
          № {meter.serial_number} · {formatRuDate(reading.reading_date)}
        </p>
        <p className="text-lg font-semibold mt-1">
          {formatRuNumber(reading.final_value, meter.decimal_digits)} {unitForType(meter.meter_type)}
        </p>
        {external && !error && ['error', 'sending'].includes(status) && (
          <p className="mt-3 text-warn">
            Подтверждения пока нет. Перед повтором уточните у получателя, принят ли замер.
          </p>
        )}
        {error && (
          <p role="alert" className="notice whitespace-normal">
            {error}
          </p>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <Button disabled={sending} onClick={() => setOpen(false)}>
            Отмена
          </Button>
          <Button variant="primary" disabled={sending} onClick={send}>
            {sending ? 'Подождите…' : external ? 'Передать' : 'Запустить тест'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
