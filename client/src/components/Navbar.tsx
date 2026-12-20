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
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
    return true; // DESIGN.md: dark-first
  });

  const desktopNavRef = useRef<HTMLElement>(null);
  const desktopItemRefs = useRef<Record<string, HTMLAnchorElement | null>>({});
  const [desktopPill, setDesktopPill] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  const activeIdx = NAV_ITEMS.findIndex((item) => item.to === pathname);
  const isReviewActive = pathname === '/review';

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('echoline_theme', dark ? 'dark' : 'light');
  }, [dark]);

  useLayoutEffect(() => {
    const updatePill = () => {
      const container = desktopNavRef.current;
      const activeEl = desktopItemRefs.current[pathname];
      if (!container || !activeEl) {
        setDesktopPill((p) => (p.ready ? { ...p, ready: false } : p));
        return;
      }
      setDesktopPill({
        left: activeEl.offsetLeft,
        width: activeEl.offsetWidth,
        ready: true,
      });
    };

    updatePill();
    const ro = new ResizeObserver(updatePill);
    if (desktopNavRef.current) ro.observe(desktopNavRef.current);
    window.addEventListener('resize', updatePill);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', updatePill);
    };
  }, [pathname, vocabCount, reviewCount]);

  const userInitial = user?.username?.trim().charAt(0).toUpperCase() || '?';

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-neutral-200/70 dark:border-neutral-900 bg-white/80 dark:bg-black/80 backdrop-blur-xl">
        <div className="max-w-6xl mx-auto px-3 sm:px-4 h-16 flex items-center justify-between gap-3">
          <Link to="/" className="flex items-center gap-2.5 group shrink-0 active:scale-95 transition-transform">
            <span className="w-9 h-9 rounded-[20%] bg-spectrum text-white flex items-center justify-center transition-transform duration-200 group-hover:scale-105 group-hover:rotate-[-3deg]">
              <Headphones className="w-4 h-4" />
            </span>
            <span className="font-semibold tracking-[-0.022em] text-[17px] text-neutral-900 dark:text-neutral-50">
              EchoLine
            </span>
          </Link>

          <nav
            ref={desktopNavRef}
            aria-label="Điều hướng chính"
            className="hidden md:flex relative items-center gap-0.5 p-1 rounded-full glass"
          >
            {desktopPill.ready && (
              <span
                aria-hidden="true"
                className={`spring-pill absolute top-1 bottom-1 left-0 rounded-full pointer-events-none ${
                  isReviewActive
                    ? 'bg-indigo-600'
                    : 'bg-white dark:bg-neutral-800'
                }`}
                style={{
                  transform: `translate3d(${desktopPill.left}px, 0, 0)`,
                  width: `${desktopPill.width}px`,
                }}
              />
            )}

            {NAV_ITEMS.map(({ to, label, icon: Icon }) => {
              const active = pathname === to;
              const isReview = to === '/review';
              const isVocab = to === '/vocab';
              return (
                <Link
                  key={to}
                  to={to}
                  ref={(el) => {
                    desktopItemRefs.current[to] = el;
                  }}
                  className={`relative z-10 px-3.5 py-1.5 rounded-full text-[13px] font-normal tracking-[-0.01em] whitespace-nowrap flex items-center gap-1.5 transition-colors duration-200 active:scale-[0.96] ${
                    active
                      ? isReview
                        ? 'text-white'
                        : 'text-neutral-950 dark:text-white'
                      : isReview
                        ? 'text-indigo-700 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300'
                        : 'text-neutral-600 dark:text-white/80 hover:text-neutral-900 dark:hover:text-white'
                  }`}
                >
                  <Icon className={`w-4 h-4 shrink-0 transition-transform duration-200 ${active ? 'scale-105' : ''}`} />
                  <span>{label}</span>
                  {isVocab && typeof vocabCount === 'number' && vocabCount > 0 && (
                    <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-neutral-200/80 dark:bg-neutral-700/80 text-neutral-700 dark:text-neutral-200 tabular-nums font-semibold leading-none">
                      {vocabCount}
                    </span>
                  )}
                  {isReview && typeof reviewCount === 'number' && reviewCount > 0 && (
                    <span
                      className={`text-[11px] px-1.5 py-0.5 rounded-full tabular-nums font-semibold leading-none flex items-center gap-1 transition-colors duration-200 ${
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
                className="btn-ghost pl-1.5 pr-2.5 py-1 text-xs"
              >
                <span className="w-6 h-6 rounded-full bg-neutral-700 text-white text-[11px] font-semibold flex items-center justify-center shrink-0">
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
                  className="btn-primary px-3.5 py-1.5 text-xs"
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
                className="btn-icon"
              >
                <Settings className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              aria-label={dark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}
              className="btn-icon"
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </header>

      <nav
        aria-label="Điều hướng di động"
        className="md:hidden fixed bottom-3 left-3 right-3 z-40 rounded-[36px] glass p-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))]"
      >
        <div className="relative grid grid-cols-5">
          {activeIdx >= 0 && (
            <span
              aria-hidden="true"
              className={`spring-pill absolute inset-y-0 left-0 w-1/5 rounded-[30px] pointer-events-none ${
                isReviewActive
                  ? 'bg-indigo-600'
                  : 'bg-neutral-900 dark:bg-white/15'
              }`}
              style={{ transform: `translate3d(${activeIdx * 100}%, 0, 0)` }}
            />
          )}

          {NAV_ITEMS.map(({ to, mobileLabel, icon: Icon }) => {
            const active = pathname === to;
            const isReview = to === '/review';
            const isVocab = to === '/vocab';
            return (
              <Link
                key={to}
                to={to}
                className={`relative z-10 min-h-[52px] rounded-[30px] flex flex-col items-center justify-center gap-1 px-1 transition-colors duration-200 active:scale-95 ${
                  active
                    ? isReview
                      ? 'text-white'
                      : 'text-white'
                    : isReview
                      ? 'text-indigo-700 dark:text-indigo-400'
                      : 'text-neutral-600 dark:text-white/70'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 transition-transform duration-200 ${active ? 'scale-110 -translate-y-0.5' : ''}`} />
                <span className="text-[11px] font-medium leading-none truncate max-w-full">
                  {mobileLabel}
                </span>
                {isReview && typeof reviewCount === 'number' && reviewCount > 0 && (
                  <span
                    className={`absolute top-1 right-1.5 min-w-[16px] h-4 px-1 rounded-full text-[10px] font-semibold tabular-nums flex items-center justify-center leading-none transition-colors duration-200 ${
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
