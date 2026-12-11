import { Link, useLocation } from 'react-router-dom';
import { BookMarked, Headphones, LogIn, LogOut, Moon, Search, Settings, Sparkles, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AuthUser } from '../lib/api';

interface NavbarProps {
  vocabCount?: number;
  reviewCount?: number;
  user?: AuthUser | null;
  onOpenAuth?: () => void;
  onLogout?: () => void;
  onOpenSettings?: () => void;
}

export function Navbar({ vocabCount, reviewCount, user, onOpenAuth, onLogout, onOpenSettings }: NavbarProps) {
  const { pathname } = useLocation();
  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem('echoline_theme');
    if (saved) return saved === 'dark';
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('echoline_theme', dark ? 'dark' : 'light');
  }, [dark]);

  return (
    <header className="sticky top-0 z-30 border-b border-neutral-200/80 dark:border-neutral-800/80 bg-white/80 dark:bg-neutral-950/80 backdrop-blur-md">
      <div className="max-w-6xl mx-auto px-3 sm:px-4 h-14 flex items-center justify-between gap-2 sm:gap-3">
        <Link to="/" className="flex items-center gap-2 sm:gap-2.5 group shrink-0">
          <span className="w-8 h-8 rounded-lg bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 flex items-center justify-center transition-transform group-hover:scale-105">
            <Headphones className="w-4 h-4" />
          </span>
          <span className="hidden sm:inline font-semibold tracking-tight text-base">EchoLine</span>
        </Link>

        <nav className="flex items-center gap-1 sm:gap-1.5">
          <Link
            to="/"
            className={`px-2.5 sm:px-3 py-2 sm:py-1.5 rounded-lg text-xs sm:text-sm font-medium whitespace-nowrap transition-colors ${
              pathname === '/'
                ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
                : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800'
            }`}
          >
            Thư viện
          </Link>

          <Link
            to="/lookup"
            aria-label="Tra cứu"
            className={`px-2.5 sm:px-3 py-2 sm:py-1.5 rounded-lg text-sm font-medium flex items-center gap-1.5 transition-colors ${
              pathname === '/lookup'
                ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
                : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800'
            }`}
          >
            <Search className="w-4 h-4" />
            <span className="hidden sm:inline">Tra cứu</span>
          </Link>

          <Link
            to="/reading"
            className={`px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1.5 ${
              pathname === '/reading'
                ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
                : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800'
            }`}
          >
            <span className="hidden sm:inline">Đọc hiểu</span>
          </Link>

          <Link
            to="/vocab"
            aria-label="Sổ từ vựng"
            className={`px-2.5 sm:px-3 py-2 sm:py-1.5 rounded-lg text-sm font-medium flex items-center gap-1.5 transition-colors ${
              pathname === '/vocab'
                ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
                : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800'
            }`}
          >
            <BookMarked className="w-4 h-4" />
            <span className="hidden sm:inline">Sổ từ vựng</span>
            {typeof vocabCount === 'number' && vocabCount > 0 && (
              <span className="text-[11px] sm:text-xs px-1.5 py-0.5 rounded-full bg-neutral-200 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 tabular-nums">
                {vocabCount}
              </span>
            )}
          </Link>

          <Link
            to="/review"
            aria-label="Ôn tập ngay"
            className={`px-2.5 sm:px-3 py-2 sm:py-1.5 rounded-lg text-sm font-medium flex items-center gap-1.5 transition-colors ${
              pathname === '/review'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/70'
            }`}
          >
            <Sparkles className="w-4 h-4" />
            <span className="hidden sm:inline">Ôn tập ngay</span>
            {typeof reviewCount === 'number' && reviewCount > 0 && (
              <span
                className={`text-[11px] sm:text-xs px-1.5 py-0.5 rounded-full tabular-nums font-semibold ${
                  pathname === '/review'
                    ? 'bg-white/20 text-white'
                    : 'bg-indigo-600 text-white dark:bg-indigo-500'
                }`}
              >
                {reviewCount}
              </span>
            )}
          </Link>

          {user ? (
            <button
              type="button"
              onClick={onLogout}
              title={`Đang đăng nhập: ${user.username} (Bấm để đăng xuất)`}
              className="ml-1 px-2.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center gap-1.5"
            >
              <span className="max-w-[90px] truncate hidden md:inline">{user.username}</span>
              <LogOut className="w-3.5 h-3.5" />
            </button>
          ) : (
            onOpenAuth && (
              <button
                type="button"
                onClick={onOpenAuth}
                className="ml-1 px-3 py-1.5 rounded-lg bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 text-xs font-medium flex items-center gap-1.5 hover:opacity-90"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Đăng nhập</span>
              </button>
            )
          )}

          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="Cài đặt"
              title="Cài đặt Gemini API Key"
              className="p-2 rounded-lg text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
            >
              <Settings className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            aria-label={dark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}
            className="ml-0.5 p-2 rounded-lg text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
          >
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </nav>
      </div>
    </header>
  );
}
