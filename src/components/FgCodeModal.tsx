import { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, Keyboard, RotateCcw, X } from 'lucide-react';
import type { SyncStatus } from '../types/broadcast';

interface FgCodeModalProps {
  open: boolean;
  fgCode: string;
  syncStatus: SyncStatus | null;
  onClose: () => void;
  onApplyCode: (newCode: string) => void;
}

export function FgCodeModal({
  open,
  fgCode,
  syncStatus,
  onClose,
  onApplyCode,
}: FgCodeModalProps) {
  const [draftCode, setDraftCode] = useState(fgCode);

  useEffect(() => {
    if (open) {
      setDraftCode(fgCode);
    }
  }, [open, fgCode]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = draftCode.trim() || '232425';
    onApplyCode(cleaned);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="fg-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-md rounded-2xl border border-white/12 bg-[#121620] p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between border-b border-white/8 pb-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-amber-400" />
            <h2 id="fg-modal-title" className="font-display text-base font-bold text-white">
              تفعيل كود FG والمزامنة المباشرة
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/8 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-4 space-y-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3 text-xs text-emerald-200">
          <div className="flex items-center gap-2 font-semibold text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>تم تجاوز شاشة الشروط وتفعيل كود 232425 تلقائياً</span>
          </div>
          {syncStatus && (
            <p className="text-emerald-200/80 font-mono-num">
              الباقات المزامنة: {syncStatus.tvTopicsCount} تلفزيون · {syncStatus.radioTopicsCount} إذاعة · تحديث كل {syncStatus.syncIntervalSeconds} ثانية
            </p>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label htmlFor="fg-code-input" className="mb-1.5 block text-xs font-medium text-slate-300">
              كود التفعيل (الافتراضي التلقائي: 232425)
            </label>
            <input
              id="fg-code-input"
              type="text"
              value={draftCode}
              onChange={(e) => setDraftCode(e.target.value)}
              dir="ltr"
              className="w-full rounded-xl border border-white/10 bg-[#090B10] px-3.5 py-2.5 text-sm font-mono-num text-white focus:border-amber-500 focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="submit"
              className="flex-1 rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 transition-colors hover:bg-amber-400"
            >
              تطبيق ومزامنة القنوات
            </button>
            <button
              type="button"
              onClick={() => {
                setDraftCode('232425');
                onApplyCode('232425');
                onClose();
              }}
              className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#090B10] px-3 py-2 text-xs font-medium text-slate-300 hover:border-white/25 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>232425</span>
            </button>
          </div>
        </form>

        <div className="mt-5 border-t border-white/8 pt-3.5">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-300">
            <Keyboard className="h-4 w-4 text-amber-400" />
            <span>اختصارات الشاشات الذكية ولوحة المفاتيح</span>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs text-slate-400">
            <div><span className="font-mono-num text-slate-200">F</span> · ملء الشاشة</div>
            <div><span className="font-mono-num text-slate-200">M</span> · كتم / تشغيل الصوت</div>
            <div><span className="font-mono-num text-slate-200">R</span> · إعادة تحميل البث</div>
            <div><span className="font-mono-num text-slate-200">Tab / أسهم</span> · التنقل بين القنوات</div>
          </div>
        </div>
      </div>
    </div>
  );
}
