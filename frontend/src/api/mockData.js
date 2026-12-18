// Authentic synthetic demo dataset used when backend /api is unavailable.
// Persisted in localStorage so CRUD, manual overrides, anomaly recalculations,
// notifications, billing sync and user blocking all work interactively.

export const DEMO_USERS = [
  {
    id: 1,
    username: 'inspector',
    email: 'kovalev@uchastok4.local',
    full_name: 'Алексей Ковалёв',
    role: 'user',
    is_blocked: false,
    created_at: '2026-09-01T08:00:00Z',
  },
  {
    id: 2,
    username: 'admin',
    email: 'admin@uchastok4.local',
    full_name: 'Елена Соколова',
    role: 'admin',
    is_blocked: false,
    created_at: '2026-08-15T08:00:00Z',
  },
  {
    id: 3,
    username: 'morlova',
    email: 'orlova@uchastok4.local',
    full_name: 'Мария Орлова',
    role: 'user',
    is_blocked: false,
    created_at: '2026-09-12T09:30:00Z',
  },
];

export const DEMO_SETTINGS = {
  id: 1,
  max_growth_percent: 50,
  min_interval_days: 20,
  max_interval_days: 35,
  updated_at: '2026-12-01T10:00:00Z',
};

export const DEMO_METERS = [
  {
    id: 1,
    user_id: 1,
    owner_name: 'Алексей Ковалёв',
    meter_type: 'water',
    serial_number: '20481922',
    location: 'ул. Профсоюзная, 42, к. 1, кв. 18 (ГВС)',
    scale_digits: 5,
    decimal_digits: 3,
    display_mode: 'drum',
    created_at: '2026-07-01T09:00:00Z',
    updated_at: '2026-12-18T11:20:00Z',
  },
  {
    id: 2,
    user_id: 1,
    owner_name: 'Алексей Ковалёв',
    meter_type: 'electricity',
    serial_number: '44910284',
    location: 'ул. Вавилова, 17, кв. 54',
    scale_digits: 5,
    decimal_digits: 1,
    display_mode: 'drum',
    created_at: '2026-07-05T10:00:00Z',
    updated_at: '2026-12-17T14:10:00Z',
  },
  {
    id: 3,
    user_id: 1,
    owner_name: 'Алексей Ковалёв',
    meter_type: 'water',
    serial_number: '11840319',
    location: 'Нахимовский пр-т, 9, кв. 12 (ХВС)',
    scale_digits: 4,
    decimal_digits: 0,
    display_mode: 'multi_dial',
    created_at: '2026-07-10T11:00:00Z',
    updated_at: '2026-12-16T09:45:00Z',
  },
  {
    id: 4,
    user_id: 3,
    owner_name: 'Мария Орлова',
    meter_type: 'electricity',
    serial_number: '77219044',
    location: 'ул. Кедрова, 6, к. 2, щит 3',
    scale_digits: 6,
    decimal_digits: 1,
    display_mode: 'drum',
    created_at: '2026-07-14T12:00:00Z',
    updated_at: '2026-12-15T16:30:00Z',
  },
  {
    id: 5,
    user_id: 3,
    owner_name: 'Мария Орлова',
    meter_type: 'water',
    serial_number: '30955108',
    location: 'ул. Дмитрия Ульянова, 24, кв. 7 (ХВС)',
    scale_digits: 5,
    decimal_digits: 3,
    display_mode: 'drum',
    created_at: '2026-08-01T08:30:00Z',
    updated_at: '2026-12-14T12:00:00Z',
  },
];

export const DEMO_READINGS = [
  // Meter 1: water GVS — has consumption spike + manual override on Dec
  {
    id: 101, meter_id: 1, user_id: 1, reading_date: '2026-08-18T09:15:00Z',
    recognized_value: 104.22, final_value: 104.22, consumption_delta: null,
    is_manual_override: false, manual_comment: null, recognition_confidence: 0.96,
    billing_status: 'sent', created_at: '2026-08-18T09:16:00Z',
  },
  {
    id: 102, meter_id: 1, user_id: 1, reading_date: '2026-09-17T10:00:00Z',
    recognized_value: 112.42, final_value: 112.42, consumption_delta: 8.2,
    is_manual_override: false, manual_comment: null, recognition_confidence: 0.94,
    billing_status: 'sent', created_at: '2026-09-17T10:02:00Z',
  },
  {
    id: 103, meter_id: 1, user_id: 1, reading_date: '2026-10-17T11:10:00Z',
    recognized_value: 120.44, final_value: 120.44, consumption_delta: 8.02,
    is_manual_override: false, manual_comment: null, recognition_confidence: 0.92,
    billing_status: 'sent', created_at: '2026-10-17T11:12:00Z',
  },
  {
    id: 104, meter_id: 1, user_id: 1, reading_date: '2026-11-16T09:40:00Z',
    recognized_value: 128.63, final_value: 128.63, consumption_delta: 8.19,
    is_manual_override: false, manual_comment: null, recognition_confidence: 0.95,
    billing_status: 'sent', created_at: '2026-11-16T09:41:00Z',
  },
  {
    id: 105, meter_id: 1, user_id: 1, reading_date: '2026-12-18T11:20:00Z',
    recognized_value: 142.38, final_value: 142.88, consumption_delta: 14.25,
    is_manual_override: true, manual_comment: 'Блик на стекле над 6-м барабаном', recognition_confidence: 0.84,
    billing_status: 'pending', created_at: '2026-12-18T11:22:00Z',
  },

  // Meter 2: electricity drum — normal, Dec manual edit
  {
    id: 201, meter_id: 2, user_id: 1, reading_date: '2026-09-18T13:00:00Z',
    recognized_value: 4195.8, final_value: 4195.8, consumption_delta: null,
    is_manual_override: false, manual_comment: null, recognition_confidence: 0.93,
    billing_status: 'sent', created_at: '2026-09-18T13:02:00Z',
  },
  {
    id: 202, meter_id: 2, user_id: 1, reading_date: '2026-10-18T12:20:00Z',
    recognized_value: 4399.0, final_value: 4399.0, consumption_delta: 203.2,
    is_manual_override: false, manual_comment: null, recognition_confidence: 0.95,
    billing_status: 'sent', created_at: '2026-10-18T12:22:00Z',
  },
  {
    id: 203, meter_id: 2, user_id: 1, reading_date: '2026-11-17T14:00:00Z',
    recognized_value: 4598.2, final_value: 4598.2, consumption_delta: 199.2,
    is_manual_override: false, manual_comment: null, recognition_confidence: 0.97,
    billing_status: 'sent', created_at: '2026-11-17T14:01:00Z',
  },
  {
    id: 204, meter_id: 2, user_id: 1, reading_date: '2026-12-17T14:10:00Z',
    recognized_value: 4812.1, final_value: 4812.4, consumption_delta: 214.2,
    is_manual_override: true, manual_comment: 'Уточнена десятая доля', recognition_confidence: 0.87,
    billing_status: 'sent', created_at: '2026-12-17T14:12:00Z',
  },

  // Meter 3: multi-dial water HVS — clean
  {
    id: 301, meter_id: 3, user_id: 1, reading_date: '2026-09-16T08:40:00Z',
    recognized_value: 328, final_value: 328, consumption_delta: null,
    is_manual_override: false, manual_comment: null, recognition_confidence: 0.90,
    billing_status: 'sent', created_at: '2026-09-16T08:42:00Z',
  },
  {
    id: 302, meter_id: 3, user_id: 1, reading_date: '2026-10-16T09:10:00Z',
    recognized_value: 335, final_value: 335, consumption_delta: 7,
    is_manual_override: false, manual_comment: null, recognition_confidence: 0.92,
    billing_status: 'sent', created_at: '2026-10-16T09:11:00Z',
  },
  {
    id: 303, meter_id: 3, user_id: 1, reading_date: '2026-11-16T09:30:00Z',
    recognized_value: 341, final_value: 341, consumption_delta: 6,
    is_manual_override: false, manual_comment: null, recognition_confidence: 0.91,
    billing_status: 'sent', created_at: '2026-11-16T09:32:00Z',
  },
  {
    id: 304, meter_id: 3, user_id: 1, reading_date: '2026-12-16T09:45:00Z',
    recognized_value: 348, final_value: 348, consumption_delta: 7,
    is_manual_override: false, manual_comment: null, recognition_confidence: 0.93,
    billing_status: 'pending', created_at: '2026-12-16T09:47:00Z',
  },

  // Meter 4: electricity — period too long (44 days!)
  {
    id: 401, meter_id: 4, user_id: 3, reading_date: '2026-10-02T15:00:00Z',
    recognized_value: 12090.4, final_value: 12090.4, consumption_delta: null,
    is_manual_override: false, manual_comment: null, recognition_confidence: 0.96,
    billing_status: 'sent', created_at: '2026-10-02T15:02:00Z',
  },
  {
    id: 402, meter_id: 4, user_id: 3, reading_date: '2026-11-01T15:20:00Z',
    recognized_value: 12406.7, final_value: 12406.7, consumption_delta: 316.3,
    is_manual_override: false, manual_comment: null, recognition_confidence: 0.95,
    billing_status: 'sent', created_at: '2026-11-01T15:22:00Z',
  },
  {
    id: 403, meter_id: 4, user_id: 3, reading_date: '2026-12-15T16:30:00Z',
    recognized_value: 12804.7, final_value: 12804.7, consumption_delta: 398.0,
    is_manual_override: false, manual_comment: null, recognition_confidence: 0.96,
    billing_status: 'pending', created_at: '2026-12-15T16:32:00Z',
  },

  // Meter 5: water — clean
  {
    id: 501, meter_id: 5, user_id: 3, reading_date: '2026-11-15T11:30:00Z',
    recognized_value: 74.11, final_value: 74.11, consumption_delta: null,
    is_manual_override: false, manual_comment: null, recognition_confidence: 0.94,
    billing_status: 'sent', created_at: '2026-11-15T11:31:00Z',
  },
  {
    id: 502, meter_id: 5, user_id: 3, reading_date: '2026-12-14T12:00:00Z',
    recognized_value: 79.64, final_value: 79.64, consumption_delta: 5.53,
    is_manual_override: false, manual_comment: null, recognition_confidence: 0.95,
    billing_status: 'sent', created_at: '2026-12-14T12:01:00Z',
  },
];

export const DEMO_BILLING_LOGS = [
  {
    id: 1,
    reading_id: 104,
    target_url: 'http://127.0.0.1:8000/api/mock-billing/receive',
    status_code: 200,
    status: 'sent',
    response_text: '{"accepted":true,"receipt_id":"BILL-1-104"}',
    created_at: '2026-11-16T09:42:00Z',
  },
  {
    id: 2,
    reading_id: 204,
    target_url: 'http://127.0.0.1:8000/api/mock-billing/receive',
    status_code: 200,
    status: 'sent',
    response_text: '{"accepted":true,"receipt_id":"BILL-2-204"}',
    created_at: '2026-12-17T14:15:00Z',
  },
];
