import { Eye, EyeOff } from 'lucide-react';
import { ThemeButton } from '../components/ThemeButton';
import { useState } from 'react';
import { Brand } from '../components/Layout';
import { authApi, isDemo } from '../api/client';
import { Button } from '../components/ui/Button';

export default function LoginPage({ onAuthenticated }) {
  const [tab, setTab] = useState('login');
  const [showPassword, setShowPassword] = useState(false);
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
    if (loading) return;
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

  const login = tab === 'login';
  function switchTab() {
    setError('');
    setShowPassword(false);
    setForm({ username: '', password: '', email: '', full_name: '' });
    setTab(login ? 'register' : 'login');
  }

  return (
    <main className="login">
      <ThemeButton />
      <section className="login-cover" aria-label="Отсчёт">
        <Brand />
        <div className="login-intro">
          <h1>Учёт воды и&nbsp;электроэнергии</h1>
          <p>Сфотографируйте счётчик, сверьте цифры и&nbsp;сохраните показания в&nbsp;журнале.</p>
        </div>
      </section>
      <section className="login-layout">
        <div className="sheet">
          <h2>{login ? 'Вход в журнал' : 'Регистрация'}</h2>
          <p className="auth-switch">
            {login ? 'Нет аккаунта?' : 'Уже есть аккаунт?'}{' '}
            <button type="button" className="link" onClick={switchTab} disabled={loading}>
              {login ? 'Регистрация' : 'Вход'}
            </button>
          </p>
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="notice" role="alert">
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
                placeholder={login ? 'Введите логин' : 'Например, inspector'}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                minLength={tab === 'register' ? 3 : 1}
                aria-describedby={login ? undefined : 'username-hint'}
                maxLength={tab === 'register' ? 64 : 160}
                autoComplete="username"
              />
              {!login && <small id="username-hint">От 3 до 64 символов</small>}
            </div>

            {tab === 'register' && (
              <>
                <div className="space-y-1.5">
                  <label htmlFor="auth-fullname" className="block text-[13px] font-medium text-ink">
                    ФИО
                  </label>
                  <input
                    id="auth-fullname"
                    minLength={2}
                    maxLength={160}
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
                    placeholder="ivan@example.org"
                    maxLength={160}
                    autoComplete="email"
                  />
                </div>
              </>
            )}

            <div className="space-y-1.5">
              <label htmlFor="auth-password" className="block text-[13px] font-medium text-ink">
                Пароль
              </label>
              <div className="password-field">
                <input
                  id="auth-password"
                  minLength={tab === 'register' ? 6 : 1}
                  aria-describedby={login ? undefined : 'password-hint'}
                  maxLength={128}
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={form.password}
                  onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                  className="ui-input"
                  placeholder="Введите пароль"
                  autoComplete={login ? 'current-password' : 'new-password'}
                />
                <button
                  type="button"
                  aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                  onClick={() => setShowPassword((value) => !value)}
                >
                  {showPassword ? <EyeOff size={19} /> : <Eye size={19} />}
                </button>
              </div>
              {!login && <small id="password-hint">От 6 до 128 символов</small>}
            </div>

            <Button type="submit" variant="primary" size="lg" disabled={loading} className="w-full">
              {loading ? 'Подождите…' : login ? 'Войти' : 'Создать аккаунт'}
            </Button>
          </form>

          {isDemo && (
            <div className="border-t border-border pt-4 mt-6 space-y-2.5">
              <div className="text-[12px] text-muted text-center">
                Демо сохраняет данные в браузере. Используйте вымышленные данные.
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button size="sm" variant="secondary" onClick={() => handleQuickDemo('user')}>
                  Обходчик
                </Button>
                <Button size="sm" variant="secondary" onClick={() => handleQuickDemo('admin')}>
                  Администратор
                </Button>
              </div>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
