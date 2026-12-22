import { ThemeButton } from '../components/ThemeButton';
import { useState } from 'react';
import { Brand } from '../components/Layout';
import { toast } from 'sonner';
import { authApi, isDemo } from '../api/client';
import { Button } from '../components/ui/Button';

export default function LoginPage({ onAuthenticated }) {
  const [tab, setTab] = useState('login');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState({
    username: isDemo ? 'inspector' : '',
    email: '',
    full_name: '',
    password: isDemo ? 'demo' : '',
  });

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const user =
        tab === 'login'
          ? await authApi.login({ username: form.username, password: form.password })
          : await authApi.register({
              username: form.username,
              email: form.email,
              full_name: form.full_name,
              password: form.password,
            });
      toast.success(tab === 'login' ? 'Выполнен вход' : 'Аккаунт создан');
      onAuthenticated?.(user);
    } catch (err) {
      setError(err.message || 'Ошибка авторизации');
    } finally {
      setLoading(false);
    }
  }

  function handleQuickDemo(role) {
    try {
      onAuthenticated?.(authApi.switchDemoRole(role));
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <main className="login">
      <ThemeButton />
      <div className="login-layout">
        <div className="login-cover">
          <Brand />
          <h1>Учёт воды и электроэнергии</h1>
        </div>
        <div className="space-y-5 sheet">
          <div className="segments">
            <button
              type="button"
              onClick={() => {
                setTab('login');
                setError('');
              }}
              aria-pressed={tab === 'login'}
            >
              Вход
            </button>
            <button
              type="button"
              onClick={() => {
                if (tab === 'login') setForm({ username: '', password: '', email: '', full_name: '' });
                setTab('register');
                setError('');
              }}
              aria-pressed={tab === 'register'}
            >
              Регистрация
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="notice">
                {error}
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="auth-username" className="block text-[13px] font-medium text-ink">
                Логин
              </label>
              <input
                id="auth-username"
                required
                value={form.username}
                onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))}
                className="ui-input"
                placeholder="inspector"
                minLength={tab === 'register' ? 3 : 1}
                maxLength={tab === 'register' ? 64 : 160}
                autoComplete="username"
              />
            </div>

            {tab === 'register' && (
              <>
                <div className="space-y-1.5">
                  <label htmlFor="auth-fullname" className="block text-[13px] font-medium text-ink">
                    ФИО
                  </label>
                  <input
                    id="auth-fullname"
                    autoComplete="name"
                    required
                    value={form.full_name}
                    onChange={(e) => setForm((f) => ({ ...f, full_name: e.target.value }))}
                    className="ui-input"
                    placeholder="Иван Петров"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="auth-email" className="block text-[13px] font-medium text-ink">
                    Электронная почта
                  </label>
                  <input
                    id="auth-email"
                    type="email"
                    required
                    value={form.email}
                    onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                    className="ui-input"
                    placeholder="ivan@example.ru"
                    autoComplete="email"
                  />
                </div>
              </>
            )}

            <div className="space-y-1.5">
              <label htmlFor="auth-password" className="block text-[13px] font-medium text-ink">
                Пароль
              </label>
              <input
                id="auth-password"
                minLength={tab === 'register' ? 6 : 1}
                maxLength={128}
                type="password"
                required
                value={form.password}
                onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                className="ui-input"
                placeholder="Минимум 6 символов"
                autoComplete={tab === 'login' ? 'current-password' : 'new-password'}
              />
            </div>

            <Button type="submit" variant="primary" size="lg" disabled={loading} className="w-full">
              {tab === 'login' ? 'Войти' : 'Создать аккаунт'}
            </Button>
          </form>

          {isDemo && <div className="border-t border-border pt-4 space-y-2.5">
            <div className="text-[12px] text-muted text-center">Демо хранит данные в этом браузере. Используйте только тестовые данные.</div>
            <div className="grid grid-cols-2 gap-2">
              <Button size="sm" variant="secondary" onClick={() => handleQuickDemo('user')}>
                Обходчик
              </Button>
              <Button size="sm" variant="secondary" onClick={() => handleQuickDemo('admin')}>
                Администратор
              </Button>
            </div>
          </div>}
        </div>
      </div>
    </main>
  );
}
