import { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';

export function OfflineIndicator() {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  if (isOnline) return null;

  return (
    <div className="fixed bottom-20 left-4 z-50 flex items-center gap-2 rounded-xl border border-[#FF1F2D]/60 bg-[#1B090C]/95 px-3.5 py-2 text-xs font-bold text-white shadow-lg md:bottom-4">
      <WifiOff className="h-4 w-4 shrink-0 text-[#FF3B47]" />
      <span>لا يوجد اتصال بالإنترنت حالياً</span>
    </div>
  );
}
