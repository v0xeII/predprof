import { download } from '../lib/export';

export const isDemo = false;

async function request(path, { method = 'GET', body, signal, file } = {}) {
  const json = body != null && !(body instanceof FormData);
  let response;
  try {
    response = await fetch('/api' + path, {
      method,
      signal: signal || AbortSignal.timeout?.(file ? 90000 : 30000),
      credentials: 'same-origin',
      headers: json ? { 'Content-Type': 'application/json' } : {},
      body: json ? JSON.stringify(body) : body,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new Error('Сервер не отвечает. Проверьте соединение и повторите попытку.');
  }
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}));
    const failure = Object.assign(new Error(error?.message || 'Запрос не выполнен. Повторите попытку.'), {
      status: response.status, code: error?.code, context: error?.context,
    });
    if ((response.status === 401 && !path.startsWith('/auth/')) || error?.code === 'blocked') {
      window.dispatchEvent(new CustomEvent('session-expired', { detail: failure.message }));
    }
    if (response.status === 403 && path.startsWith('/admin/') && error?.code !== 'blocked') {
      window.dispatchEvent(new Event('access-changed'));
    }
    throw failure;
  }
  if (response.status === 204) return;
  if (file) {
    const blob = await response.blob();
    const mime = file.endsWith('.csv') ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    if (!blob.size || !blob.type.startsWith(mime)) throw new Error('Сервер не вернул файл отчёта.');
    const header = response.headers.get('Content-Disposition') || '';
    const name = header.match(/filename="([^"]+)"/i)?.[1];
    download(blob, name?.endsWith(file.slice(-4)) ? name : file);
    return;
  }
  return response.json();
}

const post = (path, body) => request(path, {method: 'POST', body});

export const authApi = {
  me: () => request('/auth/me'),
  login: body => post('/auth/login', body),
  register: body => post('/auth/register', body),
  logout: () => post('/auth/logout'),
};

export const metersApi = {
  list: ({archived = false} = {}) => request('/meters?archived=' + archived),
  get: id => request('/meters/' + id),
  create: body => post('/meters', body),
  update: (id, body) => request('/meters/' + id, {method: 'PATCH', body}),
  remove: id => request('/meters/' + id, {method: 'DELETE'}),
};

export const readingsApi = {
  listAll: () => request('/readings'),
  listForMeter: id => request(`/meters/${id}/readings`),
  recognize(meterId, file, signal) {
    const body = new FormData();
    body.append('meter_id', meterId);
    body.append('file', file);
    return request('/recognitions', {method: 'POST', body, signal});
  },
  create({request_id, meter_id, expected_scale_version, recognition_id, previous_reading_id, reading_date,
    final_value, manual_comment, allow_decrease}) {
    return post('/readings', {
      request_id, meter_id, expected_scale_version, recognition_id, previous_reading_id, reading_date,
      final_value, manual_comment, allow_decrease,
    });
  },
  exportMeter: (id, format) => request(`/meters/${id}/export?format=${format}`, {file: `meter_${id}.${format}`}),
  sendToBilling: (id, mode = 'mock') => post(`/readings/${id}/billing?mode=${mode}`),
};

export const adminApi = {
  listUsers: () => request('/admin/users'),
  updateUser: (id, body) => request('/admin/users/' + id, {method: 'PATCH', body}),
  getSettings: () => request('/settings/anomalies'),
  updateSettings: ({max_growth_percent, min_interval_days, max_interval_days}) =>
    request('/admin/settings/anomalies', {
      method: 'PUT', body: {max_growth_percent, min_interval_days, max_interval_days},
    }),
  getSummaryReport: () => request('/admin/reports/summary'),
  exportSummary: format => request('/admin/reports/summary/export?format=' + format, {file: 'summary.' + format}),
  getBillingLogs: () => request('/admin/billing-logs'),
};

export const notificationsApi = {
  list: () => request('/notifications'),
  markRead: id => post(`/notifications/${id}/read`),
  markAllRead: () => post('/notifications/read-all'),
};
