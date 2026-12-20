import { useState } from 'react';
import { Loader2, LogIn, UserPlus, X } from 'lucide-react';
import { api, type AuthUser } from '../lib/api';

interface AuthModalProps {
  open: boolean;
  required?: boolean;
  onClose: () => void;
  onSuccess: (user: AuthUser) => void;
}

export function AuthModal({ open, required = false, onClose, onSuccess }: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) return;
    setError('');
    setLoading(true);
    try {
      const res =
        mode === 'login'
          ? await api.login(username.trim(), password)
          : await api.register(username.trim(), password);
      setPassword('');
      onSuccess(res.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Đăng nhập thất bại.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-md flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-label="Đăng nhập EchoLine"
        className="w-full max-w-sm card p-7 space-y-5"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-[21px] font-semibold tracking-[0.011em] leading-[1.19]">
              {mode === 'login' ? 'Đăng nhập EchoLine' : 'Tạo tài khoản mới'}
            </h2>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
              Lưu riêng kho video, sổ từ vựng, lịch ôn SRS và API key của bạn.
            </p>
          </div>
          {!required && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng"
              className="btn-icon p-1.5"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <input
            type="text"
            required
            minLength={3}
            maxLength={32}
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="Tên đăng nhập (vd: tuan_01)"
            className="input"
          />
          <input
            type="password"
            required
            minLength={4}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Mật khẩu (tối thiểu 4 ký tự)"
            className="input"
          />

          {error && <p className="text-xs text-rose-500 pl-2">{error}</p>}

          <button
            type="submit"
            disabled={loading}
            className="btn-primary w-full py-2.5"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : mode === 'login' ? (
              <LogIn className="w-4 h-4" />
            ) : (
              <UserPlus className="w-4 h-4" />
            )}
            <span>{mode === 'login' ? 'Đăng nhập' : 'Tạo tài khoản'}</span>
          </button>
        </form>

        <p className="text-center text-xs text-neutral-500 dark:text-neutral-400">
          {mode === 'login' ? 'Chưa có tài khoản?' : 'Đã có tài khoản?'}{' '}
          <button
            type="button"
            onClick={() => {
              setMode((m) => (m === 'login' ? 'signup' : 'login'));
              setError('');
            }}
            className="link font-medium"
          >
            {mode === 'login' ? 'Đăng ký' : 'Đăng nhập'}
          </button>
        </p>
      </div>
    </div>
  );
}
