// Провайдер выбирается в vite.config.js до сборки. Сбой HTTP никогда не открывает демо.
export { isDemo, authApi, metersApi, readingsApi, adminApi, notificationsApi } from '#meter-api';
