import { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { Navbar } from './components/Navbar';
import { AuthModal } from './components/AuthModal';
import { SettingsModal } from './components/SettingsModal';
import { Home } from './pages/Home';
import { Watch } from './pages/Watch';
import { Vocab } from './pages/Vocab';
import { Reading } from './pages/Reading';
import { Review } from './pages/Review';
import { Lookup } from './pages/Lookup';
import { PlacementTest } from './pages/PlacementTest';
import { PlacementHistory } from './pages/PlacementHistory';
import { api, type AuthUser } from './lib/api';

function AnimatedRoutes({
  onVocabChanged,
  onOpenSettings,
}: {
  onVocabChanged: () => void;
  onOpenSettings: () => void;
}) {
  const { pathname } = useLocation();
  return (
    <div key={pathname} className="page-enter">
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/watch/:id" element={<Watch onVocabChanged={onVocabChanged} />} />
        <Route path="/vocab" element={<Vocab onVocabChanged={onVocabChanged} />} />
        <Route path="/reading" element={<Reading onVocabChanged={onVocabChanged} />} />
        <Route path="/review" element={<Review onVocabChanged={onVocabChanged} />} />
        <Route path="/placement" element={<PlacementTest onVocabChanged={onVocabChanged} />} />
        <Route path="/placement/history" element={<PlacementHistory />} />
        <Route
          path="/lookup"
          element={
            <Lookup
              onVocabChanged={onVocabChanged}
              onOpenSettings={onOpenSettings}
            />
          }
        />
      </Routes>
    </div>
  );
}

export function App() {
  const [vocabCount, setVocabCount] = useState(0);
  const [reviewCount, setReviewCount] = useState(0);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<{
    currentVersion: string;
    latestVersion: string;
    releaseUrl?: string;
  } | null>(null);
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState('');

  const refreshVocabCount = useCallback(() => {
    api
      .getVocab()
      .then((res) => setVocabCount(res.items.length))
      .catch(() => {});
    api
      .getReviewQueue()
      .then((res) => setReviewCount(res.readyCount))
      .catch(() => {});
  }, []);

  useEffect(() => {
    api
      .getMe()
      .then((res) => {
        setUser(res.user);
        if (res.user) refreshVocabCount();
      })
      .catch(() => setUser(null))
      .finally(() => setAuthChecked(true));
  }, [refreshVocabCount]);

  const handleLogout = async () => {
    await api.logout().catch(() => {});
    setUser(null);
    setVocabCount(0);
    setReviewCount(0);
  };

  useEffect(() => {
    api
      .checkUpdate()
      .then((res) => {
        if (res.hasUpdate && res.latestVersion) {
          setUpdateInfo({
            currentVersion: res.currentVersion,
            latestVersion: res.latestVersion,
            releaseUrl: res.releaseUrl,
          });
        }
      })
      .catch(() => {});
  }, []);

  const handleApplyUpdate = async () => {
    if (updating) return;
    setUpdating(true);
    setUpdateError('');
    try {
      await api.applyUpdate();
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 800));
        try {
          const res = await fetch('/api/health');
          if (res.ok) {
            window.location.reload();
            return;
          }
        } catch {
          // Wait for restarted server
        }
      }
      window.location.reload();
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : 'Cập nhật thất bại.');
      setUpdating(false);
    }
  };

  return (
    <BrowserRouter>
      <div className="min-h-screen flex flex-col">
        <Navbar
          vocabCount={vocabCount}
          reviewCount={reviewCount}
          user={user}
          onOpenAuth={() => setAuthOpen(true)}
          onLogout={handleLogout}
          onOpenSettings={() => setSettingsOpen(true)}
        />
        {updateInfo && (
          <div className="bg-indigo-600 text-white text-xs px-4 py-2 flex flex-wrap items-center justify-center gap-3">
            <span>
              Đã có phiên bản mới <strong>v{updateInfo.latestVersion}</strong> (hiện tại v{updateInfo.currentVersion}).
            </span>
            <button
              type="button"
              onClick={handleApplyUpdate}
              disabled={updating}
              className="px-2.5 py-1 rounded-md bg-white text-indigo-700 font-semibold hover:opacity-90 disabled:opacity-60"
            >
              {updating ? 'Đang cập nhật...' : 'Cập nhật ngay'}
            </button>
            {updateError && <span className="text-red-200">{updateError}</span>}
          </div>
        )}
        <div className="flex-1 pb-24 md:pb-8">
          {!authChecked ? null : !user ? (
            <AuthModal
              open={true}
              required={true}
              onClose={() => {}}
              onSuccess={(u) => {
                setUser(u);
                refreshVocabCount();
              }}
            />
          ) : (
            <AnimatedRoutes
              onVocabChanged={refreshVocabCount}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          )}
        </div>
        <AuthModal
          open={authOpen}
          onClose={() => setAuthOpen(false)}
          onSuccess={(u) => {
            setUser(u);
            refreshVocabCount();
          }}
        />
        <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      </div>
    </BrowserRouter>
  );
}
