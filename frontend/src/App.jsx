import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster, toast } from 'sonner';
import { authApi, metersApi, readingsApi, notificationsApi, adminApi } from './api/client';
import { Layout } from './components/Layout';
import LoginPage from './pages/LoginPage';
import DashboardPage from './pages/DashboardPage';
import ScanPage from './pages/ScanPage';
import MetersPage from './pages/MetersPage';
import AdminPage from './pages/AdminPage';

const MeterHistoryPage = lazy(() => import('./pages/MeterHistoryPage'));

function AppShell() {
  const scanDraft = useRef(null);
  const [user, setUser] = useState(null);
  const [booting, setBooting] = useState(true);
  const [meters, setMeters] = useState([]);
  const [readings, setReadings] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [settings, setSettings] = useState(null);

  const loadWorkspaceData = useCallback(async () => {
    const [m, r, n, s] = await Promise.all([
      metersApi.list(),
      readingsApi.listAll(),
      notificationsApi.list(),
      adminApi.getSettings(),
    ]);
    setMeters(m);
    setReadings(r);
    setNotifications(n);
    setSettings(s);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const me = await authApi.me();
        if (!cancelled) {
          setUser(me);
          await loadWorkspaceData();
        }
      } catch {
        if (!cancelled) setUser(null);
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadWorkspaceData]);

  async function handleAuthenticated(nextUser) {
    setUser(nextUser);
    await loadWorkspaceData();
  }

  async function handleSwitchRole(role) {
    scanDraft.current = null;
    const nextUser = authApi.switchDemoRole(role);
    setUser(nextUser);
    await loadWorkspaceData();
    toast.success(role === 'admin' ? 'Вы вошли как администратор' : 'Вы вошли как обходчик');
  }

  async function handleLogout() {
    scanDraft.current = null;
    await authApi.logout();
    setUser(null);
    toast.success('Выход выполнен');
  }

  async function handleMarkRead(id) {
    await notificationsApi.markRead(id);
    setNotifications(await notificationsApi.list());
  }

  async function handleMarkAllRead() {
    await notificationsApi.markAllRead();
    setNotifications(await notificationsApi.list());
  }

  if (booting) {
    return (
      <div className="min-h-screen grid place-items-center bg-surface text-muted text-sm">Загрузка…</div>
    );
  }

  if (!user) {
    return <LoginPage onAuthenticated={handleAuthenticated} />;
  }

  return (
    <Layout
      key={user.id}
      user={user}
      notifications={notifications}
      onMarkRead={handleMarkRead}
      onMarkAllRead={handleMarkAllRead}
      onSwitchRole={handleSwitchRole}
      onLogout={handleLogout}
    >
      <Routes>
        <Route
          path="/"
          element={
            <DashboardPage
              draft={scanDraft}
              meters={meters}
              readings={readings}
              settings={settings}
              user={user}
            />
          }
        />
        <Route
          path="/scan"
          element={
            <ScanPage
              draft={scanDraft}
              meters={meters}
              readings={readings}
              onDataChanged={loadWorkspaceData}
            />
          }
        />
        <Route path="/meters" element={<MetersPage meters={meters} onDataChanged={loadWorkspaceData} />} />
        <Route
          path="/history"
          element={
            <Suspense fallback={<p role="status">Загружаем историю…</p>}>
              <MeterHistoryPage
                meters={meters}
                readings={readings}
                settings={settings}
                onDataChanged={loadWorkspaceData}
              />
            </Suspense>
          }
        />
        <Route
          path="/admin"
          element={
            user.role === 'admin' ? (
              <AdminPage onDataChanged={loadWorkspaceData} />
            ) : (
              <Navigate to="/" replace />
            )
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppShell />
      <Toaster
        position="top-center"
        duration={2600}
        mobileOffset={{ top: 'calc(12px + env(safe-area-inset-top))' }}
        toastOptions={{
          style: {
            background: '#202937',
            color: 'white',
            border: '1px solid #27292D',
            borderRadius: '8px',
            fontFamily: 'var(--font-sans)',
            fontSize: '13px',
          },
        }}
      />
    </BrowserRouter>
  );
}
