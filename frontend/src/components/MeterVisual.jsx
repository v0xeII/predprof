import { useEffect, useState } from 'react';
import { Expand, X } from 'lucide-react';
import * as Dialog from '@radix-ui/react-dialog';
import { ScaleGuide } from './ScaleGuide';

export function MeterVisual({ meter, item, onPreviewError }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    if (!item.file) return;
    const next = URL.createObjectURL(item.file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [item.file]);
  if (item.file && url)
    return (
      <Dialog.Root>
        <Dialog.Trigger className="preview" type="button" aria-label="Увеличить снимок">
          <img src={url} alt={'Фото счётчика № ' + meter.serial_number} onError={onPreviewError} />
          <span className="preview-zoom">
            <Expand size={18} />
            Увеличить
          </span>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/80" />
          <Dialog.Content className="zoom-photo" aria-describedby={undefined}>
            <Dialog.Title className="sr-only">Фото счётчика</Dialog.Title>
            <Dialog.Close aria-label="Закрыть фото">
              <X />
            </Dialog.Close>
            <img src={url} alt={'Фото счётчика № ' + meter.serial_number} />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  return item.example ? <ScaleGuide meter={meter} example={item}/> : null;
}
