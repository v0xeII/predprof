import {
  DEMO_BILLING_LOGS,
  DEMO_METERS,
  DEMO_READINGS,
  DEMO_SETTINGS,
  DEMO_USERS,
} from './mockData';

import { readingDay, oldestFirst, newestFirst } from '../lib/utils';
import { download, makeReport } from '../lib/export';

const STORAGE_KEY = 'schetchik_oc_demo_v1';

function computeAnomalies(readings, settings) {
  const byMeter = new Map();
  const sorted = [...readings].sort(oldestFirst);
  const anomalies = [];
  let nextId = 1;

  for (const r of sorted) {
    const prevList = byMeter.get(r.meter_id) || [];
    if (prevList.length > 0) {
      const prev = prevList[prevList.length - 1];
      const delta = Number((r.final_value - prev.final_value).toFixed(4));
      r.consumption_delta = delta < 0 ? null : delta;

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
        (Date.parse(readingDay(r.reading_date)) - Date.parse(readingDay(prev.reading_date))) / 86400000;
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
          anomaly_type: 'period_too_long',
          severity: 'warning',
          message: `Пропуск периода: ${Math.round(intervalDays)} дн. (максимум ${settings.max_interval_days} дн.)`,
          details_json: JSON.stringify({ interval_days: Math.round(intervalDays) }),
          is_resolved: false,
          created_at: r.created_at,
        });
      }

      const prevDelta = prev.consumption_delta;
      if (prevDelta > 0 && delta >= 0) {
        const previous = Math.round(prevDelta * 10000);
        const change = Math.round(delta * 10000) - previous;
        const growthPct = (100 * change) / previous;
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
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) {
    const initial = buildInitialState();
    saveState(initial);
    return initial;
  }
  const state = JSON.parse(raw);
  if (!state.version) {
    recalcAnomalies(state);
    saveState(state);
  }
  return state;
}

function saveState(state) {
  state.version = 2;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    throw new Error('Не удалось записать данные в браузер. Проверьте свободное место и разрешения.');
  }
}

function requireUser(state, admin = false) {
  const user = getCurrentUser(state);
  if (!user || user.is_blocked) throw Object.assign(new Error('Требуется авторизация'), {status: 401});
  if (admin && user.role !== 'admin') throw new Error('Недостаточно прав');
  return user;
}

function visibleMeters(state) {
  const user = requireUser(state);
  return state.meters.filter(m => user.role === 'admin' || user.id === m.user_id);
}

function requireMeter(state, id, allowArchived = false) {
  const meter = visibleMeters(state).find(m => m.id === Number(id));
  if (!meter || (!allowArchived && meter.archived_at)) throw new Error('Прибор не найден');
  return meter;
}

function enrichMeters(state) {
  return state.meters.map((m) => {
    const mReadings = state.readings
      .filter((r) => r.meter_id === m.id)
      .sort(oldestFirst);
    const latest = mReadings[mReadings.length - 1] || null;
    const owner = state.users.find((u) => u.id === m.user_id);
    const anomaliesCount = state.anomalies.filter((a) => a.meter_id === m.id).length;
    return {
      ...m,
      owner_name: owner?.full_name || '—',
      readings_count: mReadings.length,
      latest_reading_id: latest?.id ?? null,
      latest_value: latest ? latest.final_value : null,
      latest_date: latest ? latest.reading_date : null,
      anomalies_count: anomaliesCount,
    };
  });
}

function enrichReadings(state, meterId = null) {
  return state.readings
    .filter((r) => meterId == null || r.meter_id === Number(meterId))
    .sort(newestFirst)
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

function reportRows(state, meterId = null) {
  const meters = new Map(enrichMeters(state).map(m => [m.id, m]));
  return enrichReadings(state, meterId).map(r => ({
    ...meters.get(r.meter_id),
    ...r,
    reading_id: r.id,
    anomalies: r.anomalies.map(a => a.message),
  }));
}

function getCurrentUser(state) {
  if (!state.currentUserId) return null;
  return state.users.find((u) => u.id === state.currentUserId) || null;
}

// Only for local demo accounts. HTTP mode delegates authentication to the server.
async function demoVerifier(password, salt) {
  if (!crypto.subtle) throw new Error('Для регистрации и входа используйте HTTPS или localhost.');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2', salt: new Uint8Array(salt), iterations: 600000, hash: 'SHA-256',
  }, key, 256);
  return btoa(String.fromCharCode(...new Uint8Array(bits)));
}

export const authApi = {
  async me() {
    const state = loadState();
    return requireUser(state);
  },
  async login({ username, password }) {
    const state = loadState();
    const found = state.users.find(
      (u) => u.username.toLowerCase() === String(username).trim().toLowerCase(),
    );
    if (!found) throw new Error('Пользователь не найден');
    if (found.is_blocked) throw new Error('Аккаунт заблокирован администратором');
    const credential = state.credentials?.[found.id];
    const valid = credential
      ? await demoVerifier(password, credential.salt) === credential.verifier
      : password === 'demo';
    if (!valid) throw new Error('Неверный логин или пароль');
    const fresh = loadState();
    fresh.currentUserId = found.id;
    requireUser(fresh);
    saveState(fresh);
    return found;
  },
  async register({ username, email, full_name, password }) {
    username = username.trim();
    email = email.trim();
    full_name = full_name.trim();
    if (!/^[a-zA-Z0-9._-]{3,64}$/.test(username)) throw new Error('Проверьте логин. Используйте от 3 до 64 латинских букв, цифры, точку, дефис или подчёркивание.');
    if (full_name.length < 2) throw new Error('Введите имя');
    if (!password || password.length < 6) throw new Error('Пароль должен быть не короче 6 символов');
    const salt = [...crypto.getRandomValues(new Uint8Array(16))];
    const verifier = await demoVerifier(password, salt);
    const state = loadState();
    if (state.users.some(u => u.username.toLowerCase() === username.toLowerCase())) throw new Error('Логин уже занят');
    if (state.users.some(u => u.email.toLowerCase() === email.toLowerCase())) throw new Error('Почта уже занята');
    const newUser = {
      id: Math.max(0, ...state.users.map((u) => u.id)) + 1,
      username,
      email,
      full_name,
      role: 'user',
      is_blocked: false,
      created_at: new Date().toISOString(),
    };
    state.credentials ??= {};
    state.credentials[newUser.id] = { salt, verifier };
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
    const target = state.users.find((u) => u.role === role && !u.is_blocked);
    if (!target) throw new Error('Нет доступных пользователей с этой ролью');
    state.currentUserId = target.id;
    saveState(state);
    return target;
  },
};

export const metersApi = {
  async list({ archived = false } = {}) {
    const state = loadState();
    const ids = new Set(visibleMeters(state).map(m => m.id));
    return enrichMeters(state).filter(m => ids.has(m.id) && Boolean(m.archived_at) === archived);
  },
  async get(id) {
    const state = loadState();
    const meter = requireMeter(state, id, true);
    return enrichMeters(state).find(m => m.id === meter.id);
  },
  async create(payload) {
    const state = loadState();
    const user = requireUser(state);
    if (state.meters.some((m) => m.serial_number.toLowerCase() === payload.serial_number.trim().toLowerCase())) {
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
    const meter = requireMeter(state, id);
    if (state.readings.some(r => r.meter_id === meter.id) &&
        Object.keys(payload).some(k => k !== 'location' && payload[k] !== meter[k])) {
      throw new Error('У прибора с историей можно изменить только адрес.');
    }
    const idx = state.meters.findIndex((m) => m.id === Number(id));
    if (idx === -1) throw new Error('Прибор не найден');
    if (
      payload.serial_number &&
      state.meters.some((m) => m.id !== Number(id) && m.serial_number.toLowerCase() === payload.serial_number.trim().toLowerCase())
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
    const meter = requireMeter(state, id);
    const archived = state.readings.some(r => r.meter_id === meter.id);
    if (archived) meter.archived_at = new Date().toISOString();
    else state.meters = state.meters.filter(m => m.id !== meter.id);
    saveState(state);
    return { ok: true, archived };
  },
};

export const readingsApi = {
  async listAll() {
    const state = loadState();
    const ids = new Set(visibleMeters(state).filter(m => !m.archived_at).map(m => m.id));
    return enrichReadings(state).filter(r => ids.has(r.meter_id));
  },
  async listForMeter(meterId) {
    const state = loadState();
    requireMeter(state, meterId, true);
    return enrichReadings(state, meterId);
  },
  async recognize(meterId, files, simulation = 'ok') {
    const state = loadState();
    const meter = requireMeter(state, meterId);

    const mReadings = state.readings
      .filter((r) => r.meter_id === meter.id)
      .sort(oldestFirst);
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
    const meter = requireMeter(state, payload.meter_id);

    if (payload.request_id) {
      const saved = state.readings.find(r => r.user_id === user.id && r.request_id === payload.request_id);
      if (saved) {
        if (saved.request_body !== JSON.stringify(payload)) throw new Error('Запрос уже использован для другой записи.');
        return enrichReadings(state, meter.id).find(r => r.id === saved.id);
      }
    }
    const last = state.readings.filter(r => r.meter_id === meter.id).sort(newestFirst)[0];
    if ('previous_reading_id' in payload && payload.previous_reading_id !== (last?.id ?? null)) {
      throw Object.assign(new Error('У прибора новое показание. Сверьте значение ещё раз.'), {code: 'stale_previous'});
    }
    if (last && readingDay(payload.reading_date) < readingDay(last.reading_date)) {
      throw new Error('Дата не может быть раньше последнего замера.');
    }
    if (last && payload.final_value < last.final_value && !payload.allow_decrease) {
      throw new Error(
        `Показание (${payload.final_value}) меньше предыдущего (${last.final_value}). Исправьте значение или отметьте замену прибора.`,
      );
    }

    if (last && payload.final_value < last.final_value && !payload.manual_comment?.trim()) {
      throw new Error('Укажите причину сброса шкалы.');
    }
    const newReading = {
      request_id: payload.request_id,
      request_body: payload.request_id ? JSON.stringify(payload) : undefined,
      id: Math.max(0, ...state.readings.map((r) => r.id)) + 1,
      meter_id: meter.id,
      user_id: user?.id || 1,
      reading_date: payload.reading_date || new Date().toISOString(),
      recognized_value: payload.recognized_value ?? null,
      final_value: Number(payload.final_value),
      consumption_delta: null,
      is_manual_override: payload.recognized_value == null || payload.recognized_value !== payload.final_value,
      allow_decrease: Boolean(payload.allow_decrease),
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
    const meter = requireMeter(state, reading.meter_id);
    if (reading.billing_status === 'sent') return state.billingLogs.find(l => l.reading_id === reading.id);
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
    const meter = requireMeter(state, meterId, true);
    const blob = await makeReport(reportRows(state, meter.id), format);
    download(blob, `meter_${meter.serial_number}.${format}`);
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
    const user = requireUser(state);
    const n = state.notifications.find(x => x.id === Number(id) && (x.user_id === user.id || user.role === 'admin'));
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
    requireUser(state, true);
    return state.users.map((u) => ({
      ...u,
      meters_count: state.meters.filter((m) => !m.archived_at && m.user_id === u.id).length,
    }));
  },
  async updateUser(id, payload) {
    const state = loadState();
    requireUser(state, true);
    const user = state.users.find((u) => u.id === Number(id));
    if (!user) throw new Error('Пользователь не найден');
    if (user.role === 'admin' && !user.is_blocked &&
        (payload.role === 'user' || payload.is_blocked) &&
        !state.users.some(u => u.id !== user.id && u.role === 'admin' && !u.is_blocked)) {
      throw new Error('В системе должен остаться хотя бы один активный администратор.');
    }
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
    requireUser(state, true);
    if (!(payload.max_growth_percent > 0 && payload.max_growth_percent <= 1000) ||
        !Number.isInteger(payload.min_interval_days) || !Number.isInteger(payload.max_interval_days) ||
        payload.min_interval_days < 1 || payload.max_interval_days > 365) {
      throw new Error('Проверьте пороги роста и интервала.');
    }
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
    requireUser(state, true);
    const allMeters = enrichMeters(state);
    const enriched = enrichReadings(state);
    return {
      total_meters: allMeters.length,
      total_readings: enriched.length,
      total_anomalies: state.anomalies.length,
      manual_overrides: enriched.filter((r) => r.is_manual_override).length,
      billing_sent: enriched.filter((r) => r.billing_status === 'sent').length,
      rows: reportRows(state),
    };
  },
  async exportSummary(format = 'csv') {
    const report = await this.getSummaryReport();
    download(await makeReport(report.rows, format), `summary_report.${format}`);
  },
  async getBillingLogs() {
    const state = loadState();
    requireUser(state, true);
    return state.billingLogs;
  },
  resetDemo() {
    const fresh = buildInitialState();
    saveState(fresh);
    return fresh;
  },
};
