import type { StreamSource } from '../../types/broadcast';
import type {
  AdaptiveManifestLevel,
  QualityTier,
  QualityTierSummary,
  RankedServerEntry,
} from './playerTypes';

export const TIER_META: Array<{ id: QualityTier; label: string; subLabel: string }> = [
  { id: 'all', label: 'تلقائي', subLabel: 'ABR' },
  { id: '4k', label: '4K', subLabel: '2160p' },
  { id: 'fhd', label: 'FHD', subLabel: '1080p' },
  { id: 'hd', label: 'HD', subLabel: '720p' },
  { id: 'sd', label: 'SD', subLabel: '480p' },
  { id: 'low', label: 'LOW', subLabel: '360p' },
];

export const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

export function classifyTierFromHeight(height: number): Exclude<QualityTier, 'all'> {
  if (height >= 2000) return '4k';
  if (height >= 1000) return 'fhd';
  if (height >= 680) return 'hd';
  if (height >= 440) return 'sd';
  return 'low';
}

export function classifyTierFromSource(source: StreamSource): Exclude<QualityTier, 'all'> | 'auto' {
  if (source.resolution) {
    const match = source.resolution.match(/x(\d{3,4})/i);
    if (match) {
      const h = Number.parseInt(match[1], 10);
      if (Number.isFinite(h) && h > 0) return classifyTierFromHeight(h);
    }
  }
  if (source.qualityTier && source.qualityTier !== 'auto') {
    return source.qualityTier;
  }
  const merged = `${source.tag || ''} ${source.label || ''}`.toUpperCase();
  if (merged.includes('4K') || merged.includes('2160') || merged.includes('UHD')) return '4k';
  if (merged.includes('FHD') || merged.includes('1080')) return 'fhd';
  if (merged.includes('LOW') || merged.includes('240') || merged.includes('360') || merged.includes('144')) {
    return 'low';
  }
  if (/\bSD\b/.test(merged) || merged.includes('480') || merged.includes('576')) return 'sd';
  if (/\bHD\b/.test(merged) || merged.includes('720')) return 'hd';
  return 'auto';
}

function tierWeight(tier: Exclude<QualityTier, 'all'> | 'auto'): number {
  switch (tier) {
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
      return 2.5;
  }
}

export function rankServersAdaptive(
  sources: StreamSource[],
  failedIds: ReadonlySet<string>
): RankedServerEntry[] {
  const mapped: RankedServerEntry[] = sources.map((source, originalIndex) => {
    const isVerified = source.status === 'verified';
    const isEmbed = source.status === 'embed' || source.format === 'iframe';
    const isFailed = failedIds.has(source.id);
    const tier = classifyTierFromSource(source);

    let score = 0;
    if (isVerified) score += 120;
    else if (isEmbed) score += 70;
    else score += 25;

    if (typeof source.healthScore === 'number') score += source.healthScore * 0.6;
    if (typeof source.speedScore === 'number') score += source.speedScore * 0.35;
    if (typeof source.latencyMs === 'number' && source.latencyMs > 0) {
      score += Math.max(-25, 35 - source.latencyMs / 25);
    }
    score += tierWeight(tier) * 4;
    if (source.format === 'hls') score += 8;
    else if (source.format === 'dash') score += 6;
    if (isFailed) score -= 220;

    return {
      source,
      originalIndex,
      displayNumber: originalIndex + 1,
      tier,
      isVerified,
      isEmbed,
      isFailed,
      rankScore: score,
    };
  });

  mapped.sort((a, b) => b.rankScore - a.rankScore || a.originalIndex - b.originalIndex);
  return mapped.map((entry, idx) => ({ ...entry, displayNumber: idx + 1 }));
}

export function buildQualityTierSummaries(
  sources: StreamSource[],
  manifestLevels: AdaptiveManifestLevel[]
): QualityTierSummary[] {
  const manifestTiers = new Set(manifestLevels.map((lvl) => lvl.tier));
  return TIER_META.map((meta) => {
    if (meta.id === 'all') {
      const verifiedCount = sources.filter((s) => s.status === 'verified' || s.status === 'embed').length;
      return {
        tier: 'all',
        label: meta.label,
        subLabel: meta.subLabel,
        serverCount: sources.length,
        verifiedCount,
        inActiveManifest: manifestLevels.length > 0,
        available: sources.length > 0,
      };
    }
    const matching = sources.filter((s) => classifyTierFromSource(s) === meta.id);
    const verifiedCount = matching.filter((s) => s.status === 'verified').length;
    const inActiveManifest = manifestTiers.has(meta.id);
    return {
      tier: meta.id,
      label: meta.label,
      subLabel: meta.subLabel,
      serverCount: matching.length,
      verifiedCount,
      inActiveManifest,
      available: matching.length > 0 || inActiveManifest,
    };
  });
}

export function detectNetworkBandwidthMbps(): number {
  try {
    const nav = navigator as Navigator & {
      connection?: { downlink?: number; effectiveType?: string; saveData?: boolean };
    };
    const conn = nav.connection;
    if (!conn) return 6;
    if (conn.saveData) return 1.0;
    if (typeof conn.downlink === 'number' && Number.isFinite(conn.downlink) && conn.downlink > 0) {
      return conn.downlink;
    }
    switch (conn.effectiveType) {
      case 'slow-2g':
        return 0.3;
      case '2g':
        return 0.7;
      case '3g':
        return 2.0;
      case '4g':
        return 10;
      default:
        return 6;
    }
  } catch {
    return 6;
  }
}

export function formatBitrate(kbps: number): string {
  if (!Number.isFinite(kbps) || kbps <= 0) return '';
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(1)} Mbps`;
  return `${Math.round(kbps)} kbps`;
}

export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function formatSourceQualityBadge(source: StreamSource): string {
  if (source.resolution) {
    const match = source.resolution.match(/x(\d{3,4})/i);
    if (match) {
      const h = Number.parseInt(match[1], 10);
      if (h >= 2000) return '4K';
      if (h >= 1000) return 'FHD';
      if (h >= 680) return 'HD';
      if (h >= 440) return 'SD';
      return `${h}p`;
    }
  }
  const tier = classifyTierFromSource(source);
  if (tier !== 'auto') return tier.toUpperCase();
  if (source.tag && source.tag.trim()) return source.tag.toUpperCase();
  return source.format.toUpperCase();
}

export function reportPlaybackOutcome(
  entryKey: string | undefined,
  sourceId: string | undefined,
  outcome: 'ok' | 'fail_video' | 'fail_audio' | 'stall'
): void {
  if (!entryKey || !sourceId) return;
  try {
    void fetch('/api/registry/outcome', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entryKey, sourceId, outcome }),
    }).catch(() => undefined);
  } catch {
    // non-fatal telemetry
  }
}

export function clampBrightness(val: number): number {
  if (!Number.isFinite(val)) return 100;
  return Math.max(50, Math.min(140, Math.round(val / 10) * 10));
}

export function findBrightnessClass(val: number): string {
  switch (clampBrightness(val)) {
    case 50:
      return 'brightness-50';
    case 60:
      return 'brightness-[0.6]';
    case 70:
      return 'brightness-[0.7]';
    case 80:
      return 'brightness-[0.8]';
    case 90:
      return 'brightness-90';
    case 110:
      return 'brightness-[1.1]';
    case 120:
      return 'brightness-[1.2]';
    case 130:
      return 'brightness-[1.3]';
    case 140:
      return 'brightness-[1.4]';
    default:
      return 'brightness-100';
  }
}
