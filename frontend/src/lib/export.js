import { formatRuDate, typeLabel, unitForType } from './utils';

export function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.replace(/[\\/:*?"<>|]/g, '_');
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const headers = [
  'Дата', 'Серийный №', 'Тип', 'Место установки', 'Владелец', 'Единица',
  'Распознано', 'Итоговое значение', 'Расход', 'Ручная правка', 'Комментарий',
  'Аномалии', 'Биллинг',
];

function cells(row) {
  return [
    formatRuDate(row.reading_date), row.serial_number, typeLabel(row.meter_type),
    row.location, row.owner_name, unitForType(row.meter_type),
    row.recognized_value, row.final_value, row.consumption_delta,
    row.is_manual_override ? 'Да' : 'Нет', row.manual_comment,
    row.anomalies.join(' | ') || 'Норма',
    row.billing_status === 'sent' ? 'Тестовая отправка' : 'Не передано',
  ];
}

function csvCell(value) {
  if (value == null) return '';
  if (typeof value === 'number') return String(value);
  const text = /^\s*[=+@-]/.test(value) ? "'" + value : value;
  return '"' + text.replaceAll('"', '""') + '"';
}

export async function makeReport(rows, format) {
  if (format === 'csv') {
    const lines = [headers, ...rows.map(cells)].map(row => row.map(csvCell).join(';'));
    return new Blob(['\uFEFF', lines.join('\r\n')], {type: 'text/csv;charset=utf-8'});
  }
  if (format !== 'xlsx') throw new Error('Неизвестный формат отчёта');
  const { default: writeExcel } = await import('write-excel-file/browser');
  const data = rows.map(row => {
    const format = row.decimal_digits ? '0.' + '0'.repeat(row.decimal_digits) : '0';
    return cells(row).map(value => {
      if (value == null) return null;
      return typeof value === 'number' ? {type: Number, value, format} : {type: String, value};
    });
  });
  return writeExcel([headers, ...data]).toBlob();
}
