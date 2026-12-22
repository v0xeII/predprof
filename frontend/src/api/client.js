import * as demo from './demo';
import * as http from './http';

// Until the server ships, local launches use the standalone demo.
export const isDemo = import.meta.env.VITE_DEMO !== 'false';
export const { authApi, metersApi, readingsApi, adminApi, notificationsApi } = isDemo ? demo : http;
