import { useState, useEffect } from 'react';
import { Sun, Moon } from 'lucide-react';

export function ThemeButton() {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark');
  useEffect(() => {
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    const sync = () => {
      let choice;
      try {
        choice = localStorage.getItem('theme');
      } catch {}
      setDark(choice ? choice === 'dark' : scheme.matches);
    };
    sync();
    scheme.addEventListener('change', sync);
    window.addEventListener('storage', sync);
    return () => {
      scheme.removeEventListener('change', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#182622' : '#ffffff');
  }, [dark]);
  const label = dark ? 'Светлая тема' : 'Тёмная тема';
  return (
    <button
      type="button"
      className="theme-toggle"
      title={label}
      aria-label={label}
      onClick={() => {
        try {
          localStorage.setItem('theme', dark ? 'light' : 'dark');
        } catch {}
        setDark(!dark);
      }}
    >
      {dark ? <Sun size={21} /> : <Moon size={20} />}
    </button>
  );
}
