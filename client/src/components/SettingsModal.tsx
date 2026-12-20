import { useEffect, useState } from 'react';
import { Check, KeyRound, X } from 'lucide-react';
import { api } from '../lib/api';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
}

export function SettingsModal({ open, onClose }: SettingsModalProps) {
  const [hasKey, setHasKey] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    setSavedMsg('');
    setErrorMsg('');
    api
      .getSettings()
      .then((res) => setHasKey(res.hasGeminiKey))
      .catch(() => {});
  }, [open]);

  if (!open) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedMsg('');
    setErrorMsg('');
    try {
      const res = await api.saveSettings(keyInput);
      setHasKey(res.hasGeminiKey);
      setKeyInput('');
      setSavedMsg(res.hasGeminiKey ? 'Đã kiểm tra và lưu Gemini API Key.' : 'Đã xóa key (dùng Google Translate mặc định).');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không lưu được API key.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-md flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-label="Cài đặt EchoLine"
        className="w-full max-w-md card p-7 space-y-5"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-indigo-400" />
            <h2 className="text-[19px] font-semibold tracking-[0.012em]">Cài đặt tra từ AI</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="btn-icon p-1.5"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
          Trạng thái hiện tại:{' '}
          <span className={hasKey ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'font-medium'}>
            {hasKey ? 'Đang dùng AI API (Gemini / Groq)' : 'Đang dùng Google Translate + Free Dictionary (miễn phí)'}
          </span>
          . Bạn có thể dán Gemini API Key (Google AI Studio) hoặc Groq API Key (`gsk_...`) để tra từ &amp; dịch nhanh hơn.
        </p>

        <form onSubmit={handleSave} className="space-y-4">
          <input
            type="password"
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            placeholder="Dán Gemini hoặc Groq (gsk_...) API Key (để trống để xóa)"
            className="input"
          />

          {savedMsg && (
            <p className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1 pl-2">
              <Check className="w-3.5 h-3.5" />
              <span>{savedMsg}</span>
            </p>
          )}

          {errorMsg && (
            <p className="text-xs text-rose-500 leading-relaxed pl-2">{errorMsg}</p>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="btn-secondary px-4 py-2 text-xs"
            >
              Đóng
            </button>
            <button
              type="submit"
              disabled={saving}
              className="btn-primary px-5 py-2 text-xs"
            >
              {saving ? 'Đang lưu...' : 'Lưu cài đặt'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
