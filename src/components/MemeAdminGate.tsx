import { useEffect, useState } from 'react';
import { ArrowRight, Lock, ShieldCheck } from 'lucide-react';
import { ControlPanel } from './ControlPanel';
import type { ControlPanelConfig, SyncStatus } from '../types/broadcast';

interface MemeAdminGateProps {
  authToken: string | null;
  config: ControlPanelConfig;
  status: SyncStatus | null;
  onAuthenticated: (token: string) => void;
  onLogout: () => void;
  onConfigUpdated: (next: ControlPanelConfig) => void;
  onForceFullSync: () => Promise<void>;
  onBackToApp: () => void;
}

export function MemeAdminGate({
  authToken,
  config,
  status,
  onAuthenticated,
  onLogout,
  onConfigUpdated,
  onForceFullSync,
  onBackToApp,
}: MemeAdminGateProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adminConfig, setAdminConfig] = useState<ControlPanelConfig>(config);

  useEffect(() => {
    setAdminConfig(config);
  }, [config]);

  useEffect(() => {
    if (!authToken) return;
    let active = true;
    const loadProtectedConfig = async () => {
      setLoadingConfig(true);
      try {
        const res = await fetch('/api/control-panel', {
          headers: { Authorization: `Bearer ${authToken}` },
        });
        if (res.status === 401) {
          if (active) onLogout();
          return;
        }
        if (res.ok) {
          const data = (await res.json()) as { config: ControlPanelConfig };
          if (active && data.config) {
            setAdminConfig(data.config);
            onConfigUpdated(data.config);
          }
        }
      } catch {
        // Keep current config
      } finally {
        if (active) setLoadingConfig(false);
      }
    };
    void loadProtectedConfig();
    return () => {
      active = false;
    };
  }, [authToken, onLogout, onConfigUpdated]);

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error || 'بيانات الدخول غير صحيحة');
        return;
      }
      const data = (await res.json()) as { token?: string };
      if (data.token) {
        setPassword('');
        onAuthenticated(data.token);
      } else {
        setError('تعذر إنشاء جلسة الدخول');
      }
    } catch {
      setError('تعذر الاتصال بالخادم للتحقق من البيانات');
    } finally {
      setSubmitting(false);
    }
  };

  if (authToken) {
    return (
      <div className="space-y-4">
        {loadingConfig && (
          <div className="px-4 sm:px-0 text-xs text-slate-400">
            جارٍ تحميل إعدادات لوحة التحكم...
          </div>
        )}
        <ControlPanel
          config={adminConfig}
          status={status}
          authToken={authToken}
          onConfigUpdated={(next) => {
            setAdminConfig(next);
            onConfigUpdated(next);
          }}
          onForceFullSync={onForceFullSync}
          onUnauthorized={onLogout}
          onLogout={onLogout}
          onBackToApp={onBackToApp}
        />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-md px-4 py-10 sm:py-16">
      <div className="rounded-2xl bg-[#121218] border border-[#E50914]/35 p-6 sm:p-7 shadow-[0_0_40px_-14px_rgba(229,9,20,0.55)] space-y-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#E50914]/18 border border-[#E50914]/40 text-[#FF3B47]">
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-lg font-extrabold text-white">
                دخول لوحة تحكم ايلين
              </h1>
              <p className="text-xs text-zinc-400">
                أدخل اسم المستخدم وكلمة المرور للمتابعة
              </p>
            </div>
          </div>
        </div>

        {error && (
          <div className="rounded-xl border border-[#FF1F2D]/45 bg-[#E50914]/12 px-3.5 py-2.5 text-xs font-semibold text-red-200">
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-zinc-300">اسم المستخدم</span>
            <input
              type="text"
              dir="ltr"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="اسم المستخدم"
              className="w-full rounded-xl bg-[#08080C] border border-white/12 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-zinc-300">كلمة المرور</span>
            <input
              type="password"
              dir="ltr"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-xl bg-[#08080C] border border-white/12 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
            />
          </label>

          <button
            type="submit"
            disabled={submitting}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#E50914] text-sm font-bold text-white shadow-[0_0_20px_-6px_rgba(229,9,20,0.9)] hover:bg-[#FF1F2D] disabled:opacity-60 transition-colors"
          >
            <ShieldCheck className="h-4 w-4" />
            <span>{submitting ? 'جارٍ التحقق...' : 'دخول إلى لوحة التحكم'}</span>
          </button>
        </form>

        <button
          type="button"
          onClick={onBackToApp}
          className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-white/6 text-xs font-semibold text-zinc-300 hover:bg-white/12 hover:text-white transition-colors"
        >
          <ArrowRight className="h-4 w-4" />
          <span>العودة إلى منصة ايلين</span>
        </button>
      </div>
    </div>
  );
}
