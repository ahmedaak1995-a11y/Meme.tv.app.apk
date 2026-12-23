import { useEffect, useRef } from 'react';

interface UseRealtimeWatchOptions {
  entryKey: string | undefined | null;
  kind: 'channel' | 'vod';
  mediaType?: 'tv' | 'radio';
  onUpdated: () => void | Promise<unknown>;
}

/**
 * Registers the currently watched live channel or VOD item with the backend
 * adaptive real-time watcher (3s upstream check cadence) and subscribes to
 * instant Server-Sent Events (SSE) push notifications when servers change.
 */
export function useRealtimeWatch({
  entryKey,
  kind,
  mediaType = 'tv',
  onUpdated,
}: UseRealtimeWatchOptions): void {
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;

  useEffect(() => {
    const cleanKey = (entryKey || '').trim();
    if (!cleanKey) return;

    const sendHeartbeat = () => {
      void fetch('/api/realtime/watch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryKey: cleanKey, kind, mediaType }),
      }).catch(() => undefined);
    };

    sendHeartbeat();
    const hbTimer = setInterval(sendHeartbeat, 20_000);

    let es: EventSource | null = null;
    if (typeof EventSource !== 'undefined') {
      es = new EventSource('/api/realtime/events');
      const handleUpdate = (ev: MessageEvent) => {
        try {
          const data = JSON.parse(String(ev.data || '{}')) as { entryKey?: string };
          if (data.entryKey && data.entryKey === cleanKey) {
            void onUpdatedRef.current();
          }
        } catch {
          // ignore malformed SSE frame
        }
      };
      es.addEventListener('registry:updated', handleUpdate as EventListener);
    }

    return () => {
      clearInterval(hbTimer);
      if (es) {
        es.close();
      }
    };
  }, [entryKey, kind, mediaType]);
}
