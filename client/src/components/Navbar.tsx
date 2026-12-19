import { Link, useLocation } from 'react-router-dom';
import {
  BookMarked,
  BookOpenText,
  Headphones,
  Library,
  LogIn,
  LogOut,
  Moon,
  Search,
  Settings,
  Sparkles,
  Sun,
} from 'lucide-react';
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

const NAV_ITEMS = [
  { to: '/', label: 'Thư viện', mobileLabel: 'Thư viện', icon: Library },
  { to: '/lookup', label: 'Tra cứu', mobileLabel: 'Tra cứu', icon: Search },
  { to: '/reading', label: 'Đọc hiểu', mobileLabel: 'Đọc hiểu', icon: BookOpenText },
  { to: '/vocab', label: 'Sổ từ vựng', mobileLabel: 'Sổ từ', icon: BookMarked },
  { to: '/review', label: 'Ôn tập', mobileLabel: 'Ôn tập', icon: Sparkles },
] as const;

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

  const userInitial = user?.username?.trim().charAt(0).toUpperCase() || '?';

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-neutral-200/70 dark:border-neutral-800/70 bg-white/75 dark:bg-neutral-950/75 backdrop-blur-xl">
        <div className="max-w-6xl mx-auto px-3 sm:px-4 h-16 flex items-center justify-between gap-3">
          <Link to="/" className="flex items-center gap-2.5 group shrink-0">
            <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white flex items-center justify-center shadow-sm shadow-indigo-500/25 transition-transform duration-200 group-hover:scale-105">
              <Headphones className="w-4 h-4" />
            </span>
            <span className="font-bold tracking-tight text-base text-neutral-900 dark:text-white">
              EchoLine
            </span>
          </Link>

          <nav
            aria-label="Điều hướng chính"
            className="hidden md:flex items-center gap-0.5 p-1 rounded-full bg-neutral-100/90 dark:bg-neutral-900/90 border border-neutral-200/80 dark:border-neutral-800/80 shadow-sm"
          >
            {NAV_ITEMS.map(({ to, label, icon: Icon }) => {
              const active = pathname === to;
              const isReview = to === '/review';
              const isVocab = to === '/vocab';
              return (
                <Link
                  key={to}
                  to={to}
                  className={`px-3.5 py-1.5 rounded-full text-sm font-medium whitespace-nowrap flex items-center gap-1.5 transition-all duration-150 ${
                    active
                      ? isReview
                        ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/30'
                        : 'bg-white dark:bg-neutral-800 text-neutral-950 dark:text-white shadow-sm'
                      : isReview
                        ? 'text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/60'
                        : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-white/60 dark:hover:bg-neutral-800/60'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{label}</span>
                  {isVocab && typeof vocabCount === 'number' && vocabCount > 0 && (
                    <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-neutral-200/80 dark:bg-neutral-700/80 text-neutral-700 dark:text-neutral-200 tabular-nums font-semibold leading-none">
                      {vocabCount}
                    </span>
                  )}
                  {isReview && typeof reviewCount === 'number' && reviewCount > 0 && (
                    <span
                      className={`relative text-[11px] px-1.5 py-0.5 rounded-full tabular-nums font-semibold leading-none flex items-center gap-1 ${
                        active ? 'bg-indigo-800 text-white' : 'bg-indigo-600 text-white'
                      }`}
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-white/90 animate-pulse" />
                      {reviewCount}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center gap-1.5 shrink-0">
            {user ? (
              <button
                type="button"
                onClick={onLogout}
                title={`Đang đăng nhập: ${user.username} (Bấm để đăng xuất)`}
                className="pl-1.5 pr-2.5 py-1 rounded-full border border-neutral-200 dark:border-neutral-800 bg-white/70 dark:bg-neutral-900/70 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center gap-1.5 transition-colors"
              >
                <span className="w-6 h-6 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                  {userInitial}
                </span>
                <span className="max-w-[90px] truncate hidden sm:inline">{user.username}</span>
                <LogOut className="w-3.5 h-3.5 text-neutral-500 dark:text-neutral-400" />
              </button>
            ) : (
              onOpenAuth && (
                <button
                  type="button"
                  onClick={onOpenAuth}
                  className="px-3.5 py-1.5 rounded-full bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 text-xs font-semibold flex items-center gap-1.5 hover:opacity-90 transition-opacity"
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
                title="Cài đặt API Key"
                className="p-2 rounded-full text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 hover:text-neutral-900 dark:hover:text-white transition-colors"
              >
                <Settings className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              aria-label={dark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}
              className="p-2 rounded-full text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 hover:text-neutral-900 dark:hover:text-white transition-colors"
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </header>

      <nav
        aria-label="Điều hướng di động"
        className="md:hidden fixed bottom-3 left-3 right-3 z-40 rounded-2xl border border-neutral-200/80 dark:border-neutral-800/80 bg-white/90 dark:bg-neutral-900/90 backdrop-blur-xl shadow-2xl shadow-black/15 dark:shadow-black/50 px-1.5 py-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))]"
      >
        <div className="grid grid-cols-5 gap-1">
          {NAV_ITEMS.map(({ to, mobileLabel, icon: Icon }) => {
            const active = pathname === to;
            const isReview = to === '/review';
            const isVocab = to === '/vocab';
            return (
              <Link
                key={to}
                to={to}
                className={`relative min-h-[52px] rounded-xl flex flex-col items-center justify-center gap-1 px-1 transition-all duration-150 ${
                  active
                    ? isReview
                      ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/30'
                      : 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-950 shadow-sm'
                    : isReview
                      ? 'text-indigo-700 dark:text-indigo-300'
                      : 'text-neutral-600 dark:text-neutral-400'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="text-[11px] font-medium leading-none truncate max-w-full">
                  {mobileLabel}
                </span>
                {isReview && typeof reviewCount === 'number' && reviewCount > 0 && (
                  <span
                    className={`absolute top-1 right-1.5 min-w-[16px] h-4 px-1 rounded-full text-[10px] font-bold tabular-nums flex items-center justify-center leading-none ${
                      active ? 'bg-indigo-800 text-white' : 'bg-indigo-600 text-white'
                    }`}
                  >
                    {reviewCount > 99 ? '99+' : reviewCount}
                  </span>
                )}
                {isVocab && typeof vocabCount === 'number' && vocabCount > 0 && !active && (
                  <span className="absolute top-1.5 right-2 w-1.5 h-1.5 rounded-full bg-indigo-500" />
                )}
              </Link>
            );
          })}
        </div>
      </nav>
    </>
  );
}
