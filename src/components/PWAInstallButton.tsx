import { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="flex h-10 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-full border border-[#E50914]/45 bg-[#E50914]/15 px-3.5 text-xs font-bold text-white transition-colors hover:bg-[#E50914]"
      >
        <Download className="h-4 w-4 shrink-0" />
        <span className="hidden sm:inline">تثبيت التطبيق</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="flex h-10 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-full border border-[#E50914]/45 bg-[#E50914]/15 px-3 text-xs font-bold text-white transition-colors hover:bg-[#E50914]"
        >
          <Smartphone className="h-4 w-4 shrink-0" />
          <span className="hidden sm:inline">تثبيت</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
            <div className="w-full max-w-sm rounded-2xl border border-[#E50914]/40 bg-[#121218] p-5 text-right shadow-2xl">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-base font-bold text-white">
                  تثبيت ايلين EILEEN على جهازك
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="إغلاق"
                  className="rounded-lg p-1 text-zinc-400 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="mt-3 text-xs leading-relaxed text-zinc-300">
                1. اضغط على زر <strong>المشاركة (Share)</strong> أسفل متصفح Safari.
                <br />
                2. اختر <strong>إضافة إلى الشاشة الرئيسية (Add to Home Screen)</strong>.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-4 w-full rounded-xl bg-[#E50914] py-2.5 text-xs font-bold text-white hover:bg-[#FF1F2D]"
              >
                حسناً
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
