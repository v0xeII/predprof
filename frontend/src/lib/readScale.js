import { createWorker, OEM, PSM } from 'tesseract.js';
import workerPath from 'tesseract.js/dist/worker.min.js?url';
import corePath from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url';
import language from '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url';

// Only load the OCR engine when the user has supplied a drum photo.
async function startWorker() {
  const worker = await createWorker('eng', OEM.LSTM_ONLY, {
    langPath: new URL('.', new URL(language, location.href)).href,
    workerPath,
    corePath,
    workerBlobURL: false,
    cacheMethod: 'none',
    errorHandler: (error) => console.warn('OCR', error),
  });
  await worker.setParameters({
    tessedit_char_whitelist: '0123456789.,',
    user_defined_dpi: '150',
  });
  return worker;
}

export function parseScale(text, meter) {
  const decimals = meter.decimal_digits;
  const digits = meter.scale_digits;
  const raw = text
    .replace(/[ \t\u00a0]/g, '')
    .trim()
    .replace(',', '.');
  // Never guess a missing digit or combine numbers from different lines.
  if (/^\d+$/.test(raw) && raw.length === digits + decimals) {
    return Number(raw) / 10 ** decimals;
  }
  const parts = raw.match(/^(\d+)\.(\d+)$/);
  if (parts && parts[1].length <= digits && parts[2].length === decimals) return Number(raw);
  return null;
}

async function prepareImage(file) {
  const image = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  const ratio = Math.min(1600 / Math.max(image.width, image.height), 2);
  canvas.width = Math.round(image.width * ratio);
  canvas.height = Math.round(image.height * ratio);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  return canvas;
}

async function readDrum(worker, file, meter) {
  const image = await prepareImage(file);
  for (const segmentation of [PSM.SINGLE_LINE, PSM.SPARSE_TEXT]) {
    const { data } = await worker.recognize(image, { tessedit_pageseg_mode: segmentation });
    const recognized_value = parseScale(data.text, meter);
    if (recognized_value !== null && data.confidence >= 55) {
      return { ok: true, recognized_value, confidence: data.confidence / 100 };
    }
  }
  throw new Error('Не удалось прочитать все цифры');
}

export async function readPhotos(meter, files, signal, onResult) {
  let worker;
  const stop = () => worker?.terminate();
  try {
    worker = await startWorker();
    if (signal.aborted) return;
    signal.addEventListener('abort', stop, { once: true });
    for (const [i, file] of files.entries()) {
      if (signal.aborted) break;
      try {
        const result = await readDrum(worker, file, meter);
        if (!signal.aborted) onResult(i, result);
      } catch {
        if (!signal.aborted)
          onResult(i, {
            ok: false,
            error: 'Не удалось прочитать шкалу. Снимите цифры крупнее или введите их вручную.',
          });
      }
    }
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}
