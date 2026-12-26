import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster, toast } from 'sonner';
import { isDemo, authApi, metersApi, readingsApi, notificationsApi, adminApi } from './api/client';
import { Brand, Layout } from './components/Layout';
import { LoaderCircle, RefreshCw, WifiOff } from 'lucide-react';
import LoginPage from './pages/LoginPage';
import DashboardPage from './pages/DashboardPage';
import ScanPage from './pages/ScanPage';
import MetersPage from './pages/MetersPage';
import AdminPage from './pages/AdminPage';

const MeterHistoryPage = lazy(() => import('./pages/MeterHistoryPage'));

function AppShell() {
  const [user, setUser] = useState(null);
  const [booting, setBooting] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    function expire(event) {
      setUser(null);
      toast.error(event.detail);
    }
    window.addEventListener('session-expired', expire);
    return () => window.removeEventListener('session-expired', expire);
  }, []);

  useEffect(() => {
    if (!booting) return;
    let cancelled = false;
    authApi.me().then(me => {
      if (!cancelled) setUser(me);
    }).catch(err => {
      if (!cancelled && err.status !== 401 && err.code !== 'blocked') {
        setError('Не удалось проверить сессию. Проверьте соединение.');
      }
    }).finally(() => {
      if (!cancelled) setBooting(false);
    });
    return () => { cancelled = true; };
  }, [booting]);

  useEffect(() => {
    if (!user || isDemo) return;
    let active = true;
    async function checkAccess() {
      try {
        const account = await authApi.me();
        if (active && (account.id !== user.id || account.role !== user.role)) setUser(account);
      } catch (err) {
        if (active && (err.status === 401 || err.code === 'blocked')) setUser(null);
      }
    }
    window.addEventListener('focus', checkAccess);
    window.addEventListener('access-changed', checkAccess);
    return () => {
      active = false;
      window.removeEventListener('focus', checkAccess);
      window.removeEventListener('access-changed', checkAccess);
    };
  }, [user]);

  if (booting) return <Loading>Проверяем вход…</Loading>;
  if (error) return <LoadError standalone message={error} retry={() => { setError(''); setBooting(true); }} />;
  if (!user) return <LoginPage onAuthenticated={setUser} />;
  return <Workspace key={user.id + user.role} user={user} setUser={setUser} />;
}

function Loading({ children }) {
  return (
    <div className="connection-screen" role="status">
      <Brand />
      <p className="inline-flex items-center gap-2"><LoaderCircle size={17} className="animate-spin" />{children}</p>
    </div>
  );
}

function LoadError({ message, retry, standalone }) {
  return (
    <section className={standalone ? 'connection-screen' : 'connection-alert paper'}>
      {standalone && <Brand />}
      <WifiOff size={20} />
      <p role="alert">{message}</p>
      <button className="btn primary" onClick={retry}><RefreshCw size={17} />Повторить</button>
    </section>
  );
}

function Workspace({ user, setUser }) {
  const scanDraft = useRef(null);
  const generation = useRef(0);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notifications, setNotifications] = useState([]);

  const loadWorkspaceData = useCallback(async () => {
    const current = ++generation.current;
    try {
      const [meters, archive, readings, settings] = await Promise.all([
        metersApi.list(), metersApi.list({ archived: true }), readingsApi.listAll(), adminApi.getSettings(),
      ]);
      if (current !== generation.current) return;
      const selected = scanDraft.current?.meterId;
      if (selected && !meters.some(meter => meter.id === selected)) {
        scanDraft.current = null;
        toast.info('Прибор больше не доступен для ввода. Его черновик закрыт.');
      }
      setData({ meters, archive, readings, settings });
      setError('');
      notificationsApi.list()
        .then(list => { if (current === generation.current) setNotifications(list); })
        .catch(() => { if (current === generation.current) setNotifications([]); });
    } catch (err) {
      if (current === generation.current) setError('Не удалось обновить данные. Повторите загрузку.');
      throw err;
    }
  }, []);

  const retry = useCallback(() => loadWorkspaceData().catch(() => {}), [loadWorkspaceData]);
  useEffect(() => {
    retry();
    return () => { generation.current++; };
  }, [retry]);

  function handleSwitchRole(role) {
    try {
      setUser(authApi.switchDemoRole(role));
    } catch (err) {
      toast.error(err.message);
    }
  }

  async function handleLogout() {
    try {
      await authApi.logout();
      setUser(null);
    } catch {
      toast.error('Не удалось выйти. Повторите попытку.');
    }
  }

  async function markNotifications(id) {
    try {
      if (id == null) await notificationsApi.markAllRead();
      else await notificationsApi.markRead(id);
      setNotifications(await notificationsApi.list());
    } catch {
      toast.error('Не удалось обновить уведомления.');
    }
  }

  if (!data && !error) return <Loading>Загружаем приборы и показания…</Loading>;
  const { meters, archive, readings, settings } = data || {};
  return (
    <Layout
      key={user.id}
      user={user}
      notifications={notifications}
      onMarkRead={markNotifications}
      onMarkAllRead={() => markNotifications()}
      onSwitchRole={isDemo ? handleSwitchRole : undefined}
      onLogout={handleLogout}
    >
      {error && <LoadError message={error} retry={retry} />}
      {data && <Routes>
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
        <Route path="/meters" element={<MetersPage meters={meters} archive={archive} onDataChanged={retry} />} />
        <Route
          path="/history"
          element={
            <Suspense fallback={<p role="status">Загружаем историю…</p>}>
              <MeterHistoryPage
                meters={meters}
                archive={archive}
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
              <AdminPage user={user} setUser={setUser} onDataChanged={retry} />
            ) : (
              <Navigate to="/" replace />
            )
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>}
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
        offset={{ top: '88px' }}
        mobileOffset={{ top: 'calc(68px + env(safe-area-inset-top))' }}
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
