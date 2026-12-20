# Контракт HTTP API

Рабочий проект для [фронтенда](FRONTEND.md) и [бэкенда](BACKEND.md). Обработчиков HTTP в репозитории пока нет. За основу взяты [схемы Pydantic](../backend/app/schemas.py) и методы [клиента демо](../frontend/src/api/client.js). При реализации сверять документ со схемой OpenAPI и контрактными тестами.

## Правила обмена

Префикс всех путей в таблицах равен `/api`. Для запросов с телом используется JSON UTF-8, кроме загрузки фото. Сессия передаётся в cookie `meter_session` с `HttpOnly`, `SameSite=Lax` и `Secure` на HTTPS. Изменяющие запросы с cookie проверяются по разрешённому Origin. В браузере использовать относительные пути и `credentials: 'same-origin'`.

ID сущностей в существующих таблицах целочисленные. `recognition_id` и `request_id` являются UUID-строками. Все метки времени передаются в ISO 8601 с зоной. Дату съёма передавать как `YYYY-MM-DDT12:00:00Z`, отображать календарный день в `Europe/Moscow`. Значения и расход передавать числом с точкой. Отсутствие результата обозначает `null`. Ноль всегда означает число.

В первой версии списки возвращают массивы без обёртки и без скрытого ограничения длины. Пустая выборка даёт `[]`. Для истории порядок `reading_date DESC, id DESC`. Перед введением пагинации согласовать отдельные агрегаты для обзора и графика. Файлы выгружаются целиком.

## Сессия и права

| Метод и путь | Вход | Успех |
| --- | --- | --- |
| `GET /health` | Без сессии | 200 `{"status":"ok"}` после проверки БД и доступности обязательных модулей, иначе 503 |
| `POST /auth/register` | `username, email, full_name, password` | 201 `UserOut` и cookie, роль `user` |
| `POST /auth/login` | `username, password` | 200 `UserOut` и cookie |
| `GET /auth/me` | Cookie | 200 `UserOut` |
| `POST /auth/logout` | Даже при истёкшей сессии | 204, удалить cookie, пустое тело |

`UserOut` содержит `id, username, email, full_name, role, is_blocked, created_at`. Регистрация принимает логин из 3…64 латинских букв, цифр, `.`, `_` или `-`, почту длиной 5…160, ФИО 2…160 и пароль 6…128 символов. Сервис проверяет формат почты. Пробелы по краям текстовых полей удаляются, пароль сохраняет введённые символы. Логин и адрес почты сравнивать без учёта регистра.

| Операция | Обходчик | Администратор |
| --- | --- | --- |
| Приборы, фото, история и экспорт прибора | Только свои | Все |
| Создание прибора | На себя | На себя, смена владельца вне первой версии |
| Съёмка и подтверждение | Для своих приборов | Для любого доступного прибора, автором остаётся текущий администратор |
| Чтение порогов | Да | Да |
| Изменение порогов, пользователи, сводка, журнал биллинга | Нет | Да |
| Уведомления | Только свои | Только адресованные этому администратору |

Все операции, кроме проверки готовности, входа, регистрации и выхода, требуют действующей сессии. Заблокированный аккаунт получает 403. Для чужого объекта возвращать тот же 404, что и для отсутствующего. Проверять доступ по связям в БД.

## Приборы

| Метод и путь | Метод фасада | Результат |
| --- | --- | --- |
| `GET /meters?archived=false` | `metersApi.list` | 200 `MeterOut[]`. `archived=true` возвращает архив |
| `GET /meters/{id}` | `metersApi.get` | 200 `MeterOut`, включая архивный прибор |
| `POST /meters` | `metersApi.create` | 201 `MeterOut` |
| `PATCH /meters/{id}` | `metersApi.update` | 200 `MeterOut`. Передавать изменяемые поля, хотя бы одно |
| `DELETE /meters/{id}` | `metersApi.remove` | 200 `{"ok":true,"archived":true}` при наличии истории, иначе `archived=false` |

Пример создания прибора

```json
{
  "meter_type": "water",
  "serial_number": "0020481922",
  "location": "Учебный дом, подъезд 2, ГВС",
  "scale_digits": 5,
  "decimal_digits": 3,
  "display_mode": "drum"
}
```

`meter_type` принимает `water` или `electricity`, `display_mode` принимает `drum` или `multi_dial`. Длина номера 1…80, места установки 1…255. Целых разрядов 2…10, дробных 0…4. В `MeterOut` добавляются `id, user_id, owner_name, readings_count, latest_value, latest_date, latest_reading_id, anomalies_count, archived_at, created_at, updated_at`. У нового прибора последние значение, дата и ID равны `null`. При наличии записей редактируется только место установки. Удаление подтверждается в UI с указанием фактического действия.

## Распознавание

`POST /recognitions` принимает `multipart/form-data` с полями `meter_id` и `file`. На один файл приходится один запрос. Для пачки клиент последовательно вызывает метод и связывает ответы с локальными ID снимков. Заголовок с границей multipart выставляет браузер. Лимит одного файла по умолчанию 15 МиБ. Сервер проверяет декодирование и соответствие формата JPEG, PNG, WebP или BMP.

Ответ 201 при успешном чтении

```json
{
  "recognition_id": "70306528-9a19-4b9b-a2e2-f38a17c9cb84",
  "meter_id": 7,
  "filename": "meter.jpg",
  "display_mode": "drum",
  "ok": true,
  "raw_digits": "00157827",
  "recognized_value": 157.827,
  "confidence": 0.86,
  "error": null,
  "expires_at": "2026-12-20T08:00:00Z"
}
```

Ответ 201 для валидного, но нечитаемого кадра

```json
{
  "recognition_id": "6332606d-bdcc-4c48-b103-d0644bb55be5",
  "meter_id": 7,
  "filename": "glare.jpg",
  "display_mode": "drum",
  "ok": false,
  "raw_digits": null,
  "recognized_value": null,
  "confidence": 0.32,
  "error": "Блик закрывает часть цифр. Переснимите шкалу или введите показание вручную.",
  "expires_at": "2026-12-20T08:00:00Z"
}
```

`confidence` находится в диапазоне 0…1 или равна `null`, если оценки нет. Для отказа при неоднозначном чтении допустимо сохранить сырую строку как диагностическое поле. Числовой результат остаётся `null`. Повреждённый файл, превышение лимита или недоступность сервиса дают ошибку HTTP без фиктивного результата.

## Подтверждение и история

`POST /readings` принимает данные формы. Пример для прибора 7 с предыдущей записью 30 от 18 ноября и значением 142,880

```json
{
  "request_id": "60487910-be92-41e5-bf71-d1a932001a3a",
  "meter_id": 7,
  "previous_reading_id": 30,
  "recognition_id": "70306528-9a19-4b9b-a2e2-f38a17c9cb84",
  "reading_date": "2026-12-19T12:00:00Z",
  "final_value": 158.1,
  "manual_comment": "Проверил последнюю группу цифр по фото",
  "allow_decrease": false
}
```

На первом замере `previous_reading_id=null`. Для ввода без снимка `recognition_id=null`. Для ручного ввода по нечитаемому фото сохранить ID отказа. Комментарий необязателен, до 500 символов. При подтверждённом сбросе шкалы он обязателен. Поля автора, пути, достоверность, исходное число, ручную правку и расход сервер определяет сам. Лишние поля запроса отклонять.

Пример ответа 201 при отсутствии аномалий

```json
{
  "id": 31,
  "meter_id": 7,
  "user_id": 3,
  "recognition_id": "70306528-9a19-4b9b-a2e2-f38a17c9cb84",
  "reading_date": "2026-12-19T12:00:00Z",
  "recognized_value": 157.827,
  "final_value": 158.1,
  "consumption_delta": 15.22,
  "is_manual_override": true,
  "manual_comment": "Проверил последнюю группу цифр по фото",
  "recognition_confidence": 0.86,
  "allow_decrease": false,
  "image_url": "/api/readings/31/image",
  "billing_status": "pending",
  "created_at": "2026-12-19T08:05:00Z",
  "anomalies": []
}
```

Повтор исходного запроса возвращает 200 и ту же запись. Повтор ключа с изменённым телом даёт 409 `request_conflict`. После сетевого таймаута повторять с тем же ключом и телом. После подтверждённой ошибки и изменения формы создавать новый ключ.

| Метод и путь | Результат |
| --- | --- |
| `GET /readings` | 200 `ReadingOut[]` для всех доступных активных приборов, используется в обзоре |
| `GET /meters/{id}/readings` | 200 `ReadingOut[]` одного прибора, в том числе архивного |
| `GET /readings/{id}/image` | 200 с MIME изображения, `Cache-Control: private, no-store`. При отсутствии снимка 404 и `image_url=null` в истории |
| `GET /meters/{id}/export?format=csv` | 200 файл истории, второй допустимый формат `xlsx` |

Каждая запись в `anomalies` содержит `id, reading_id, meter_id, anomaly_type, severity, message, details, is_resolved, created_at`. `details` является объектом. Типы и правила перечислены в [BE-05](BACKEND.md). Текст нужен для показа, числа и тип для логики интерфейса.

## Управление

| Метод и путь | Данные и результат |
| --- | --- |
| `GET /settings/anomalies` | 200 с `id, max_growth_percent, min_interval_days, max_interval_days, updated_at`. Доступен обеим ролям |
| `PUT /admin/settings/anomalies` | Три числовых порога. 200 с настройками после успешного пересчёта |
| `GET /admin/users` | 200 массив `UserOut` с полем `meters_count` активных приборов |
| `PATCH /admin/users/{id}` | `role` из `user/admin` и/или логическое `is_blocked`. 200 с обновлённым пользователем |
| `GET /admin/reports/summary` | 200 с полями `total_meters, total_readings, total_anomalies, manual_overrides, billing_sent, rows` |
| `GET /admin/reports/summary/export?format=xlsx` | 200 файл со всеми строками сводки, доступен также `csv` |

Сводка включает архивные приборы. `total_anomalies` считает метки. `rows` содержит одну строку на показание с полями `reading_id, reading_date, serial_number, location, meter_type, owner_name, recognized_value, final_value, consumption_delta, is_manual_override, manual_comment, anomalies, billing_status`. В сводке `anomalies` является массивом строк для отчёта. Поле `billing_sent` учитывает подтверждённые отправки.

## Дополнительные интеграции

Подключать по [BE-07](BACKEND.md). Если функции отключены в сборке, исключить их запросы из начальной загрузки.

| Метод и путь | Результат |
| --- | --- |
| `GET /notifications` | 200 массив `NotificationOut` с дополнительным `meter_id` для перехода в историю |
| `POST /notifications/{id}/read` | 200 обновлённое уведомление адресата |
| `POST /notifications/read-all` | 200 `{"ok":true}` для текущего пользователя |
| `POST /readings/{id}/billing` | 200 при подтверждении, 502 при ошибке приёмника. Режим `mock` или `external` явно указан |
| `GET /admin/billing-logs` | 200 массив попыток с `id, reading_id, mode, status, status_code, response_text, created_at`, новые первыми |

## Ошибки

Сервер приводит исключения FastAPI, Pydantic и собственные ошибки к общей форме. Фронтенд принимает решение по `error.code`. `fields` и `context` по умолчанию пустые объекты.

```json
{
  "error": {
    "code": "stale_previous",
    "message": "У прибора появилось новое показание. Сверьте расход ещё раз.",
    "fields": {},
    "context": {"previous_reading_id": 31, "previous_value": 158.1}
  }
}
```

| HTTP | Коды | Реакция |
| --- | --- | --- |
| 401 | `invalid_credentials`, `unauthenticated` | Ошибка формы входа или возврат на вход при истечении сессии |
| 403 | `blocked`, `forbidden` | Сообщить о блокировке либо закрыть недоступное действие |
| 404 | `not_found` | Предложить выбрать доступный прибор, исключить автоматическую подмену |
| 409 | `duplicate_serial`, `duplicate_account`, `last_admin`, `meter_locked` | Исправить конфликтующее поле или объяснить ограничение |
| 409 | `stale_previous`, `decrease_confirmation_required`, `date_before_latest` | Оставить черновик, показать актуальную базу сравнения и запросить проверку |
| 409 | `request_conflict`, `recognition_used`, `scale_changed` | Сверить историю, при необходимости распознать заново |
| 410 | `recognition_expired` | Повторить обработку локального файла |
| 413, 415, 422 | `file_too_large`, `unsupported_image`, `validation_error` | Показать ошибку файла или поля |
| 500, 502, 503 | `internal_error`, `billing_failed`, `service_unavailable` | Предложить повтор. При отказе OCR дать ручной ввод |

## Изменения относительно текущих схем

- Разделить входной `ReadingCreate` и публичный `ReadingOut`. Вход заменить на поля из примера. В ответе заменить дисковые пути на `image_url`.
- Расширить `RecognitionItemResult` идентификатором, прибором и сроком действия. Для результата без числа всегда возвращать `recognized_value=null`.
- Добавить `latest_reading_id` и `archived_at` в `MeterOut`, `meter_id` в `NotificationOut`. В `AnomalyOut` преобразовать `details_json` в объект `details`.
- Реализовать явные схемы сводки и ошибок. Методы существующего JS-фасада адаптировать в одном месте, включая переименование `adminApi.getSettings` для общего чтения порогов.
