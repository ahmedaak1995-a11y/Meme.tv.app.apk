import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { StreamSource } from '../src/types/broadcast.ts';
import { realtimeHub } from './realtimeHub.ts';

const REGISTRY_DIR = path.resolve(process.cwd(), 'data');
const REGISTRY_PATH = path.join(REGISTRY_DIR, 'stream-registry.json');

export type PlayerEngineKind = 'official' | 'native' | 'shaka' | 'iframe' | 'audio';
export type QualityTierKind = '4k' | 'fhd' | 'hd' | 'sd' | 'low' | 'auto';
export type ClientPlaybackOutcome = 'ok' | 'fail_video' | 'fail_audio' | 'stall';

interface OutcomeRecord {
  ok: number;
  failVideo: number;
  failAudio: number;
  stall: number;
  lastUpdatedAt: number;
}

const MAX_SOURCES_PER_ENTRY = 24;
const MAX_STICKY_AGE_MS = 24 * 60 * 60 * 1000;

export interface RegistryEntry {
  key: string;
  kind: 'channel' | 'vod';
  name: string;
  signature: string;
  updatedAt: string;
  availableQualities?: QualityTierKind[];
  availableEngines?: PlayerEngineKind[];
  sources: StreamSource[];
}

interface StoredRegistry {
  version: number;
  updatedAt: string;
  changedCount: number;
  entries: Record<string, RegistryEntry>;
}

export function detectPlayerEngine(src: StreamSource): PlayerEngineKind {
  if (src.format === 'audio') return 'audio';
  if (src.format === 'iframe') return 'iframe';
  if (src.format === 'dash' || src.clearKey) return 'shaka';
  if (src.format === 'direct') return 'native';
  return 'official';
}

export function classifyQualityTier(src: StreamSource): QualityTierKind {
  if (src.resolution) {
    const heightMatch = src.resolution.match(/x(\d{3,4})/i);
    if (heightMatch) {
      const h = Number.parseInt(heightMatch[1], 10);
      if (h >= 2000) return '4k';
      if (h >= 1000) return 'fhd';
      if (h >= 680) return 'hd';
      if (h >= 440) return 'sd';
      if (h > 0) return 'low';
    }
  }
  if (typeof src.bitrateKbps === 'number' && src.bitrateKbps > 0) {
    if (src.bitrateKbps >= 9000) return '4k';
    if (src.bitrateKbps >= 3800) return 'fhd';
    if (src.bitrateKbps >= 1800) return 'hd';
    if (src.bitrateKbps >= 800) return 'sd';
  }
  const merged = `${src.tag || ''} ${src.label || ''} ${src.url || ''}`.toUpperCase();
  if (merged.includes('4K') || merged.includes('2160') || merged.includes('UHD')) return '4k';
  if (merged.includes('FHD') || merged.includes('1080')) return 'fhd';
  if (merged.includes('LOW') || merged.includes('240') || merged.includes('360') || merged.includes('144')) {
    return 'low';
  }
  if (/\bSD\b/.test(merged) || merged.includes('480')) return 'sd';
  if (/\bHD\b/.test(merged) || merged.includes('720')) return 'hd';
  return 'auto';
}

function qualityBonus(tier: QualityTierKind): number {
  switch (tier) {
    case '4k':
      return 10;
    case 'fhd':
      return 9;
    case 'hd':
      return 7;
    case 'sd':
      return 3;
    case 'low':
      return 1;
    default:
      return 4;
  }
}

export function computeSpeedScore(src: StreamSource): number {
  let speed = src.status === 'verified' ? 65 : src.status === 'embed' ? 42 : 18;
  if (typeof src.latencyMs === 'number' && Number.isFinite(src.latencyMs) && src.latencyMs > 0) {
    if (src.latencyMs <= 100) speed += 28;
    else if (src.latencyMs <= 220) speed += 23;
    else if (src.latencyMs <= 400) speed += 17;
    else if (src.latencyMs <= 700) speed += 11;
    else if (src.latencyMs <= 1200) speed += 5;
    else if (src.latencyMs <= 2000) speed -= 4;
    else speed -= 12;
  }
  if (typeof src.variantCount === 'number' && src.variantCount >= 2) {
    speed += Math.min(7, src.variantCount * 2);
  }
  return Math.max(0, Math.min(100, Math.round(speed)));
}

export function computeHealthScore(
  src: StreamSource,
  outcome?: OutcomeRecord
): number {
  let score = 26;

  if (src.status === 'verified') score += 38;
  else if (src.status === 'embed') score += 20;
  else score += 6;

  if (typeof src.latencyMs === 'number' && Number.isFinite(src.latencyMs) && src.latencyMs > 0) {
    if (src.latencyMs <= 100) score += 16;
    else if (src.latencyMs <= 220) score += 13;
    else if (src.latencyMs <= 400) score += 9;
    else if (src.latencyMs <= 700) score += 5;
    else if (src.latencyMs <= 1200) score += 2;
    else if (src.latencyMs <= 2000) score -= 4;
    else score -= 10;
  }

  const tier = src.qualityTier || classifyQualityTier(src);
  score += qualityBonus(tier);

  if (typeof src.bitrateKbps === 'number' && src.bitrateKbps > 0) {
    if (src.bitrateKbps >= 4500) score += 6;
    else if (src.bitrateKbps >= 2200) score += 4;
    else if (src.bitrateKbps >= 1000) score += 2;
  }

  if (typeof src.variantCount === 'number' && src.variantCount >= 2) {
    score += Math.min(5, src.variantCount + 1);
  }

  if (src.format === 'hls') score += 5;
  else if (src.format === 'dash') score += 4;
  else if (src.format === 'audio') score += 3;

  if (outcome) {
    // Decay penalties after 15 minutes so healed upstream servers recover automatically
    const ageMs = Date.now() - outcome.lastUpdatedAt;
    const decay = ageMs > 15 * 60 * 1000 ? 0.25 : ageMs > 5 * 60 * 1000 ? 0.6 : 1;
    score += Math.min(12, Math.round(outcome.ok * 3 * decay));
    score -= Math.min(48, Math.round((outcome.failVideo * 14 + outcome.failAudio * 12 + outcome.stall * 6) * decay));
  }

  return Math.max(0, Math.min(100, Math.round(score)));
}

function buildSourceIdentityKey(src: StreamSource): string {
  const tier = src.qualityTier || classifyQualityTier(src);
  const engine = src.engine || detectPlayerEngine(src);
  const rawUrl = (src.url || '').trim().toLowerCase();
  const baseKey = rawUrl.startsWith('stream://') ? src.id : rawUrl || src.proxiedUrl || src.id;
  return `${baseKey}|${tier}|${src.format || 'hls'}|${engine}`;
}

function buildSignature(sources: StreamSource[]): string {
  const digestInput = sources
    .map((s) => `${s.tag || ''}|${s.qualityTier || ''}|${s.format}|${s.engine || ''}|${s.status || ''}|${s.proxiedUrl}`)
    .join(';;');
  return crypto.createHash('sha1').update(digestInput).digest('hex').slice(0, 16);
}

class StreamRegistryService {
  private entries = new Map<string, RegistryEntry>();
  private outcomes = new Map<string, OutcomeRecord>();
  private changedCount = 0;
  private lastUpdatedAt = '';
  private dirty = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.loadFromDisk();
  }

  private outcomeKey(entryKey: string, sourceId: string): string {
    return `${entryKey}::${sourceId}`;
  }

  loadFromDisk(): void {
    try {
      if (!fs.existsSync(REGISTRY_PATH)) return;
      const raw = fs.readFileSync(REGISTRY_PATH, 'utf8');
      const parsed = JSON.parse(raw) as StoredRegistry;
      if (!parsed || typeof parsed !== 'object' || !parsed.entries) return;
      this.entries.clear();
      for (const [k, v] of Object.entries(parsed.entries)) {
        if (v && Array.isArray(v.sources)) {
          this.entries.set(k, v);
        }
      }
      this.changedCount = Number(parsed.changedCount || 0);
      this.lastUpdatedAt = parsed.updatedAt || '';
    } catch {
      // Ignore corrupt registry and rebuild automatically
    }
  }

  private scheduleSave(): void {
    if (!this.dirty || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveToDisk();
    }, 650);
  }

  saveToDisk(): void {
    try {
      if (!fs.existsSync(REGISTRY_DIR)) {
        fs.mkdirSync(REGISTRY_DIR, { recursive: true });
      }
      const outEntries: Record<string, RegistryEntry> = {};
      for (const [k, v] of this.entries.entries()) {
        outEntries[k] = v;
      }
      const payload: StoredRegistry = {
        version: 1,
        updatedAt: this.lastUpdatedAt || new Date().toISOString(),
        changedCount: this.changedCount,
        entries: outEntries,
      };
      const tmpPath = `${REGISTRY_PATH}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmpPath, REGISTRY_PATH);
      this.dirty = false;
    } catch {
      // Non-fatal if filesystem is read-only
    }
  }

  enrichAndRankSources(entryKey: string, sources: StreamSource[]): StreamSource[] {
    const nowIso = new Date().toISOString();
    const dedup = new Map<string, StreamSource>();

    const genericQualityTags = new Set([
      '',
      'HLS',
      'DASH',
      'M3U',
      'M3U8',
      'DL',
      'DLW',
      'LIVE',
      'IPTV',
      'SD',
      'FHD',
      'HD',
      '4K',
      'LOW',
    ]);

    for (const s of sources) {
      const engine = s.engine || detectPlayerEngine(s);
      const qualityTier = classifyQualityTier(s);
      const hasRealResolution = Boolean(s.resolution && /x\d{3,4}/i.test(s.resolution));
      const upperTag = (s.tag || '').toUpperCase();
      const normalizedTag =
        hasRealResolution && qualityTier !== 'auto' && genericQualityTags.has(upperTag)
          ? qualityTier.toUpperCase()
          : s.tag;
      const outcome = this.outcomes.get(this.outcomeKey(entryKey, s.id));
      const healthScore = computeHealthScore({ ...s, engine, qualityTier }, outcome);
      const speedScore = computeSpeedScore({ ...s, engine, qualityTier });
      const candidate: StreamSource = {
        ...s,
        tag: normalizedTag,
        engine,
        qualityTier,
        healthScore,
        speedScore,
        verifiedAt: s.verifiedAt || nowIso,
      };
      const identity = buildSourceIdentityKey(candidate);
      const existing = dedup.get(identity);
      if (!existing || (candidate.healthScore ?? 0) > (existing.healthScore ?? 0)) {
        dedup.set(identity, candidate);
      }
    }

    const tierWeight = (t: QualityTierKind | undefined): number => {
      switch (t) {
        case '4k':
          return 5;
        case 'fhd':
          return 4;
        case 'hd':
          return 3;
        case 'sd':
          return 2;
        case 'low':
          return 1;
        default:
          return 2;
      }
    };

    const sortedAll = Array.from(dedup.values()).sort((a, b) => {
      const statusRank = (s: StreamSource) =>
        s.status === 'verified' ? 3 : s.status === 'embed' ? 2 : 1;
      const stDiff = statusRank(b) - statusRank(a);
      if (stDiff !== 0) return stDiff;
      const scoreDiff = (b.healthScore ?? 0) - (a.healthScore ?? 0);
      if (Math.abs(scoreDiff) > 3) return scoreDiff;
      const latA = typeof a.latencyMs === 'number' && a.latencyMs > 0 ? a.latencyMs : 9999;
      const latB = typeof b.latencyMs === 'number' && b.latencyMs > 0 ? b.latencyMs : 9999;
      if (Math.abs(latA - latB) > 120) return latA - latB;
      const tierDiff = tierWeight(b.qualityTier) - tierWeight(a.qualityTier);
      if (tierDiff !== 0) return tierDiff;
      return (b.bitrateKbps ?? 0) - (a.bitrateKbps ?? 0);
    });

    // Guarantee every available quality tier (4K, FHD, HD, SD, LOW) keeps at least one healthy representative
    const selected: StreamSource[] = [];
    const selectedIds = new Set<string>();
    for (const tier of ['4k', 'fhd', 'hd', 'sd', 'low'] as const) {
      const bestForTier = sortedAll.find(
        (s) => s.status === 'verified' && s.qualityTier === tier && !selectedIds.has(s.id)
      );
      if (bestForTier) {
        selected.push(bestForTier);
        selectedIds.add(bestForTier.id);
      }
    }
    for (const s of sortedAll) {
      if (selected.length >= MAX_SOURCES_PER_ENTRY) break;
      if (!selectedIds.has(s.id)) {
        selected.push(s);
        selectedIds.add(s.id);
      }
    }
    // Re-sort final capped pool so #1 is ALWAYS the fastest, highest-health overall stream
    const finalRank = selected.sort((a, b) => {
      const statusRank = (s: StreamSource) =>
        s.status === 'verified' ? 3 : s.status === 'embed' ? 2 : 1;
      const stDiff = statusRank(b) - statusRank(a);
      if (stDiff !== 0) return stDiff;
      const scoreDiff = (b.healthScore ?? 0) - (a.healthScore ?? 0);
      if (Math.abs(scoreDiff) > 3) return scoreDiff;
      const latA = typeof a.latencyMs === 'number' && a.latencyMs > 0 ? a.latencyMs : 9999;
      const latB = typeof b.latencyMs === 'number' && b.latencyMs > 0 ? b.latencyMs : 9999;
      if (Math.abs(latA - latB) > 120) return latA - latB;
      return tierWeight(b.qualityTier) - tierWeight(a.qualityTier);
    });

    return finalRank.map((s, idx) => {
      const tag = s.tag || s.qualityTier?.toUpperCase() || s.format.toUpperCase();
      return {
        ...s,
        label: `سيرفر ${idx + 1} · ${tag}`,
      };
    });
  }

  recordSnapshot(
    entryKey: string,
    kind: 'channel' | 'vod',
    name: string,
    sources: StreamSource[]
  ): { changed: boolean; entry: RegistryEntry } {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const prev = this.entries.get(entryKey);

    // Sticky merge: protect against temporary empty/partial refreshes by retaining recent verified servers
    const mergedPool: StreamSource[] = [...sources];
    if (prev && Array.isArray(prev.sources) && prev.sources.length > 0) {
      const seenIdentities = new Set(sources.map((s) => buildSourceIdentityKey(s)));
      for (const oldSrc of prev.sources) {
        const identity = buildSourceIdentityKey(oldSrc);
        if (seenIdentities.has(identity)) continue;
        const oldTime = oldSrc.verifiedAt ? Date.parse(oldSrc.verifiedAt) : 0;
        const isFreshEnough = !oldTime || nowMs - oldTime <= MAX_STICKY_AGE_MS;
        const isViable =
          (oldSrc.status === 'verified' || oldSrc.status === 'embed' || sources.length === 0) &&
          (oldSrc.healthScore ?? 60) >= 42;
        if (isFreshEnough && isViable) {
          seenIdentities.add(identity);
          mergedPool.push(oldSrc);
        }
      }
    }

    const ranked = this.enrichAndRankSources(entryKey, mergedPool);
    const sig = buildSignature(ranked);
    const changed = !prev || prev.signature !== sig;

    const availableQualities = Array.from(
      new Set(ranked.map((s) => s.qualityTier || classifyQualityTier(s)))
    );
    const availableEngines = Array.from(
      new Set(ranked.map((s) => s.engine || detectPlayerEngine(s)))
    );

    const entry: RegistryEntry = {
      key: entryKey,
      kind,
      name,
      signature: sig,
      updatedAt: nowIso,
      availableQualities,
      availableEngines,
      sources: ranked,
    };

    this.entries.set(entryKey, entry);
    this.lastUpdatedAt = nowIso;
    if (changed) {
      this.changedCount += 1;
      realtimeHub.broadcast({
        type: 'registry:updated',
        entryKey,
        kind,
        serversCount: ranked.length,
        verifiedCount: ranked.filter((s) => s.status === 'verified' || s.status === 'embed').length,
        updatedAt: nowIso,
      });
    }
    this.dirty = true;
    this.scheduleSave();
    return { changed, entry };
  }

  reportOutcome(
    entryKey: string,
    sourceId: string,
    outcome: ClientPlaybackOutcome
  ): { ok: boolean; healthScore?: number } {
    const key = this.outcomeKey(entryKey, sourceId);
    const prev = this.outcomes.get(key) || {
      ok: 0,
      failVideo: 0,
      failAudio: 0,
      stall: 0,
      lastUpdatedAt: Date.now(),
    };
    if (outcome === 'ok') {
      prev.ok = Math.min(20, prev.ok + 1);
      // Successful playback softens past transient failures
      prev.failVideo = Math.max(0, prev.failVideo - 1);
      prev.failAudio = Math.max(0, prev.failAudio - 1);
      prev.stall = Math.max(0, prev.stall - 1);
    } else if (outcome === 'fail_video') {
      prev.failVideo = Math.min(10, prev.failVideo + 1);
    } else if (outcome === 'fail_audio') {
      prev.failAudio = Math.min(10, prev.failAudio + 1);
    } else if (outcome === 'stall') {
      prev.stall = Math.min(10, prev.stall + 1);
    }
    prev.lastUpdatedAt = Date.now();
    this.outcomes.set(key, prev);

    // Re-score cached entry immediately so future loads pick the fastest healthy server first
    const existing = this.entries.get(entryKey);
    if (existing) {
      existing.sources = this.enrichAndRankSources(entryKey, existing.sources);
      existing.updatedAt = new Date().toISOString();
      this.dirty = true;
      this.scheduleSave();
      const updated = existing.sources.find((s) => s.id === sourceId);
      return { ok: true, healthScore: updated?.healthScore };
    }
    return { ok: true };
  }

  getEntry(entryKey: string): RegistryEntry | null {
    const entry = this.entries.get(entryKey);
    if (!entry) return null;
    return {
      ...entry,
      sources: this.enrichAndRankSources(entryKey, entry.sources),
    };
  }

  getStats(): {
    totalEntries: number;
    totalServers: number;
    healthyServers: number;
    changedCount: number;
    lastUpdatedAt: string;
    qualityCounts: Record<QualityTierKind, number>;
    engineCounts: Record<PlayerEngineKind, number>;
  } {
    let totalServers = 0;
    let healthyServers = 0;
    const qualityCounts: Record<QualityTierKind, number> = {
      '4k': 0,
      fhd: 0,
      hd: 0,
      sd: 0,
      low: 0,
      auto: 0,
    };
    const engineCounts: Record<PlayerEngineKind, number> = {
      official: 0,
      shaka: 0,
      native: 0,
      iframe: 0,
      audio: 0,
    };
    for (const entry of this.entries.values()) {
      for (const s of entry.sources) {
        totalServers += 1;
        if ((s.healthScore ?? 0) >= 55 || s.status === 'verified') {
          healthyServers += 1;
        }
        const tier = s.qualityTier || classifyQualityTier(s);
        qualityCounts[tier] = (qualityCounts[tier] || 0) + 1;
        const eng = s.engine || detectPlayerEngine(s);
        engineCounts[eng] = (engineCounts[eng] || 0) + 1;
      }
    }
    return {
      totalEntries: this.entries.size,
      totalServers,
      healthyServers,
      changedCount: this.changedCount,
      lastUpdatedAt: this.lastUpdatedAt,
      qualityCounts,
      engineCounts,
    };
  }

  rebalanceAll(): { entriesUpdated: number } {
    let entriesUpdated = 0;
    const nowIso = new Date().toISOString();
    for (const [key, entry] of this.entries.entries()) {
      const nextSources = this.enrichAndRankSources(key, entry.sources);
      const nextSig = buildSignature(nextSources);
      if (nextSig !== entry.signature || nextSources.length !== entry.sources.length) {
        entry.signature = nextSig;
        entry.updatedAt = nowIso;
        entriesUpdated += 1;
      }
      entry.sources = nextSources;
      entry.availableQualities = Array.from(
        new Set(nextSources.map((s) => s.qualityTier || classifyQualityTier(s)))
      );
      entry.availableEngines = Array.from(
        new Set(nextSources.map((s) => s.engine || detectPlayerEngine(s)))
      );
    }
    if (entriesUpdated > 0) {
      this.lastUpdatedAt = nowIso;
      this.dirty = true;
    }
    if (this.dirty) {
      this.saveToDisk();
    }
    return { entriesUpdated };
  }

  getAllEntriesSummary(): Array<{
    key: string;
    kind: 'channel' | 'vod';
    name: string;
    serversCount: number;
    workingCount: number;
    updatedAt: string;
  }> {
    const out: Array<{
      key: string;
      kind: 'channel' | 'vod';
      name: string;
      serversCount: number;
      workingCount: number;
      updatedAt: string;
    }> = [];
    for (const entry of this.entries.values()) {
      const workingCount = entry.sources.filter(
        (s) => s.status === 'verified' || s.status === 'embed'
      ).length;
      out.push({
        key: entry.key,
        kind: entry.kind,
        name: entry.name,
        serversCount: entry.sources.length,
        workingCount,
        updatedAt: entry.updatedAt,
      });
    }
    return out.sort((a, b) => b.workingCount - a.workingCount);
  }

  reloadFromDisk(): ReturnType<StreamRegistryService['getStats']> {
    this.loadFromDisk();
    return this.getStats();
  }
}

export const streamRegistryService = new StreamRegistryService();

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => {
    streamRegistryService.saveToDisk();
  });
}
