import type { Response } from 'express';

export interface RealtimeEventPayload {
  type: 'registry:updated' | 'sync:tick' | 'engine:status';
  entryKey?: string;
  kind?: 'channel' | 'vod';
  serversCount?: number;
  verifiedCount?: number;
  updatedAt: string;
  meta?: Record<string, unknown>;
}

interface WatchEntry {
  entryKey: string;
  kind: 'channel' | 'vod';
  mediaType: 'tv' | 'radio';
  lastSeenAt: number;
  lastCheckedAt: number;
}

const WATCH_EXPIRE_MS = 45_000;
const MIN_ACTIVE_RECHECK_MS = 1_000;
const MAX_SSE_CLIENTS = 200;

class RealtimeHub {
  private clients = new Set<Response>();
  private activeWatches = new Map<string, WatchEntry>();
  private checksCompleted = 0;
  private changesDetected = 0;
  private hubCacheHits = 0;
  private hubUpstreamFetches = 0;
  private lastTickAt = '';
  private lastChangedKey = '';
  private pythonLastSeenAt = '';

  addClient(res: Response): void {
    if (this.clients.size >= MAX_SSE_CLIENTS) {
      res.end();
      return;
    }
    this.clients.add(res);
    const cleanup = () => {
      this.clients.delete(res);
    };
    res.on('close', cleanup);
    res.on('finish', cleanup);
    res.on('error', cleanup);
  }

  broadcast(event: RealtimeEventPayload): void {
    if (event.type === 'registry:updated') {
      this.changesDetected += 1;
      if (event.entryKey) this.lastChangedKey = event.entryKey;
    }
    if (this.clients.size === 0) return;

    const frame = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of this.clients) {
      try {
        client.write(frame);
      } catch {
        this.clients.delete(client);
      }
    }
  }

  registerWatch(entryKey: string, kind: 'channel' | 'vod', mediaType: 'tv' | 'radio' = 'tv'): void {
    const clean = entryKey.trim().slice(0, 320);
    if (!clean) return;
    const now = Date.now();
    const existing = this.activeWatches.get(clean);
    if (existing) {
      existing.lastSeenAt = now;
      existing.kind = kind;
      existing.mediaType = mediaType;
      return;
    }
    this.activeWatches.set(clean, {
      entryKey: clean,
      kind,
      mediaType,
      lastSeenAt: now,
      lastCheckedAt: 0,
    });
  }

  getDueWatches(maxItems = 3): WatchEntry[] {
    const now = Date.now();
    const due: WatchEntry[] = [];
    for (const [key, entry] of this.activeWatches.entries()) {
      if (now - entry.lastSeenAt > WATCH_EXPIRE_MS) {
        this.activeWatches.delete(key);
        continue;
      }
      if (now - entry.lastCheckedAt >= MIN_ACTIVE_RECHECK_MS) {
        due.push(entry);
      }
    }
    due.sort((a, b) => a.lastCheckedAt - b.lastCheckedAt);
    return due.slice(0, maxItems);
  }

  markWatchChecked(entryKey: string): void {
    const entry = this.activeWatches.get(entryKey);
    if (entry) {
      entry.lastCheckedAt = Date.now();
    }
    this.checksCompleted += 1;
    this.lastTickAt = new Date().toISOString();
  }

  recordPythonHeartbeat(): void {
    this.pythonLastSeenAt = new Date().toISOString();
  }

  recordHubCacheHit(): void {
    this.hubCacheHits += 1;
  }

  recordHubUpstreamFetch(): void {
    this.hubUpstreamFetches += 1;
  }

  getStatus() {
    const now = Date.now();
    for (const [key, entry] of this.activeWatches.entries()) {
      if (now - entry.lastSeenAt > WATCH_EXPIRE_MS) {
        this.activeWatches.delete(key);
      }
    }
    return {
      sseClients: this.clients.size,
      activeWatches: this.activeWatches.size,
      checksCompleted: this.checksCompleted,
      changesDetected: this.changesDetected,
      hubCacheHits: this.hubCacheHits,
      hubUpstreamFetches: this.hubUpstreamFetches,
      lastTickAt: this.lastTickAt,
      lastChangedKey: this.lastChangedKey,
      pythonLastSeenAt: this.pythonLastSeenAt,
      activeWatchIntervalMs: MIN_ACTIVE_RECHECK_MS,
      updatedAt: new Date().toISOString(),
    };
  }
}

export const realtimeHub = new RealtimeHub();
