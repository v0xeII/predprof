import {
  DEMO_BILLING_LOGS,
  DEMO_METERS,
  DEMO_READINGS,
  DEMO_SETTINGS,
  DEMO_USERS,
} from './mockData';

const STORAGE_KEY = 'schetchik_oc_demo_v1';

function computeAnomalies(readings, settings) {
  const byMeter = new Map();
  const sorted = [...readings].sort(
    (a, b) => new Date(a.reading_date).getTime() - new Date(b.reading_date).getTime(),
  );
  const anomalies = [];
  let nextId = 1;

  for (const r of sorted) {
    const prevList = byMeter.get(r.meter_id) || [];
    if (prevList.length > 0) {
      const prev = prevList[prevList.length - 1];
      const delta = Number((r.final_value - prev.final_value).toFixed(4));
      r.consumption_delta = delta;

      if (delta < 0) {
        anomalies.push({
          id: nextId++,
          reading_id: r.id,
          meter_id: r.meter_id,
          anomaly_type: 'decreasing_value',
          severity: 'critical',
          message: `Значение меньше предыдущего (${prev.final_value})`,
          details_json: JSON.stringify({ previous_value: prev.final_value, current_value: r.final_value }),
          is_resolved: false,
          created_at: r.created_at,
        });
      }

      const intervalDays =
        (new Date(r.reading_date).getTime() - new Date(prev.reading_date).getTime()) / 86400000;
      if (intervalDays < settings.min_interval_days) {
        anomalies.push({
          id: nextId++,
          reading_id: r.id,
          meter_id: r.meter_id,
          anomaly_type: 'period_too_short',
          severity: 'warning',
          message: `Короткий интервал: ${Math.round(intervalDays)} дн. (минимум ${settings.min_interval_days} дн.)`,
          details_json: JSON.stringify({ interval_days: Math.round(intervalDays) }),
          is_resolved: false,
          created_at: r.created_at,
        });
      } else if (intervalDays > settings.max_interval_days) {
        anomalies.push({
          id: nextId++,
          reading_id: r.id,
          meter_type: 'period_too_long',
          anomaly_type: 'period_too_long',
          severity: 'warning',
          message: `Пропуск периода: ${Math.round(intervalDays)} дн. (максимум ${settings.max_interval_days} дн.)`,
          details_json: JSON.stringify({ interval_days: Math.round(intervalDays) }),
          is_resolved: false,
          created_at: r.created_at,
        });
      }

      const prevDelta =
        prev.consumption_delta != null
          ? prev.consumption_delta
          : prevList.length >= 2
            ? Number((prev.final_value - prevList[prevList.length - 2].final_value).toFixed(4))
            : null;
      if (prevDelta != null && prevDelta > 0 && delta >= 0) {
        const growthPct = ((delta - prevDelta) / prevDelta) * 100;
        if (growthPct > settings.max_growth_percent) {
          anomalies.push({
            id: nextId++,
            reading_id: r.id,
            meter_id: r.meter_id,
            anomaly_type: 'consumption_spike',
            severity: 'critical',
            message: `Рост потребления +${Math.round(growthPct)}% (порог +${settings.max_growth_percent}%)`,
            details_json: JSON.stringify({
              growth_percent: Math.round(growthPct * 10) / 10,
              previous_delta: prevDelta,
              current_delta: delta,
            }),
            is_resolved: false,
            created_at: r.created_at,
          });
        }
      }
    } else {
      r.consumption_delta = null;
    }

    prevList.push(r);
    byMeter.set(r.meter_id, prevList);
  }

  return { readings: sorted, anomalies };
}

function buildInitialState() {
  const { readings, anomalies } = computeAnomalies(
    structuredClone(DEMO_READINGS),
    structuredClone(DEMO_SETTINGS),
  );
  const notifications = anomalies.map((a, idx) => {
    const meter = DEMO_METERS.find((m) => m.id === a.meter_id);
    return {
      id: idx + 1,
      user_id: meter?.user_id || 1,
      reading_id: a.reading_id,
      title: `Аномалия: № ${meter?.serial_number || a.meter_id}`,
      message: `${meter?.location || ''}. ${a.message}`,
      severity: a.severity,
      is_read: false,
      created_at: a.created_at,
    };
  });

  return {
    users: structuredClone(DEMO_USERS),
    meters: structuredClone(DEMO_METERS),
    readings,
    anomalies,
    settings: structuredClone(DEMO_SETTINGS),
    notifications,
    billingLogs: structuredClone(DEMO_BILLING_LOGS),
    currentUserId: 1,
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch {
    // ignore storage errors
  }
  const initial = buildInitialState();
  saveState(initial);
  return initial;
}

function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}

function enrichMeters(state) {
  return state.meters.map((m) => {
    const mReadings = state.readings
      .filter((r) => r.meter_id === m.id)
      .sort((a, b) => new Date(a.reading_date) - new Date(b.reading_date));
    const latest = mReadings[mReadings.length - 1] || null;
    const owner = state.users.find((u) => u.id === m.user_id);
    const anomaliesCount = state.anomalies.filter((a) => a.meter_id === m.id).length;
    return {
      ...m,
      owner_name: owner?.full_name || '—',
      readings_count: mReadings.length,
      latest_value: latest ? latest.final_value : null,
      latest_date: latest ? latest.reading_date : null,
      anomalies_count: anomaliesCount,
    };
  });
}

function enrichReadings(state, meterId = null) {
  return state.readings
    .filter((r) => meterId == null || r.meter_id === Number(meterId))
    .sort((a, b) => new Date(b.reading_date) - new Date(a.reading_date))
    .map((r) => ({
      ...r,
      anomalies: state.anomalies.filter((a) => a.reading_id === r.id),
    }));
}

function recalcAnomalies(state) {
  const { readings, anomalies } = computeAnomalies(state.readings, state.settings);
  state.readings = readings;
  state.anomalies = anomalies;
}

function downloadBlob(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function toCsvBytes(headers, rows) {
  const esc = (val) => {
    const s = val == null ? '' : String(val);
    return /[;"\n\r,]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(esc).join(';'), ...rows.map((r) => r.map(esc).join(';'))];
  return '\uFEFF' + lines.join('\r\n');
}

function getCurrentUser(state) {
  if (!state.currentUserId) return null;
  return state.users.find((u) => u.id === state.currentUserId) || null;
}

export const authApi = {
  async me() {
    const state = loadState();
    const user = getCurrentUser(state);
    if (!user) throw new Error('Требуется авторизация');
    return user;
  },
  async login({ username, password }) {
    const state = loadState();
    const found = state.users.find(
      (u) => u.username.toLowerCase() === String(username).trim().toLowerCase(),
    );
    if (!found) throw new Error('Пользователь не найден');
    if (found.is_blocked) throw new Error('Аккаунт заблокирован администратором');
    if (!password || String(password).length < 1) throw new Error('Введите пароль');
    state.currentUserId = found.id;
    saveState(state);
    return found;
  },
  async register({ username, email, full_name, password }) {
    const state = loadState();
    if (state.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
      throw new Error('Логин уже занят');
    }
    if (!password || password.length < 6) {
      throw new Error('Пароль должен быть не короче 6 символов');
    }
    const newUser = {
      id: Math.max(0, ...state.users.map((u) => u.id)) + 1,
      username,
      email,
      full_name,
      role: 'user',
      is_blocked: false,
      created_at: new Date().toISOString(),
    };
    state.users.push(newUser);
    state.currentUserId = newUser.id;
    saveState(state);
    return newUser;
  },
  async logout() {
    const state = loadState();
    state.currentUserId = null;
    saveState(state);
  },
  switchDemoRole(role) {
    const state = loadState();
    const target = state.users.find((u) => u.role === role && !u.is_blocked) || state.users[0];
    state.currentUserId = target.id;
    saveState(state);
    return target;
  },
};

export const metersApi = {
  async list() {
    const state = loadState();
    const user = getCurrentUser(state);
    const all = enrichMeters(state);
    if (user?.role === 'admin') return all;
    return all.filter((m) => m.user_id === user?.id);
  },
  async get(id) {
    const state = loadState();
    const found = enrichMeters(state).find((m) => m.id === Number(id));
    if (!found) throw new Error('Прибор не найден');
    return found;
  },
  async create(payload) {
    const state = loadState();
    const user = getCurrentUser(state);
    if (state.meters.some((m) => m.serial_number === payload.serial_number.trim())) {
      throw new Error('Прибор с таким заводским номером уже существует');
    }
    const now = new Date().toISOString();
    const created = {
      id: Math.max(0, ...state.meters.map((m) => m.id)) + 1,
      user_id: user?.id || 1,
      owner_name: user?.full_name || '—',
      meter_type: payload.meter_type,
      serial_number: payload.serial_number.trim(),
      location: payload.location.trim(),
      scale_digits: Number(payload.scale_digits ?? 5),
      decimal_digits: Number(payload.decimal_digits ?? (payload.meter_type === 'electricity' ? 1 : 3)),
      display_mode: payload.display_mode || 'drum',
      created_at: now,
      updated_at: now,
    };
    state.meters.push(created);
    saveState(state);
    return enrichMeters(state).find((m) => m.id === created.id);
  },
  async update(id, payload) {
    const state = loadState();
    const idx = state.meters.findIndex((m) => m.id === Number(id));
    if (idx === -1) throw new Error('Прибор не найден');
    if (
      payload.serial_number &&
      state.meters.some((m) => m.id !== Number(id) && m.serial_number === payload.serial_number.trim())
    ) {
      throw new Error('Заводской номер уже закреплён за другим прибором');
    }
    state.meters[idx] = {
      ...state.meters[idx],
      ...payload,
      serial_number: (payload.serial_number ?? state.meters[idx].serial_number).trim(),
      location: (payload.location ?? state.meters[idx].location).trim(),
      scale_digits: Number(payload.scale_digits ?? state.meters[idx].scale_digits),
      decimal_digits: Number(payload.decimal_digits ?? state.meters[idx].decimal_digits),
      updated_at: new Date().toISOString(),
    };
    saveState(state);
    return enrichMeters(state).find((m) => m.id === Number(id));
  },
  async remove(id) {
    const state = loadState();
    state.meters = state.meters.filter((m) => m.id !== Number(id));
    const removed = new Set(state.readings.filter(r => r.meter_id === Number(id)).map(r => r.id));
    state.notifications = state.notifications.filter(n => !removed.has(n.reading_id));
    state.readings = state.readings.filter((r) => r.meter_id !== Number(id));
    state.anomalies = state.anomalies.filter((a) => a.meter_id !== Number(id));
    saveState(state);
    return { ok: true };
  },
};

export const readingsApi = {
  async listAll() {
    const state = loadState();
    return enrichReadings(state);
  },
  async listForMeter(meterId) {
    const state = loadState();
    return enrichReadings(state, meterId);
  },
  async recognize(meterId, files, simulation = 'ok') {
    const state = loadState();
    const meter = state.meters.find((m) => m.id === Number(meterId));
    if (!meter) throw new Error('Выберите прибор учёта');

    const mReadings = state.readings
      .filter((r) => r.meter_id === meter.id)
      .sort((a, b) => new Date(a.reading_date) - new Date(b.reading_date));
    const last = mReadings[mReadings.length - 1];
    const lastVal = last ? last.final_value : meter.meter_type === 'electricity' ? 4200 : 100;

    return files.map((file, idx) => {
      const name = typeof file === 'string' ? file : file.name;
      if (simulation === 'unrecognized') {
        return {
          filename: name,
          ok: false,
          recognized_value: null,
          confidence: 0.21,
          display_mode: meter.display_mode,
          error: 'На изображении не удалось распознать циферблаты или барабанное табло.',
        };
      }
      if (simulation === 'decrease') {
        const lower = Number(Math.max(0, lastVal - (meter.meter_type === 'electricity' ? 45.2 : 6.4)).toFixed(meter.decimal_digits));
        return {
          filename: name,
          ok: true,
          recognized_value: lower,
          confidence: 0.91,
          display_mode: meter.display_mode,
          error: null,
        };
      }
      const step =
        meter.display_mode === 'multi_dial'
          ? 8 + idx
          : meter.meter_type === 'electricity'
            ? Number((218.5 + idx * 14.2).toFixed(meter.decimal_digits))
            : Number((12.85 + idx * 1.4).toFixed(meter.decimal_digits));
      const nextVal = Number((lastVal + step).toFixed(meter.decimal_digits));
      return {
        filename: name,
        ok: true,
        recognized_value: nextVal,
        confidence: Number((0.94 - (idx % 3) * 0.03).toFixed(2)),
        display_mode: meter.display_mode,
        error: null,
      };
    });
  },
  async create(payload) {
    const state = loadState();
    const user = getCurrentUser(state);
    const meter = state.meters.find((m) => m.id === Number(payload.meter_id));
    if (!meter) throw new Error('Прибор не найден');

    const mReadings = state.readings
      .filter((r) => r.meter_id === meter.id)
      .sort((a, b) => new Date(a.reading_date) - new Date(b.reading_date));
    const last = mReadings[mReadings.length - 1];
    if (last && payload.final_value < last.final_value && !payload.allow_decrease) {
      throw new Error(
        `Показание (${payload.final_value}) меньше предыдущего (${last.final_value}). Исправьте значение или отметьте замену прибора.`,
      );
    }

    const newReading = {
      id: Math.max(0, ...state.readings.map((r) => r.id)) + 1,
      meter_id: meter.id,
      user_id: user?.id || 1,
      reading_date: payload.reading_date || new Date().toISOString(),
      recognized_value: payload.recognized_value ?? null,
      final_value: Number(payload.final_value),
      consumption_delta: null,
      is_manual_override: Boolean(payload.is_manual_override),
      manual_comment: payload.manual_comment || null,
      recognition_confidence: payload.recognition_confidence ?? null,
      billing_status: 'pending',
      created_at: new Date().toISOString(),
    };
    state.readings.push(newReading);
    recalcAnomalies(state);

    const createdAnomalies = state.anomalies.filter((a) => a.reading_id === newReading.id);
    for (const a of createdAnomalies) {
      state.notifications.unshift({
        id: Math.max(0, ...state.notifications.map((n) => n.id)) + 1,
        user_id: meter.user_id,
        reading_id: newReading.id,
        title: `Аномалия: № ${meter.serial_number}`,
        message: `${meter.location}. ${a.message}`,
        severity: a.severity,
        is_read: false,
        created_at: new Date().toISOString(),
      });
    }
    saveState(state);
    return enrichReadings(state, meter.id).find((r) => r.id === newReading.id);
  },
  async sendToBilling(readingId) {
    const state = loadState();
    const reading = state.readings.find((r) => r.id === Number(readingId));
    if (!reading) throw new Error('Показание не найдено');
    const meter = state.meters.find((m) => m.id === reading.meter_id);
    reading.billing_status = 'sent';
    const log = {
      id: Math.max(0, ...state.billingLogs.map((l) => l.id)) + 1,
      reading_id: reading.id,
      target_url: 'http://127.0.0.1:8000/api/mock-billing/receive',
      status_code: 200,
      status: 'sent',
      response_text: JSON.stringify({
        accepted: true,
        receipt_id: `BILL-${meter?.id || 0}-${reading.id}`,
      }),
      created_at: new Date().toISOString(),
    };
    state.billingLogs.unshift(log);
    saveState(state);
    return log;
  },
  async exportMeter(meterId, format = 'csv') {
    const state = loadState();
    const meter = state.meters.find((m) => m.id === Number(meterId));
    if (!meter) throw new Error('Прибор не найден');
    const rows = enrichReadings(state, meter.id).map((r) => [
      new Date(r.reading_date).toLocaleDateString('ru-RU'),
      meter.serial_number,
      meter.meter_type === 'electricity' ? 'Электроэнергия' : 'Вода',
      meter.location,
      r.recognized_value ?? '—',
      r.final_value,
      r.consumption_delta ?? '—',
      r.is_manual_override ? 'Да' : 'Нет',
      r.anomalies.map((a) => a.message).join(' | ') || 'Норма',
      r.billing_status === 'sent' ? 'Передано' : 'В очереди',
    ]);
    const headers = [
      'Дата снятия',
      'Прибор (серийный №)',
      'Тип',
      'Место установки',
      'Распознано (авто)',
      'Итоговое значение',
      'Расход',
      'Ручная правка',
      'Аномалии',
      'Статус биллинга',
    ];
    const csv = toCsvBytes(headers, rows);
    const ext = format === 'xlsx' ? 'xls' : 'csv';
    const mime =
      format === 'xlsx'
        ? 'application/vnd.ms-excel;charset=utf-8'
        : 'text/csv;charset=utf-8';
    downloadBlob(csv, `meter_${meter.serial_number}.${ext}`, mime);
  },
};

export const notificationsApi = {
  async list() {
    const state = loadState();
    const user = getCurrentUser(state);
    const meters = new Map(state.readings.map(r => [r.id, r.meter_id]));
    return state.notifications
      .filter(n => meters.has(n.reading_id) && (user?.role === 'admin' || n.user_id === user?.id))
      .map(n => ({...n, meter_id: meters.get(n.reading_id)}))
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  },
  async markRead(id) {
    const state = loadState();
    const n = state.notifications.find((x) => x.id === Number(id));
    if (n) n.is_read = true;
    saveState(state);
    return n;
  },
  async markAllRead() {
    const state = loadState();
    const user = getCurrentUser(state);
    for (const n of state.notifications) {
      if (user?.role === 'admin' || n.user_id === user?.id) n.is_read = true;
    }
    saveState(state);
    return { ok: true };
  },
};

export const adminApi = {
  async listUsers() {
    const state = loadState();
    return state.users.map((u) => ({
      ...u,
      meters_count: state.meters.filter((m) => m.user_id === u.id).length,
    }));
  },
  async updateUser(id, payload) {
    const state = loadState();
    const user = state.users.find((u) => u.id === Number(id));
    if (!user) throw new Error('Пользователь не найден');
    if (payload.role) user.role = payload.role;
    if (typeof payload.is_blocked === 'boolean') user.is_blocked = payload.is_blocked;
    saveState(state);
    return user;
  },
  async getSettings() {
    const state = loadState();
    return state.settings;
  },
  async updateSettings(payload) {
    const state = loadState();
    if (Number(payload.min_interval_days) >= Number(payload.max_interval_days)) {
      throw new Error('Минимальный интервал должен быть меньше максимального');
    }
    state.settings = {
      ...state.settings,
      max_growth_percent: Number(payload.max_growth_percent),
      min_interval_days: Number(payload.min_interval_days),
      max_interval_days: Number(payload.max_interval_days),
      updated_at: new Date().toISOString(),
    };
    recalcAnomalies(state);
    saveState(state);
    return state.settings;
  },
  async getSummaryReport() {
    const state = loadState();
    const allMeters = enrichMeters(state);
    const enriched = enrichReadings(state);
    return {
      total_meters: allMeters.length,
      total_readings: enriched.length,
      total_anomalies: state.anomalies.length,
      manual_overrides: enriched.filter((r) => r.is_manual_override).length,
      billing_sent: enriched.filter((r) => r.billing_status === 'sent').length,
      rows: enriched.slice(0, 50).map((r) => {
        const m = state.meters.find((x) => x.id === r.meter_id);
        return {
          reading_id: r.id,
          reading_date: r.reading_date,
          serial_number: m?.serial_number || '—',
          meter_type: m?.meter_type || 'water',
          location: m?.location || '—',
          recognized_value: r.recognized_value,
          final_value: r.final_value,
          consumption_delta: r.consumption_delta,
          is_manual_override: r.is_manual_override,
          anomalies: r.anomalies.map((a) => a.message),
          billing_status: r.billing_status,
        };
      }),
    };
  },
  async exportSummary(format = 'csv') {
    const report = await this.getSummaryReport();
    const headers = [
      'Дата',
      'Серийный №',
      'Тип',
      'Место установки',
      'Распознано (авто)',
      'Итоговое',
      'Расход',
      'Ручная правка',
      'Аномалии',
      'Биллинг',
    ];
    const rows = report.rows.map((r) => [
      new Date(r.reading_date).toLocaleDateString('ru-RU'),
      r.serial_number,
      r.meter_type === 'electricity' ? 'Электроэнергия' : 'Вода',
      r.location,
      r.recognized_value ?? '—',
      r.final_value,
      r.consumption_delta ?? '—',
      r.is_manual_override ? 'Да' : 'Нет',
      r.anomalies.join(' | ') || 'Норма',
      r.billing_status === 'sent' ? 'Передано' : 'В очереди',
    ]);
    const csv = toCsvBytes(headers, rows);
    const ext = format === 'xlsx' ? 'xls' : 'csv';
    const mime =
      format === 'xlsx'
        ? 'application/vnd.ms-excel;charset=utf-8'
        : 'text/csv;charset=utf-8';
    downloadBlob(csv, `summary_report.${ext}`, mime);
  },
  async getBillingLogs() {
    const state = loadState();
    return state.billingLogs;
  },
  resetDemo() {
    const fresh = buildInitialState();
    saveState(fresh);
    return fresh;
  },
};
