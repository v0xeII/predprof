import { isDemo } from '../api/client';
import { ThemeButton } from './ThemeButton';
import { useState, useEffect, useRef } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutGrid,
  ScanLine,
  Gauge,
  History,
  Settings2,
  Bell,
  LogOut,
  ChevronDown,
  UserRoundCog,
  X,
} from 'lucide-react';
import { formatRuDate } from '../lib/utils';

const nav = [
  ['/', 'Обзор', LayoutGrid],
  ['/scan', 'Съёмка', ScanLine],
  ['/meters', 'Приборы', Gauge],
  ['/history', 'История', History],
  ['/admin', 'Управление', Settings2],
];

export function Brand() {
  return (
    <span className="brand" data-demo={isDemo}>
      <img src="/mark.svg" width="36" height="36" alt="" />
      Отсчёт
    </span>
  );
}

export function Layout({
  user,
  notifications,
  onMarkRead,
  onMarkAllRead,
  onSwitchRole,
  onLogout,
  children,
}) {
  const [menu, setMenu] = useState(null);
  const controls = useRef(null);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const admin = user.role === 'admin';
  const name = user.full_name || user.username;
  const unread = notifications.filter((n) => !n.is_read).length;
  const toggle = (key) => setMenu(menu === key ? null : key);

  useEffect(() => {
    setMenu(null);
    window.scrollTo(0, 0);
    document.title = (nav.find(([to]) => to === pathname)?.[1] || 'Обзор') + ' · Отсчёт';
  }, [pathname]);

  useEffect(() => {
    if (!menu) return;
    function close(e) {
      if (e.key === 'Escape') {
        controls.current?.querySelector('[aria-expanded="true"]')?.focus();
        setMenu(null);
      } else if (e.type !== 'keydown' && !controls.current?.contains(e.target)) setMenu(null);
    }
    document.addEventListener('keydown', close);
    document.addEventListener('pointerdown', close);
    document.addEventListener('focusin', close);
    return () => {
      document.removeEventListener('keydown', close);
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('focusin', close);
    };
  }, [menu]);

  return (
    <>
      <header className="top">
        <div className="wrap header-inner">
          <Link to="/">
            <Brand />
          </Link>
          <nav className="tabs" aria-label="Основные разделы">
            {nav
              .filter(([to]) => to !== '/admin' || admin)
              .map(([to, label, Icon]) => (
                <NavLink key={to} to={to} end>
                  <Icon size={19} />
                  {label}
                </NavLink>
              ))}
          </nav>
          <div className="account" ref={controls}>
            <ThemeButton/>
            <button
              className="bell"
              aria-label={`Уведомления, непрочитанных ${unread}`}
              aria-expanded={menu === 'alerts'}
              onClick={() => toggle('alerts')}
            >
              <Bell size={21} />
              {unread > 0 && <i />}
            </button>
            <button
              className="profile"
              aria-label="Профиль"
              aria-expanded={menu === 'profile'}
              onClick={() => toggle('profile')}
            >
              <span className="avatar">
                {name
                  .trim()
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((p) => p[0])
                  .join('')}
              </span>
              <span className="identity">
                {name}
                <small>{admin ? 'Администратор' : 'Обходчик'}{isDemo && ' · Демо'}</small>
              </span>
              <ChevronDown size={16} />
            </button>
            {menu === 'profile' && (
              <section className="popover">
                <div className="pop-title">
                  {name}
                  <small>{admin ? 'Администратор' : 'Обходчик'}{isDemo && ' · Демо'}</small>
                </div>
                {onSwitchRole && <button
                  onClick={() => {
                    setMenu(null);
                    onSwitchRole(admin ? 'user' : 'admin');
                  }}
                >
                  <UserRoundCog size={18} />
                  {admin ? 'Войти как обходчик' : 'Войти как администратор'}
                </button>}
                <button onClick={onLogout}>
                  <LogOut size={18} />
                  Выйти
                </button>
              </section>
            )}
            {menu === 'alerts' && (
              <section className="popover alerts">
                <div className="pop-title">
                  Уведомления{' '}
                  <button aria-label="Закрыть" onClick={() => setMenu(null)}>
                    <X size={18} />
                  </button>
                </div>
                {!notifications.length && <p className="p-4">Уведомлений пока нет</p>}
                {notifications.map((n) => (
                  <button
                    key={n.id}
                    className={n.is_read ? 'read' : ''}
                    onClick={() => {
                      onMarkRead(n.id);
                      setMenu(null);
                      if (n.meter_id) {
                        const params = new URLSearchParams({ meterId: n.meter_id });
                        if (n.reading_id) params.set('readingId', n.reading_id);
                        navigate('/history?' + params);
                      }
                    }}
                  >
                    <span>
                      <b>{n.title}</b>
                      <small><span className="sr-only">Получено </span>{formatRuDate(n.created_at)}</small>
                    </span>
                    {n.message}
                  </button>
                ))}
                {unread > 0 && (
                  <button className="link" onClick={onMarkAllRead}>
                    Отметить все как прочитанные
                  </button>
                )}
              </section>
            )}
          </div>
        </div>
      </header>
      <main className="wrap workspace">{children}</main>
    </>
  );
}
