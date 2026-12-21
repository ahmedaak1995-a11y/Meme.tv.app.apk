import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import shaka from 'shaka-player';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Gauge,
  Maximize,
  Minimize,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Scaling,
  SlidersHorizontal,
  Star,
  Tv,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { syncNativeKeepScreenOn, syncNativeLandscape } from '../utils/androidBridge';
import { MEME_ICON_SRC } from './MemeBrandMark';
import { useDeviceProfile } from '../hooks/useDeviceProfile';
import type { BroadcastChannel, QualityPreset, StreamSource } from '../types/broadcast';

interface QualityOption {
  id: number;
  label: string;
  height?: number;
}

type ManualQualityTier = 'all' | '4k' | 'fhd' | 'hd' | 'sd';

const MANUAL_QUALITY_TIERS: Array<{
  id: ManualQualityTier;
  label: string;
  subLabel: string;
}> = [
  { id: 'all', label: 'تلقائي', subLabel: 'الكل' },
  { id: '4k', label: '4K', subLabel: '2160p' },
  { id: 'fhd', label: 'Full HD', subLabel: '1080p' },
  { id: 'hd', label: 'HD', subLabel: '720p' },
  { id: 'sd', label: 'SD', subLabel: '480p' },
];

const QUALITY_PRESETS: Array<{ id: QualityPreset; label: string; hint: string }> = [
  { id: 'auto', label: 'تلقائي', hint: 'حسب سرعة الإنترنت' },
  { id: 'high', label: 'عالية', hint: 'أعلى دقة HD' },
  { id: 'medium', label: 'متوسطة', hint: 'جودة متوازنة' },
  { id: 'low', label: 'منخفضة', hint: 'للإنترنت الضعيف' },
];

const STORAGE_QUALITY_KEY = 'dramalive_quality_preset_v1';

function readStoredQualityPreset(fallback: QualityPreset = 'auto'): QualityPreset {
  try {
    const val = localStorage.getItem(STORAGE_QUALITY_KEY);
    if (val === 'auto' || val === 'high' || val === 'medium' || val === 'low') {
      return val;
    }
  } catch {
    // ignore storage errors
  }
  return fallback;
}

type PlayerEngine = 'official' | 'native';

function detectNetworkBandwidthMbps(): number {
  try {
    const nav = navigator as Navigator & {
      connection?: { downlink?: number; effectiveType?: string; saveData?: boolean };
    };
    const conn = nav.connection;
    if (!conn) return 5;
    if (conn.saveData) return 0.9;
    if (typeof conn.downlink === 'number' && Number.isFinite(conn.downlink) && conn.downlink > 0) {
      return conn.downlink;
    }
    switch (conn.effectiveType) {
      case 'slow-2g':
        return 0.25;
      case '2g':
        return 0.6;
      case '3g':
        return 1.8;
      case '4g':
        return 8;
      default:
        return 5;
    }
  } catch {
    return 5;
  }
}

function getNetworkOptimalPreset(downlinkMbps: number): QualityPreset {
  if (downlinkMbps < 1.2) return 'low';
  if (downlinkMbps < 3.8) return 'medium';
  return 'high';
}

function reportPlaybackOutcome(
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

interface VideoStageProps {
  channel: BroadcastChannel | null;
  customTitle?: string;
  customSubtitle?: string;
  isLiveStream?: boolean;
  sources: StreamSource[];
  activeSourceIndex: number;
  loadingStreams: boolean;
  isFavorite?: boolean;
  defaultQuality?: QualityPreset;
  antiFreezeEnabled?: boolean;
  dockChannels?: BroadcastChannel[];
  hasPrevChannel?: boolean;
  hasNextChannel?: boolean;
  onPrevChannel?: () => void;
  onNextChannel?: () => void;
  onSelectChannel?: (channel: BroadcastChannel) => void;
  onSelectSource: (index: number) => void;
  onRefreshStreams: () => void;
  onToggleFavorite?: (channelId: string) => void;
}

const BACKDROP_URL = '/assets/meme-intro-poster.jpg';

function buildOfficialWrapperSrc(
  source: StreamSource,
  muted: boolean,
  volume: number,
  qualityPreset: QualityPreset,
  antiFreezeEnabled: boolean,
  reloadNonce: number
): string {
  const params = new URLSearchParams();
  params.set('src', source.proxiedUrl);
  params.set('format', source.format);
  if (source.clearKey) {
    params.set('kid', source.clearKey.kidHex);
    params.set('key', source.clearKey.keyHex);
  }
  params.set('muted', muted ? '1' : '0');
  params.set('quality', qualityPreset);
  params.set('antifreeze', antiFreezeEnabled ? '1' : '0');
  params.set('vol', String(volume));
  params.set('r', String(reloadNonce));
  return `/official-player.html?${params.toString()}`;
}

function formatFriendlyError(rawReason: string): string {
  const lower = rawReason.toLowerCase();
  if (lower.includes('6007') || lower.includes('key') || lower.includes('drm')) {
    return 'المتصفح لم يتمكن من فك تشفير هذا البث، جرّب سيرفراً آخر.';
  }
  if (lower.includes('1001') || lower.includes('403') || lower.includes('manifest')) {
    return 'هذا السيرفر غير متاح حالياً من المصدر، اختر سيرفراً آخر أو أعد المحاولة.';
  }
  if (lower.includes('json') || lower.startsWith('{')) {
    return 'تعذر تشغيل هذا السيرفر، جرّب سيرفراً آخر.';
  }
  return 'تعذر تشغيل البث حالياً، اختر سيرفراً آخر أو أعد المحاولة.';
}

function getShortServerTag(src: StreamSource): string {
  const raw = (src.tag || '').trim();
  const merged = `${raw} ${src.label}`.toUpperCase();
  if (merged.includes('4K') || merged.includes('2160') || merged.includes('UHD')) return '4K';
  if (merged.includes('FHD') || merged.includes('1080')) return 'FHD';
  if (merged.includes('DLW')) return 'DLW';
  if (/\bDL\b/.test(merged)) return 'DL';
  if (src.clearKey || merged.includes('M+') || merged.includes('+M')) return 'M+';
  if (merged.includes('LOW') || merged.includes('240') || merged.includes('360')) return 'LOW';
  if (merged.includes('SD') || merged.includes('480')) return 'SD';
  if (merged.includes('HD') || merged.includes('720')) return 'HD';
  if (raw) return raw.slice(0, 5).toUpperCase();
  if (src.format === 'dash') return 'DASH';
  if (src.format === 'iframe') return 'WEB';
  if (src.format === 'audio') return 'FM';
  if (src.format === 'direct') return 'MP4';
  return 'HLS';
}

function getServerQualityBucket(src: StreamSource): Exclude<ManualQualityTier, 'all'> | null {
  if (src.qualityTier === '4k') return '4k';
  if (src.qualityTier === 'fhd') return 'fhd';
  if (src.qualityTier === 'hd') return 'hd';
  if (src.qualityTier === 'sd' || src.qualityTier === 'low') return 'sd';
  const tag = getShortServerTag(src);
  if (tag === '4K') return '4k';
  if (tag === 'FHD') return 'fhd';
  if (tag === 'HD') return 'hd';
  if (tag === 'SD' || tag === 'LOW') return 'sd';
  return null;
}

function heightToQualityBucket(height: number): Exclude<ManualQualityTier, 'all'> {
  if (height >= 2000) return '4k';
  if (height >= 950) return 'fhd';
  if (height >= 640) return 'hd';
  return 'sd';
}

export function VideoStage({
  channel,
  customTitle,
  customSubtitle,
  isLiveStream = true,
  sources,
  activeSourceIndex,
  loadingStreams,
  isFavorite = false,
  defaultQuality = 'auto',
  antiFreezeEnabled = true,
  dockChannels = [],
  hasPrevChannel = false,
  hasNextChannel = false,
  onPrevChannel,
  onNextChannel,
  onSelectChannel,
  onSelectSource,
  onRefreshStreams,
  onToggleFavorite,
}: VideoStageProps) {
  const stageShellRef = useRef<HTMLElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const officialFrameRef = useRef<HTMLIFrameElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const shakaRef = useRef<shaka.Player | null>(null);
  const activeDockCardRef = useRef<HTMLButtonElement | null>(null);
  const qualityMenuRef = useRef<HTMLDivElement>(null);
  const failedSourcesRef = useRef<Set<string>>(new Set());
  const engineFallbackTriedRef = useRef<Set<string>>(new Set());
  const autoRefreshedOnceRef = useRef<boolean>(false);
  const reportedOkRef = useRef<Set<string>>(new Set());

  const deviceProfile = useDeviceProfile();
  const deviceProfileRef = useRef(deviceProfile);
  deviceProfileRef.current = deviceProfile;
  const [networkMbps, setNetworkMbps] = useState<number>(() => detectNetworkBandwidthMbps());
  const [playerEngine, setPlayerEngine] = useState<PlayerEngine>('official');
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(0.9);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [videoFitCover, setVideoFitCover] = useState(false);
  const [qualityPreset, setQualityPreset] = useState<QualityPreset>(() =>
    readStoredQualityPreset(defaultQuality)
  );
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false);
  const [manualTier, setManualTier] = useState<ManualQualityTier>('all');
  const manualTierRef = useRef<ManualQualityTier>('all');
  manualTierRef.current = manualTier;
  const [streamError, setStreamError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [backdropFailed, setBackdropFailed] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);
  const [brokenDockLogos, setBrokenDockLogos] = useState<Record<string, true>>({});
  const [qualities, setQualities] = useState<QualityOption[]>([]);
  const [selectedQuality, setSelectedQuality] = useState<number>(-1);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [wmInset, setWmInset] = useState<{ top: number; right: number }>({ top: 12, right: 12 });

  // Anchor watermark inside actual video picture area (never inside black letterbox/pillarbox bars)
  const updateWatermarkInsets = useCallback(() => {
    const box = viewportRef.current;
    const vid = videoRef.current;
    if (!box) return;
    const vw = box.clientWidth || 1;
    const vh = box.clientHeight || 1;
    const margin = Math.max(10, Math.min(18, Math.round(Math.min(vw, vh) * 0.025)));
    if (!vid || !vid.videoWidth || !vid.videoHeight || videoFitCover) {
      setWmInset((prev) =>
        prev.top === margin && prev.right === margin ? prev : { top: margin, right: margin }
      );
      return;
    }
    const containerRatio = vw / vh;
    const videoRatio = vid.videoWidth / vid.videoHeight;
    let topInset = 0;
    let rightInset = 0;
    if (containerRatio > videoRatio) {
      rightInset = Math.max(0, (vw - vh * videoRatio) / 2);
    } else {
      topInset = Math.max(0, (vh - vw / videoRatio) / 2);
    }
    const nextTop = Math.round(topInset + margin);
    const nextRight = Math.round(rightInset + margin);
    setWmInset((prev) =>
      prev.top === nextTop && prev.right === nextRight ? prev : { top: nextTop, right: nextRight }
    );
  }, [videoFitCover]);

  useEffect(() => {
    updateWatermarkInsets();
    const box = viewportRef.current;
    const ro = box && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateWatermarkInsets) : null;
    if (ro && box) ro.observe(box);
    window.addEventListener('resize', updateWatermarkInsets);
    document.addEventListener('fullscreenchange', updateWatermarkInsets);
    const t = window.setInterval(updateWatermarkInsets, 1200);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', updateWatermarkInsets);
      document.removeEventListener('fullscreenchange', updateWatermarkInsets);
      window.clearInterval(t);
    };
  }, [updateWatermarkInsets]);

  useEffect(() => {
    const nav = navigator as Navigator & {
      connection?: EventTarget;
    };
    const handleConnChange = () => setNetworkMbps(detectNetworkBandwidthMbps());
    nav.connection?.addEventListener?.('change', handleConnChange);
    return () => nav.connection?.removeEventListener?.('change', handleConnChange);
  }, []);

  // Dynamically show ONLY working/verified servers (falling back safely if none verified) and rank by speed/network
  const rankedSources = useMemo(() => {
    if (sources.length === 0) return sources;
    const workingPool = sources.filter(
      (src) => src.status === 'verified' || src.status === 'embed'
    );
    const pool = workingPool.length > 0 ? workingPool : sources;
    if (pool.length <= 1) return pool;

    const isSlowNet = networkMbps < 1.8;
    const isMidNet = networkMbps >= 1.8 && networkMbps < 4.5;
    const score = (src: StreamSource): number => {
      let s = src.healthScore ?? (src.status === 'verified' ? 82 : src.status === 'embed' ? 56 : 36);
      const tag = getShortServerTag(src);
      if (isSlowNet) {
        if (tag === 'LOW') s += 26;
        else if (tag === 'SD') s += 18;
        else if (tag === '4K') s -= 24;
        else if (tag === 'FHD') s -= 14;
      } else if (isMidNet) {
        if (tag === 'HD' || tag === 'SD') s += 12;
        else if (tag === '4K') s -= 8;
      } else {
        if (tag === '4K') s += 16;
        else if (tag === 'FHD') s += 12;
        else if (tag === 'HD') s += 8;
      }
      if (typeof src.latencyMs === 'number' && src.latencyMs > 0) {
        s += Math.max(0, 14 - Math.round(src.latencyMs / 80));
      }
      if (failedSourcesRef.current.has(src.id)) {
        s -= 80;
      }
      return s;
    };
    return [...pool].sort((a, b) => score(b) - score(a));
  }, [sources, networkMbps]);

  const tierServerCounts = useMemo(() => {
    const counts: Record<Exclude<ManualQualityTier, 'all'>, number> = {
      '4k': 0,
      fhd: 0,
      hd: 0,
      sd: 0,
    };
    for (const src of rankedSources) {
      const bucket = getServerQualityBucket(src);
      if (bucket) counts[bucket] += 1;
    }
    return counts;
  }, [rankedSources]);

  const visibleServerEntries = useMemo(() => {
    const all = rankedSources.map((src, idx) => ({ src, idx }));
    if (manualTier === 'all') return all;
    const filtered = all.filter(
      ({ src, idx }) => idx === activeSourceIndex || getServerQualityBucket(src) === manualTier
    );
    return filtered.length > 0 ? filtered : all;
  }, [rankedSources, manualTier, activeSourceIndex]);

  const streamTierCounts = useMemo(() => {
    const set = new Set<Exclude<ManualQualityTier, 'all'>>();
    for (const q of qualities) {
      if (q.height && q.height > 0) {
        set.add(heightToQualityBucket(q.height));
      }
    }
    return set;
  }, [qualities]);

  const activeSource = rankedSources[activeSourceIndex] || sources[activeSourceIndex] || null;
  const activeSourceRef = useRef<StreamSource | null>(activeSource);
  activeSourceRef.current = activeSource;
  const effectiveQualityPreset: QualityPreset =
    qualityPreset === 'auto' ? getNetworkOptimalPreset(networkMbps) : qualityPreset;
  const qualityPresetRef = useRef<QualityPreset>(effectiveQualityPreset);
  qualityPresetRef.current = effectiveQualityPreset;
  const videoFitCoverRef = useRef<boolean>(videoFitCover);
  videoFitCoverRef.current = videoFitCover;
  const entryKey = channel?.id || customTitle || undefined;

  const displayTitle = customTitle || channel?.name || '';
  const hasActiveMedia = Boolean(channel || customTitle);

  const isRadioOrAudio =
    channel?.type === 'radio' || activeSource?.format === 'audio';

  // Automatic player engine detection per server
  useEffect(() => {
    if (!activeSource) return;
    if (activeSource.engine === 'native' || activeSource.engine === 'shaka' || activeSource.format === 'dash') {
      setPlayerEngine('native');
    } else if (activeSource.format === 'hls') {
      setPlayerEngine('official');
    }
  }, [activeSource?.id, activeSource?.engine, activeSource?.format]);

  const useOfficialEngine = Boolean(
    hasActiveMedia &&
      activeSource &&
      playerEngine === 'official' &&
      !isRadioOrAudio &&
      activeSource.format === 'hls'
  );

  useEffect(() => {
    setLogoFailed(false);
    setStreamError(null);
    setQualities([]);
    setSelectedQuality(-1);
    failedSourcesRef.current.clear();
    engineFallbackTriedRef.current.clear();
    reportedOkRef.current.clear();
    autoRefreshedOnceRef.current = false;
  }, [channel?.id, customTitle]);

  useEffect(() => {
    if (activeDockCardRef.current) {
      activeDockCardRef.current.scrollIntoView({
        behavior: 'smooth',
        inline: 'center',
        block: 'nearest',
      });
    }
  }, [channel?.id]);

  const tryFailoverOrError = useCallback(
    (reason: string, issueKind: 'fail_video' | 'fail_audio' | 'stall' = 'stall') => {
      const current = activeSourceRef.current;
      // Before dropping an HLS server completely, try switching between Official & Native playback engines once
      if (
        current &&
        current.format === 'hls' &&
        !engineFallbackTriedRef.current.has(current.id)
      ) {
        engineFallbackTriedRef.current.add(current.id);
        const nextEngine: PlayerEngine = useOfficialEngine ? 'native' : 'official';
        setStreamError('جارٍ تبديل محرك التشغيل تلقائياً لنفس السيرفر...');
        setPlayerEngine(nextEngine);
        return;
      }

      if (current) {
        failedSourcesRef.current.add(current.id);
        reportPlaybackOutcome(entryKey, current.id, issueKind);
      }

      // Find next untried healthy server
      const nextIdx = rankedSources.findIndex(
        (s, idx) => idx !== activeSourceIndex && !failedSourcesRef.current.has(s.id)
      );
      if (nextIdx !== -1) {
        setStreamError(
          `جارٍ الانتقال التلقائي إلى أسرع سيرفر بديل (${nextIdx + 1} من ${rankedSources.length})...`
        );
        onSelectSource(nextIdx);
        return;
      }

      // If all cached servers failed once, silently pull fresh links from source automatically
      if (!autoRefreshedOnceRef.current && hasActiveMedia) {
        autoRefreshedOnceRef.current = true;
        failedSourcesRef.current.clear();
        setStreamError('جارٍ تحديث روابط البث والسيرفرات تلقائياً من المصدر...');
        onRefreshStreams();
        return;
      }

      setIsBuffering(false);
      setStreamError(formatFriendlyError(reason));
    },
    [activeSourceIndex, rankedSources, onSelectSource, onRefreshStreams, hasActiveMedia, entryKey, useOfficialEngine]
  );

  useEffect(() => {
    const video = videoRef.current;
    if (video) {
      video.muted = isMuted;
      video.volume = volume;
    }
    if (useOfficialEngine && officialFrameRef.current?.contentWindow) {
      officialFrameRef.current.contentWindow.postMessage(
        { type: 'cmd:mute', muted: isMuted },
        window.location.origin
      );
      if (!isMuted) {
        officialFrameRef.current.contentWindow.postMessage(
          { type: 'cmd:volume', volume },
          window.location.origin
        );
      }
    }
  }, [isMuted, volume, useOfficialEngine]);

  useEffect(() => {
    if (useOfficialEngine && officialFrameRef.current?.contentWindow) {
      officialFrameRef.current.contentWindow.postMessage(
        { type: 'cmd:fit', fit: videoFitCover ? 'cover' : 'contain' },
        window.location.origin
      );
    }
  }, [videoFitCover, useOfficialEngine]);

  const applyNativeQualityPreset = useCallback((preset: QualityPreset) => {
    if (hlsRef.current) {
      const hls = hlsRef.current;
      const lvls = (hls.levels || [])
        .map((lvl, idx) => ({
          idx,
          height: lvl.height || 0,
          bitrate: lvl.bitrate || 0,
        }))
        .sort((a, b) => (a.height !== b.height ? a.height - b.height : a.bitrate - b.bitrate));

      if (preset === 'auto' || lvls.length === 0) {
        hls.autoLevelCapping = -1;
        hls.currentLevel = -1;
      } else if (preset === 'low') {
        hls.autoLevelCapping = lvls[0].idx;
        hls.currentLevel = lvls[0].idx;
      } else if (preset === 'medium') {
        const midIdx = lvls[Math.floor((lvls.length - 1) / 2)].idx;
        hls.autoLevelCapping = midIdx;
        hls.currentLevel = midIdx;
      } else if (preset === 'high') {
        const highIdx = lvls[lvls.length - 1].idx;
        hls.autoLevelCapping = -1;
        hls.currentLevel = highIdx;
      }
    } else if (shakaRef.current) {
      const shakaPlayer = shakaRef.current;
      if (preset === 'auto') {
        shakaPlayer.configure({ abr: { enabled: true } });
        return;
      }
      const tracks = [...shakaPlayer.getVariantTracks()].sort(
        (a, b) => (a.height || 0) - (b.height || 0) || (a.bandwidth || 0) - (b.bandwidth || 0)
      );
      if (tracks.length > 0) {
        const chosen =
          preset === 'low'
            ? tracks[0]
            : preset === 'medium'
              ? tracks[Math.floor((tracks.length - 1) / 2)]
              : tracks[tracks.length - 1];
        shakaPlayer.configure({ abr: { enabled: false } });
        shakaPlayer.selectVariantTrack(chosen, true);
      }
    }
  }, []);

  const applyNativeManualTier = useCallback((tier: ManualQualityTier) => {
    if (hlsRef.current) {
      const hls = hlsRef.current;
      const lvls = (hls.levels || [])
        .map((lvl, idx) => ({
          idx,
          height: lvl.height || 0,
          bitrate: lvl.bitrate || 0,
        }))
        .sort((a, b) => (a.height !== b.height ? a.height - b.height : a.bitrate - b.bitrate));

      if (tier === 'all' || lvls.length === 0) {
        hls.autoLevelCapping = -1;
        hls.currentLevel = -1;
        setSelectedQuality(-1);
        return;
      }

      let pick: (typeof lvls)[number] | undefined;
      if (tier === '4k') {
        pick = [...lvls].reverse().find((l) => l.height >= 2000) || lvls[lvls.length - 1];
      } else if (tier === 'fhd') {
        pick =
          [...lvls].reverse().find((l) => l.height >= 950 && l.height < 2000) ||
          [...lvls].reverse().find((l) => l.height >= 900) ||
          lvls[lvls.length - 1];
      } else if (tier === 'hd') {
        pick =
          [...lvls].reverse().find((l) => l.height >= 640 && l.height < 950) ||
          lvls[Math.floor((lvls.length - 1) / 2)];
      } else {
        pick = [...lvls].reverse().find((l) => l.height > 0 && l.height < 640) || lvls[0];
      }

      if (pick) {
        hls.autoLevelCapping = pick.idx;
        hls.currentLevel = pick.idx;
        setSelectedQuality(pick.idx);
      }
    } else if (shakaRef.current) {
      const shakaPlayer = shakaRef.current;
      if (tier === 'all') {
        shakaPlayer.configure({ abr: { enabled: true } });
        setSelectedQuality(-1);
        return;
      }
      const tracks = [...shakaPlayer.getVariantTracks()].sort(
        (a, b) => (a.height || 0) - (b.height || 0) || (a.bandwidth || 0) - (b.bandwidth || 0)
      );
      if (tracks.length > 0) {
        let pick: (typeof tracks)[number] | undefined;
        if (tier === '4k') {
          pick = [...tracks].reverse().find((t) => (t.height || 0) >= 2000) || tracks[tracks.length - 1];
        } else if (tier === 'fhd') {
          pick =
            [...tracks].reverse().find((t) => (t.height || 0) >= 950 && (t.height || 0) < 2000) ||
            tracks[tracks.length - 1];
        } else if (tier === 'hd') {
          pick =
            [...tracks].reverse().find((t) => (t.height || 0) >= 640 && (t.height || 0) < 950) ||
            tracks[Math.floor((tracks.length - 1) / 2)];
        } else {
          pick =
            [...tracks].reverse().find((t) => (t.height || 0) > 0 && (t.height || 0) < 640) ||
            tracks[0];
        }
        if (pick) {
          shakaPlayer.configure({ abr: { enabled: false } });
          shakaPlayer.selectVariantTrack(pick, true);
          setSelectedQuality(pick.id);
        }
      }
    }
  }, []);

  const handleSelectManualTier = useCallback(
    (tier: ManualQualityTier) => {
      setManualTier(tier);
      const mappedPreset: QualityPreset =
        tier === 'all' ? 'auto' : tier === '4k' || tier === 'fhd' ? 'high' : tier === 'hd' ? 'medium' : 'low';
      setQualityPreset(mappedPreset);

      // Switch to the highest-ranked working server matching the selected quality tier if needed
      if (tier !== 'all' && rankedSources.length > 0) {
        const currentBucket = activeSource ? getServerQualityBucket(activeSource) : null;
        if (currentBucket !== tier) {
          const matchingIdx = rankedSources.findIndex(
            (src) => getServerQualityBucket(src) === tier && !failedSourcesRef.current.has(src.id)
          );
          const fallbackIdx =
            matchingIdx !== -1
              ? matchingIdx
              : rankedSources.findIndex((src) => getServerQualityBucket(src) === tier);
          if (fallbackIdx !== -1 && fallbackIdx !== activeSourceIndex) {
            onSelectSource(fallbackIdx);
          }
        }
      }

      if (useOfficialEngine && officialFrameRef.current?.contentWindow) {
        officialFrameRef.current.contentWindow.postMessage(
          { type: 'cmd:quality-tier', tier },
          window.location.origin
        );
      } else {
        applyNativeManualTier(tier);
      }
    },
    [rankedSources, activeSource, activeSourceIndex, onSelectSource, useOfficialEngine, applyNativeManualTier]
  );

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_QUALITY_KEY, qualityPreset);
    } catch {
      // ignore storage errors
    }
    if (useOfficialEngine && officialFrameRef.current?.contentWindow) {
      officialFrameRef.current.contentWindow.postMessage(
        { type: 'cmd:quality', preset: qualityPreset },
        window.location.origin
      );
      if (manualTierRef.current !== 'all') {
        officialFrameRef.current.contentWindow.postMessage(
          { type: 'cmd:quality-tier', tier: manualTierRef.current },
          window.location.origin
        );
      }
    } else if (manualTierRef.current !== 'all') {
      applyNativeManualTier(manualTierRef.current);
    } else {
      applyNativeQualityPreset(qualityPreset);
    }
  }, [qualityPreset, useOfficialEngine, applyNativeQualityPreset, applyNativeManualTier]);

  useEffect(() => {
    if (!qualityMenuOpen) return;
    const handlePointerDown = (ev: MouseEvent) => {
      if (qualityMenuRef.current && !qualityMenuRef.current.contains(ev.target as Node)) {
        setQualityMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [qualityMenuOpen]);

  useEffect(() => {
    const handleFsChange = () => {
      const fs = Boolean(document.fullscreenElement);
      setIsFullscreen(fs);
      syncNativeLandscape(fs);
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  useEffect(() => {
    syncNativeKeepScreenOn(isPlaying);
    return () => syncNativeKeepScreenOn(false);
  }, [isPlaying]);

  useEffect(() => {
    if (!useOfficialEngine) return;

    setStreamError(null);
    setIsBuffering(true);

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || !event.data || typeof event.data !== 'object') {
        return;
      }
      const msg = event.data as {
        type?: string;
        reason?: string;
        kind?: 'fail_video' | 'fail_audio' | 'stall';
        levels?: Array<{ idx: number; height: number; bitrate: number }>;
      };
      if (msg.type === 'player:ready') {
        setIsBuffering(false);
        officialFrameRef.current?.contentWindow?.postMessage(
          { type: 'cmd:fit', fit: videoFitCoverRef.current ? 'cover' : 'contain' },
          window.location.origin
        );
        officialFrameRef.current?.contentWindow?.postMessage(
          { type: 'cmd:quality', preset: qualityPresetRef.current },
          window.location.origin
        );
        if (manualTierRef.current !== 'all') {
          officialFrameRef.current?.contentWindow?.postMessage(
            { type: 'cmd:quality-tier', tier: manualTierRef.current },
            window.location.origin
          );
        }
      } else if (msg.type === 'player:levels' && Array.isArray(msg.levels)) {
        const seenHeights = new Map<number, number>();
        msg.levels.forEach((lvl) => {
          if (lvl.height > 0 && !seenHeights.has(lvl.height)) {
            seenHeights.set(lvl.height, lvl.idx);
          }
        });
        setQualities(
          Array.from(seenHeights.entries())
            .sort((a, b) => b[0] - a[0])
            .map(([height, id]) => ({ id, label: `${height}p`, height }))
        );
      } else if (msg.type === 'player:playing') {
        setIsPlaying(true);
        setIsBuffering(false);
        setStreamError(null);
        const cur = activeSourceRef.current;
        if (cur && !reportedOkRef.current.has(cur.id)) {
          reportedOkRef.current.add(cur.id);
          reportPlaybackOutcome(entryKey, cur.id, 'ok');
        }
      } else if (msg.type === 'player:paused') {
        setIsPlaying(false);
      } else if (msg.type === 'player:buffering') {
        setIsBuffering(true);
      } else if (msg.type === 'player:engine-fallback') {
        setIsBuffering(false);
        setPlayerEngine('native');
      } else if (msg.type === 'player:media-issue') {
        if (msg.kind === 'fail_audio' && activeSourceRef.current) {
          reportPlaybackOutcome(entryKey, activeSourceRef.current.id, 'fail_audio');
          // Auto-switch away from audio-less server if another verified server exists
          tryFailoverOrError(msg.reason || 'تعذر تشغيل الصوت', 'fail_audio');
        } else if (msg.kind === 'fail_video') {
          tryFailoverOrError(msg.reason || 'تعذر عرض الصورة', 'fail_video');
        } else if (msg.kind === 'stall') {
          tryFailoverOrError(msg.reason || 'بطء استجابة السيرفر', 'stall');
        }
      } else if (msg.type === 'player:disconnected') {
        setIsBuffering(false);
        tryFailoverOrError(msg.reason || 'انقطاع البث', 'stall');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [useOfficialEngine, activeSource?.id, reloadNonce, tryFailoverOrError, entryKey]);

  const officialIframeSrc = useMemo(() => {
    if (!useOfficialEngine || !activeSource) return '';
    return buildOfficialWrapperSrc(
      activeSource,
      isMuted,
      volume,
      effectiveQualityPreset,
      antiFreezeEnabled,
      reloadNonce
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useOfficialEngine, activeSource?.id, reloadNonce, antiFreezeEnabled]);

  useEffect(() => {
    const video = videoRef.current;
    const source = activeSourceRef.current;

    const cleanupEngines = async () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (shakaRef.current) {
        try {
          await shakaRef.current.destroy();
        } catch {
          // ignore
        }
        shakaRef.current = null;
      }
      if (video) {
        video.removeAttribute('src');
        video.load();
      }
    };

    if (!video || !source || source.format === 'iframe' || useOfficialEngine) {
      void cleanupEngines();
      if (!useOfficialEngine) {
        setIsBuffering(false);
        setStreamError(null);
      }
      return;
    }

    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let startupTimer: ReturnType<typeof setTimeout> | null = null;
    let antiFreezeInterval: ReturnType<typeof setInterval> | null = null;
    let lastCurrentTime = -1;
    let frozenSecs = 0;
    let hasStarted = false;

    setStreamError(null);
    setIsBuffering(true);
    setIsPlaying(false);
    setQualities([]);
    setSelectedQuality(-1);

    const clearWatchTimers = () => {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (startupTimer) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }
      if (antiFreezeInterval) {
        clearInterval(antiFreezeInterval);
        antiFreezeInterval = null;
      }
    };

    startupTimer = setTimeout(() => {
      if (cancelled || hasStarted) return;
      if (video.currentTime > 0.2 && (isRadioOrAudio || video.videoWidth > 0)) {
        hasStarted = true;
        return;
      }
      tryFailoverOrError('بطء استجابة السيرفر الحالي', 'stall');
    }, 3600);

    if (antiFreezeEnabled) {
      antiFreezeInterval = setInterval(() => {
        if (cancelled || video.paused) return;
        const cur = video.currentTime;
        if (cur > 0.2 && (isRadioOrAudio || video.videoWidth > 0)) {
          hasStarted = true;
          if (startupTimer) {
            clearTimeout(startupTimer);
            startupTimer = null;
          }
          if (!reportedOkRef.current.has(source.id)) {
            reportedOkRef.current.add(source.id);
            reportPlaybackOutcome(entryKey, source.id, 'ok');
          }
        }
        if (lastCurrentTime >= 0 && Math.abs(cur - lastCurrentTime) < 0.05) {
          frozenSecs += 1;
          if (frozenSecs === 3) {
            setIsBuffering(true);
            try {
              if (video.seekable.length > 0) {
                const end = video.seekable.end(video.seekable.length - 1);
                if (Number.isFinite(end) && end - video.currentTime > 1.2) {
                  video.currentTime = Math.max(video.currentTime + 0.3, end - 2.5);
                }
              }
            } catch {
              // ignore
            }
            hlsRef.current?.startLoad(-1);
          } else if (frozenSecs === 8) {
            if (hlsRef.current) {
              hlsRef.current.recoverMediaError();
            }
          } else if (frozenSecs >= 14) {
            tryFailoverOrError('توقف التدفق من السيرفر الحالي');
          }
        } else {
          lastCurrentTime = cur;
          if (frozenSecs > 0) {
            frozenSecs = 0;
            setIsBuffering(false);
          }
        }
      }, 1000);
    }

    const onVideoPlaying = () => {
      frozenSecs = 0;
      setIsBuffering(false);
    };

    video.addEventListener('playing', onVideoPlaying);

    const startPlayback = async () => {
      await cleanupEngines();
      if (cancelled) return;

      const attemptPlay = () => {
        video.play().catch(() => {
          setIsBuffering(false);
        });
      };

      if (source.format === 'dash') {
        try {
          shaka.polyfill.installAll();
          if (!shaka.Player.isBrowserSupported()) {
            tryFailoverOrError('المتصفح لا يدعم DASH');
            return;
          }

          const player = new shaka.Player();
          await player.attach(video);
          if (cancelled) {
            await player.destroy();
            return;
          }
          shakaRef.current = player;

          if (source.clearKey) {
            player.configure({
              drm: {
                clearKeys: {
                  [source.clearKey.kidHex]: source.clearKey.keyHex,
                },
                preferredKeySystems: ['org.w3.clearkey'],
              },
            });
          }

          const initialPreset = qualityPresetRef.current;
          const prof = deviceProfileRef.current;
          player.configure({
            abr: {
              enabled: initialPreset === 'auto',
              defaultBandwidthEstimate:
                initialPreset === 'low' || prof.saveData
                  ? 180000
                  : initialPreset === 'medium'
                    ? 750000
                    : initialPreset === 'high' || prof.recommendedQualityCap === '4k'
                      ? 8500000
                      : 1600000,
              switchInterval: prof.device === 'mobile' ? 2.5 : 3,
              bandwidthDowngradeTarget: 0.85,
              bandwidthUpgradeTarget: 0.65,
              restrictToElementSize: initialPreset !== 'high' && prof.recommendedQualityCap !== '4k',
            },
            streaming: {
              bufferingGoal: Math.min(36, Math.max(16, Math.round(prof.recommendedBufferSeconds * 0.65))),
              rebufferingGoal: prof.device === 'mobile' ? 2 : 3,
              lowLatencyMode: false,
              retryParameters: {
                maxAttempts: 5,
                baseDelay: 600,
                backoffFactor: 1.5,
              },
            },
            preferredAudioLanguage: 'ar',
          });

          player.addEventListener('error', (event) => {
            if (cancelled) return;
            const detail = (event as unknown as { detail?: { code?: number } }).detail;
            tryFailoverOrError(`DASH ${detail?.code || ''}`.trim());
          });

          await player.load(source.proxiedUrl);
          if (!cancelled) {
            const tracks = player.getVariantTracks();
            if (manualTierRef.current !== 'all') {
              applyNativeManualTier(manualTierRef.current);
            } else {
              applyNativeQualityPreset(qualityPresetRef.current);
            }
            const seenHeights = new Map<number, number>();
            tracks.forEach((tr) => {
              if (tr.height && !seenHeights.has(tr.height)) {
                seenHeights.set(tr.height, tr.id);
              }
            });
            setQualities(
              Array.from(seenHeights.entries())
                .sort((a, b) => b[0] - a[0])
                .map(([height, id]) => ({ id, label: `${height}p`, height }))
            );
            setIsBuffering(false);
            attemptPlay();
          }
        } catch (err) {
          if (!cancelled) {
            const code = (err as { code?: number } | null)?.code;
            tryFailoverOrError(code ? `DASH ${code}` : 'DASH');
          }
        }
        return;
      }

      if (source.format === 'hls') {
        if (Hls.isSupported()) {
          const initialPreset = qualityPresetRef.current;
          const prof = deviceProfileRef.current;
          const isLowPreset = initialPreset === 'low' || prof.saveData;
          const bufTarget = prof.recommendedBufferSeconds;
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            startLevel: isLowPreset ? 0 : -1,
            abrEwmaDefaultEstimate: isLowPreset
              ? 180000
              : initialPreset === 'medium'
                ? 750000
                : initialPreset === 'high' || prof.recommendedQualityCap === '4k'
                  ? 8500000
                  : 1600000,
            abrBandWidthFactor: 0.78,
            abrBandWidthUpFactor: 0.62,
            abrEwmaFastLive: 2.5,
            abrEwmaSlowLive: 8.0,
            capLevelOnFPSDrop: true,
            capLevelToPlayerSize: initialPreset !== 'high' && prof.recommendedQualityCap !== '4k',
            backBufferLength: prof.device === 'mobile' ? 18 : 30,
            maxBufferLength: isLowPreset ? 22 : bufTarget,
            maxMaxBufferLength: isLowPreset ? 45 : Math.min(110, bufTarget * 2),
            maxBufferHole: 0.6,
            liveSyncDurationCount: prof.device === 'smart-tv' ? 3 : 2.5,
            liveMaxLatencyDurationCount: 8,
            highBufferWatchdogPeriod: 2,
            nudgeMaxRetry: 10,
            nudgeOffset: 0.25,
            manifestLoadingTimeOut: 9500,
            manifestLoadingMaxRetry: 3,
            manifestLoadingRetryDelay: 600,
            levelLoadingTimeOut: 12000,
            levelLoadingMaxRetry: 3,
            levelLoadingRetryDelay: 700,
            fragLoadingTimeOut: 16000,
            fragLoadingMaxRetry: 5,
            fragLoadingRetryDelay: 700,
            startFragPrefetch: true,
            audioPreference: { lang: 'ar' },
          });
          hlsRef.current = hls;

          let mediaRecoveryTries = 0;
          let networkRecoveryTries = 0;

          hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
            if (cancelled) return;
            if (manualTierRef.current !== 'all') {
              applyNativeManualTier(manualTierRef.current);
            } else {
              applyNativeQualityPreset(qualityPresetRef.current);
            }
            const seenHeights = new Map<number, number>();
            (data.levels || []).forEach((lvl, idx) => {
              if (lvl.height && !seenHeights.has(lvl.height)) {
                seenHeights.set(lvl.height, idx);
              }
            });
            setQualities(
              Array.from(seenHeights.entries())
                .sort((a, b) => b[0] - a[0])
                .map(([height, id]) => ({ id, label: `${height}p`, height }))
            );
            setIsBuffering(false);
            attemptPlay();
          });

          hls.on(Hls.Events.FRAG_BUFFERED, () => {
            if (!cancelled) {
              networkRecoveryTries = 0;
              mediaRecoveryTries = 0;
              frozenSecs = 0;
              setIsBuffering(false);
              setStreamError(null);
            }
          });

          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (cancelled || !data.fatal) return;

            if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveryTries < 3) {
              mediaRecoveryTries += 1;
              if (mediaRecoveryTries === 2) {
                hls.swapAudioCodec();
              }
              hls.recoverMediaError();
              return;
            }

            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRecoveryTries < 3) {
              networkRecoveryTries += 1;
              const delay = networkRecoveryTries === 1 ? 1000 : networkRecoveryTries === 2 ? 2200 : 4000;
              setIsBuffering(true);
              retryTimer = setTimeout(() => {
                if (!cancelled && hlsRef.current) {
                  hlsRef.current.startLoad(-1);
                }
              }, delay);
              return;
            }

            tryFailoverOrError(data.details || 'انقطاع البث');
          });

          hls.loadSource(source.proxiedUrl);
          hls.attachMedia(video);
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = source.proxiedUrl;
          video.load();
          attemptPlay();
        } else {
          tryFailoverOrError('تنسيق غير مدعوم');
        }
        return;
      }

      video.src = source.proxiedUrl;
      video.load();
      attemptPlay();
    };

    void startPlayback();

    return () => {
      cancelled = true;
      clearWatchTimers();
      video.removeEventListener('playing', onVideoPlaying);
      void cleanupEngines();
    };
  }, [
    channel?.id,
    customTitle,
    activeSource?.id,
    reloadNonce,
    useOfficialEngine,
    antiFreezeEnabled,
    tryFailoverOrError,
    applyNativeQualityPreset,
    applyNativeManualTier,
  ]);

  const togglePlay = useCallback(() => {
    if (useOfficialEngine && officialFrameRef.current?.contentWindow) {
      officialFrameRef.current.contentWindow.postMessage(
        { type: isPlaying ? 'cmd:pause' : 'cmd:play' },
        window.location.origin
      );
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }, [useOfficialEngine, isPlaying]);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => !prev);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = stageShellRef.current;
    const video = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (!document.fullscreenElement) {
      if (el?.requestFullscreen) {
        el.requestFullscreen().catch(() => {
          video?.webkitEnterFullscreen?.();
        });
      } else {
        video?.webkitEnterFullscreen?.();
      }
    } else {
      document.exitFullscreen?.().catch(() => undefined);
    }
  }, []);

  const handleQualityChange = useCallback((qualityId: number) => {
    setSelectedQuality(qualityId);
    if (hlsRef.current) {
      hlsRef.current.currentLevel = qualityId;
    } else if (shakaRef.current) {
      if (qualityId === -1) {
        shakaRef.current.configure({ abr: { enabled: true } });
      } else {
        const track = shakaRef.current.getVariantTracks().find((t) => t.id === qualityId);
        if (track) {
          shakaRef.current.configure({ abr: { enabled: false } });
          shakaRef.current.selectVariantTrack(track, true);
        }
      }
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        toggleMute();
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        setReloadNonce((n) => n + 1);
      } else if ((e.key === ' ' && target?.tagName !== 'BUTTON') || e.key === 'MediaPlayPause') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'PageUp' && onPrevChannel) {
        e.preventDefault();
        onPrevChannel();
      } else if (e.key === 'PageDown' && onNextChannel) {
        e.preventDefault();
        onNextChannel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleFullscreen, toggleMute, togglePlay, onPrevChannel, onNextChannel]);

  const isEmbedSource = activeSource?.format === 'iframe';

  return (
    <section
      ref={stageShellRef}
      id="broadcast-stage"
      className={`overflow-hidden bg-[#060608] border-y sm:border border-[#E50914]/35 shadow-[0_0_32px_-16px_rgba(229,9,20,0.65)] transition-all duration-200 ${
        isFullscreen ? 'flex h-screen w-screen flex-col' : 'sm:rounded-2xl'
      }`}
    >
      {/* Top Multi-Server & Quality Selector Bar (matching source 1 DL / 2 4K / 3 DLW / 4 / 5 M+ / 6 SD) */}
      <div className="flex items-center justify-between gap-2 bg-[#0D0D12] px-3 py-2 border-b border-white/10">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <button
            type="button"
            data-tv-focusable="true"
            onClick={onRefreshStreams}
            disabled={!hasActiveMedia}
            aria-label="تحديث السيرفرات"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/8 text-zinc-200 hover:bg-[#E50914] hover:text-white active:scale-95 transition-all disabled:opacity-40 tv-focus-target"
          >
            <RefreshCw
              className={`h-4 w-4 ${loadingStreams ? 'animate-spin text-[#FF3B47]' : ''}`}
            />
          </button>

          <span className="hidden sm:inline shrink-0 text-xs font-extrabold text-zinc-200">
            السيرفرات
          </span>

          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto py-0.5">
            {visibleServerEntries.length === 0 && hasActiveMedia ? (
              <span className="text-xs text-zinc-400">
                {loadingStreams ? 'جارٍ فحص وجلب السيرفرات الشغّالة...' : 'جارٍ البحث عن سيرفر بديل...'}
              </span>
            ) : (
              visibleServerEntries.map(({ src, idx }) => {
                const selected = idx === activeSourceIndex;
                const tag = getShortServerTag(src);
                const isUltra = tag === '4K' || tag === 'FHD';
                const isVerified = src.status === 'verified';
                return (
                  <button
                    key={src.id}
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => onSelectSource(idx)}
                    title={`سيرفر ${idx + 1} · ${tag}${src.latencyMs ? ` (${src.latencyMs}ms)` : ''}${isVerified ? ' · مفحوص وشغّال' : ''}`}
                    className={`relative flex shrink-0 items-center justify-center gap-1.5 rounded-xl border px-3 py-1.5 leading-none transition-all min-h-[38px] whitespace-nowrap active:scale-95 tv-focus-target ${
                      selected
                        ? 'border-[#FF1F2D] bg-[#E50914] text-white shadow-[0_0_18px_-5px_rgba(229,9,20,0.95)]'
                        : 'border-white/15 bg-[#121218] text-zinc-100 hover:border-[#E50914]/70 hover:bg-[#1D0E12] hover:text-white'
                    }`}
                  >
                    {isVerified && !selected && (
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.95)]"
                      />
                    )}
                    <span className="text-xs font-extrabold">
                      سيرفر <span className="font-mono-num">{idx + 1}</span>
                    </span>
                    <span
                      className={`rounded-md px-1.5 py-0.5 font-mono-num text-[9.5px] font-extrabold tracking-wide ${
                        selected
                          ? 'bg-black/25 text-white'
                          : isUltra
                            ? 'bg-[#E50914]/20 text-[#FF6B74]'
                            : 'bg-white/10 text-zinc-300'
                      }`}
                    >
                      {tag}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {displayTitle && (
            <div className="hidden md:flex flex-col items-end max-w-[200px] px-2">
              <span className="truncate text-xs font-bold text-slate-100 w-full text-left">
                {displayTitle}
              </span>
              {customSubtitle && (
                <span className="truncate text-[10px] text-slate-400 w-full text-left">
                  {customSubtitle}
                </span>
              )}
            </div>
          )}

          {onPrevChannel && (
            <button
              type="button"
              data-tv-focusable="true"
              onClick={onPrevChannel}
              disabled={!hasPrevChannel}
              aria-label="القناة السابقة"
              className="hidden sm:flex h-10 w-10 items-center justify-center rounded-xl bg-white/6 text-slate-200 hover:bg-white/15 disabled:opacity-30 tv-focus-target"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          )}

          {onNextChannel && (
            <button
              type="button"
              data-tv-focusable="true"
              onClick={onNextChannel}
              disabled={!hasNextChannel}
              aria-label="القناة التالية"
              className="hidden sm:flex h-10 w-10 items-center justify-center rounded-xl bg-white/6 text-slate-200 hover:bg-white/15 disabled:opacity-30 tv-focus-target"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}

          {channel && onToggleFavorite && (
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => onToggleFavorite(channel.id)}
              aria-label={isFavorite ? 'إزالة من المفضلة' : 'إضافة للمفضلة'}
              className={`flex h-10 w-10 items-center justify-center rounded-xl transition-colors tv-focus-target ${
                isFavorite
                  ? 'bg-[#E50914]/25 text-[#FF3B47]'
                  : 'bg-white/6 text-zinc-300 hover:bg-white/15 hover:text-white'
              }`}
            >
              <Star className={`h-4 w-4 ${isFavorite ? 'fill-[#FF3B47]' : ''}`} />
            </button>
          )}

          <div ref={qualityMenuRef} className="relative shrink-0">
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => setQualityMenuOpen((prev) => !prev)}
              aria-label="تحديد جودة البث يدوياً"
              aria-expanded={qualityMenuOpen}
              className={`flex h-10 items-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 tv-focus-target ${
                qualityPreset !== 'auto'
                  ? 'bg-[#E50914]/25 text-[#FF5560]'
                  : 'bg-white/6 text-zinc-200 hover:bg-white/15 hover:text-white'
              }`}
            >
              <Gauge className="h-4 w-4 shrink-0" />
              <span>
                {QUALITY_PRESETS.find((q) => q.id === qualityPreset)?.label || 'تلقائي'}
              </span>
            </button>

            {qualityMenuOpen && (
              <div
                role="menu"
                aria-label="جودة البث"
                className="absolute left-0 top-12 z-50 w-48 rounded-2xl border border-[#E50914]/35 bg-[#111117]/98 p-1.5 shadow-2xl backdrop-blur-md"
              >
                <div className="px-2.5 py-1.5 text-[11px] font-bold text-zinc-400">
                  جودة البث
                </div>
                {QUALITY_PRESETS.map((preset) => {
                  const selected = qualityPreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      onClick={() => {
                        setQualityPreset(preset.id);
                        setManualTier(
                          preset.id === 'auto'
                            ? 'all'
                            : preset.id === 'high'
                              ? 'fhd'
                              : preset.id === 'medium'
                                ? 'hd'
                                : 'sd'
                        );
                        setQualityMenuOpen(false);
                      }}
                      className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-right text-xs transition-colors ${
                        selected
                          ? 'bg-[#E50914] text-white font-bold'
                          : 'text-zinc-200 hover:bg-white/10'
                      }`}
                    >
                      <span>{preset.label}</span>
                      <span
                        className={`text-[10px] ${
                          selected ? 'text-white/85' : 'text-zinc-400'
                        }`}
                      >
                        {preset.hint}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => setVideoFitCover((prev) => !prev)}
            aria-label={videoFitCover ? 'عرض قياسي' : 'ملء الإطار'}
            title={videoFitCover ? 'عرض قياسي' : 'ملء الإطار'}
            className={`flex h-10 w-10 items-center justify-center rounded-xl transition-colors tv-focus-target ${
              videoFitCover
                ? 'bg-[#E50914]/25 text-[#FF5560]'
                : 'bg-white/6 text-zinc-200 hover:bg-white/15 hover:text-white'
            }`}
          >
            <Scaling className="h-4 w-4" />
          </button>

          <button
            type="button"
            data-tv-focusable="true"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'إنهاء ملء الشاشة' : 'ملء الشاشة'}
            className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/6 text-slate-200 hover:bg-white/15 hover:text-white tv-focus-target"
          >
            {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Edge-to-Edge Broadcast Viewport */}
      <div
        ref={viewportRef}
        className={`relative w-full overflow-hidden bg-black ${
          isFullscreen ? 'flex-1 min-h-0' : 'aspect-video'
        }`}
      >
        {(!hasActiveMedia || isRadioOrAudio) && !backdropFailed && (
          <img
            src={BACKDROP_URL}
            alt=""
            onError={() => setBackdropFailed(true)}
            className="absolute inset-0 h-full w-full object-cover opacity-30"
          />
        )}

        {/* Animated Top-Right Platform Brand Watermark anchored strictly inside the video frame */}
        {!useOfficialEngine && (
          <div
            aria-hidden="true"
            style={{ top: `${wmInset.top}px`, right: `${wmInset.right}px` }}
            className="pointer-events-none select-none absolute z-30 flex items-center gap-0 flex-row transition-[top,right] duration-150"
          >
            <img
              src={MEME_ICON_SRC}
              alt=""
              className="meme-wm-icon relative z-10 h-7 w-7 sm:h-8 sm:w-8 shrink-0 rounded-lg object-cover ring-1 ring-[#E50914]/70"
            />
            <div className="meme-wm-text-wrap -mr-1.5 pr-3 pl-2.5 py-0.5 rounded-l-lg bg-gradient-to-l from-[#060608]/80 via-[#060608]/55 to-transparent backdrop-blur-[2px]">
              <div className="flex items-baseline gap-1.5 leading-none">
                <span className="meme-wm-title font-display text-sm sm:text-base font-extrabold tracking-tight">
                  ميمي
                </span>
                <span className="font-mono-num text-[9px] sm:text-[10px] font-bold tracking-[0.18em] text-[#FF4D58] drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]">
                  MEME
                </span>
              </div>
            </div>
          </div>
        )}

        <video
          ref={videoRef}
          playsInline
          autoPlay
          onClick={togglePlay}
          onPlay={() => {
            setIsPlaying(true);
            setIsBuffering(false);
          }}
          onPause={() => setIsPlaying(false)}
          onWaiting={() => setIsBuffering(true)}
          onCanPlay={() => setIsBuffering(false)}
          onError={() => {
            if (activeSource && activeSource.format !== 'hls' && activeSource.format !== 'dash') {
              tryFailoverOrError('تعذر تشغيل البث');
            }
          }}
          className={`relative z-10 h-full w-full cursor-pointer ${
            videoFitCover ? 'object-cover' : 'object-contain'
          } ${
            !hasActiveMedia || isEmbedSource || isRadioOrAudio || useOfficialEngine
              ? 'opacity-0 pointer-events-none'
              : 'opacity-100'
          }`}
        />

        {hasActiveMedia && useOfficialEngine && officialIframeSrc && (
          <iframe
            ref={officialFrameRef}
            key={`official_${activeSource?.id}_${reloadNonce}`}
            src={officialIframeSrc}
            title={displayTitle}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            className="absolute inset-0 z-20 h-full w-full border-0 bg-black"
          />
        )}

        {hasActiveMedia && isEmbedSource && activeSource && (
          <iframe
            key={`${activeSource.id}_${reloadNonce}`}
            src={activeSource.proxiedUrl}
            title={displayTitle}
            sandbox="allow-scripts allow-same-origin allow-presentation"
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="no-referrer"
            className="relative z-20 h-full w-full border-0 bg-black"
          />
        )}

        {channel && isRadioOrAudio && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center p-6 text-center bg-gradient-to-t from-black/85 via-black/45 to-black/55">
            <div className="mb-3 flex h-20 w-20 items-center justify-center rounded-2xl bg-[#121218]/90 border border-[#E50914]/45">
              {channel.logoUrl && !logoFailed ? (
                <img
                  src={channel.logoUrl}
                  alt={channel.name}
                  referrerPolicy="no-referrer"
                  onError={() => setLogoFailed(true)}
                  className="h-14 w-14 object-contain"
                />
              ) : (
                <Radio className="h-9 w-9 text-[#FF3B47]" />
              )}
            </div>
            <h2 className="font-display text-lg font-bold text-white sm:text-2xl">
              {channel.name}
            </h2>
            <p className="mt-1 text-xs sm:text-sm text-[#FF5560]">
              {isPlaying ? 'البث الإذاعي يعمل الآن' : 'اضغط تشغيل للاستماع'}
            </p>
          </div>
        )}

        {!hasActiveMedia && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center p-6 text-center bg-black/45">
            <Tv className="mb-3 h-10 w-10 text-[#FF3B47]" />
            <h2 className="font-display text-lg font-bold text-white sm:text-xl">
              اختر قناة أو حلقة للمشاهدة
            </h2>
          </div>
        )}

        {hasActiveMedia && !streamError && (loadingStreams || (isBuffering && !useOfficialEngine)) && !isEmbedSource && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/40">
            <div className="flex items-center gap-2 rounded-xl bg-[#0D0D12]/90 border border-[#E50914]/35 px-4 py-2 text-xs font-semibold text-white">
              <RefreshCw className="h-4 w-4 animate-spin text-[#FF3B47]" />
              <span>جارٍ تحميل البث...</span>
            </div>
          </div>
        )}

        {streamError && (
          <div className="absolute inset-x-3 top-3 z-30 flex items-center justify-between gap-3 rounded-xl bg-[#120A0C]/95 border border-[#FF1F2D]/45 px-3.5 py-2.5 text-xs text-zinc-100">
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="h-4 w-4 shrink-0 text-[#FF3B47]" />
              <span className="truncate">{streamError}</span>
            </div>
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              className="shrink-0 rounded-lg bg-[#E50914] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#FF1F2D]"
            >
              إعادة المحاولة
            </button>
          </div>
        )}

        {hasActiveMedia && !isEmbedSource && !useOfficialEngine && (
          <div className="absolute inset-x-0 bottom-0 z-30 flex items-center justify-between gap-2 bg-gradient-to-t from-black/90 via-black/55 to-transparent px-3 pb-2.5 pt-8 sm:px-4">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-tv-focusable="true"
                onClick={togglePlay}
                aria-label={isPlaying ? 'إيقاف' : 'تشغيل'}
                className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#E50914] text-white hover:bg-[#FF1F2D] tv-focus-target"
              >
                {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              </button>

              {isLiveStream && (
                <span className="hidden sm:inline-flex items-center gap-1.5 px-2 text-xs font-bold text-white">
                  <span className="h-2 w-2 rounded-full bg-[#FF1F2D]" />
                  <span>LIVE</span>
                </span>
              )}

              <button
                type="button"
                data-tv-focusable="true"
                onClick={toggleMute}
                aria-label={isMuted ? 'إلغاء الكتم' : 'كتم'}
                className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 text-white hover:bg-white/20 tv-focus-target"
              >
                {isMuted || volume === 0 ? (
                  <VolumeX className="h-4 w-4" />
                ) : (
                  <Volume2 className="h-4 w-4" />
                )}
              </button>

              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={(e) => {
                  const v = Number.parseFloat(e.target.value);
                  setVolume(v);
                  setIsMuted(v === 0);
                }}
                aria-label="الصوت"
                className="hidden w-20 accent-[#E50914] sm:block"
              />
            </div>

            <div className="flex items-center gap-1.5">
              {qualities.length > 1 && (
                <label className="flex h-10 items-center gap-1.5 rounded-xl bg-white/10 px-2.5 text-xs text-white">
                  <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[#FF3B47]" />
                  <select
                    value={selectedQuality}
                    onChange={(e) => handleQualityChange(Number.parseInt(e.target.value, 10))}
                    aria-label="الجودة"
                    className="cursor-pointer bg-transparent text-xs font-mono-num text-white focus:outline-none"
                  >
                    <option value={-1} className="bg-[#121826] text-white">
                      تلقائي
                    </option>
                    {qualities.map((q) => (
                      <option key={q.id} value={q.id} className="bg-[#121826] text-white">
                        {q.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <button
                type="button"
                data-tv-focusable="true"
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? 'إنهاء ملء الشاشة' : 'ملء الشاشة'}
                className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 text-white hover:bg-white/20 tv-focus-target"
              >
                {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Interactive Manual Quality Filter Bar (Auto / 4K / Full HD / HD / SD) */}
      {hasActiveMedia && !isRadioOrAudio && (
        <div
          aria-label="مرشح جودة البث"
          className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-[#0B0B10] px-3 py-2.5 sm:px-4"
        >
          <div className="flex items-center gap-2 text-xs text-zinc-300 shrink-0">
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#FF3B47] shrink-0" />
            <span className="font-bold whitespace-nowrap">جودة البث</span>
            {activeSource && (
              <>
                <span aria-hidden="true" className="text-zinc-600">
                  ·
                </span>
                <span className="font-mono-num text-[11px] text-zinc-400 whitespace-nowrap">
                  سيرفر {activeSourceIndex + 1} / {getShortServerTag(activeSource)}
                </span>
              </>
            )}
            {activeSource?.format === 'hls' && (
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() =>
                  setPlayerEngine((prev) => (prev === 'official' ? 'native' : 'official'))
                }
                aria-label="تبديل محرك المشغل"
                title="تبديل محرك التشغيل لنفس السيرفر"
                className="flex min-h-[34px] items-center gap-1 rounded-lg border border-white/12 bg-white/6 px-2.5 py-1 text-[11px] font-bold text-zinc-200 hover:border-[#E50914]/60 hover:bg-[#1B1014] hover:text-white whitespace-nowrap shrink-0 transition-colors tv-focus-target"
              >
                <span>المشغل: {playerEngine === 'official' ? 'الرئيسي' : 'مباشر'}</span>
              </button>
            )}
          </div>

          <div
            role="group"
            aria-label="اختيار دقة البث يدوياً"
            className="no-scrollbar flex items-center gap-1.5 overflow-x-auto py-0.5"
          >
            {MANUAL_QUALITY_TIERS.map((tier) => {
              const selected = manualTier === tier.id;
              const srvCount = tier.id === 'all' ? rankedSources.length : tierServerCounts[tier.id];
              const hasStreamTrack = tier.id !== 'all' && streamTierCounts.has(tier.id);
              const available = tier.id === 'all' || srvCount > 0 || hasStreamTrack;
              return (
                <button
                  key={tier.id}
                  type="button"
                  data-tv-focusable="true"
                  aria-pressed={selected}
                  onClick={() => handleSelectManualTier(tier.id)}
                  className={`flex min-h-[44px] sm:min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold leading-none whitespace-nowrap transition-all duration-150 active:scale-[0.97] tv-focus-target ${
                    selected
                      ? 'border-[#FF1F2D] bg-[#E50914] text-white shadow-[0_0_16px_-6px_rgba(229,9,20,0.9)]'
                      : available
                        ? 'border-white/12 bg-[#121218] text-zinc-100 hover:border-[#E50914]/60 hover:bg-[#1B1014] hover:text-white'
                        : 'border-white/8 bg-[#0E0E13] text-zinc-400 hover:border-white/20 hover:text-zinc-200'
                  }`}
                >
                  <span className={tier.id !== 'all' ? 'font-mono-num tracking-wide' : ''}>
                    {tier.label}
                  </span>
                  {tier.id !== 'all' && (
                    <span
                      className={`font-mono-num tabular-nums text-[10px] ${
                        selected ? 'text-white/85' : 'text-zinc-400'
                      }`}
                    >
                      {srvCount > 0 ? `${srvCount}` : tier.subLabel}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Horizontal Quick-Channel Switch Dock */}
      {dockChannels.length > 0 && onSelectChannel && (
        <div className="border-t border-white/10 bg-[#08080C] px-2.5 py-2.5">
          <div className="no-scrollbar flex items-stretch gap-2 overflow-x-auto pb-0.5">
            {dockChannels.slice(0, 40).map((ch) => {
              const selected = channel?.id === ch.id;
              return (
                <button
                  key={`dock_${ch.topicId}_${ch.id}`}
                  ref={selected ? activeDockCardRef : null}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => onSelectChannel(ch)}
                  className={`flex w-28 sm:w-32 shrink-0 flex-col overflow-hidden rounded-xl border transition-all text-center tv-focus-target ${
                    selected
                      ? 'border-[#FF1F2D] bg-[#E50914] text-white shadow-[0_0_20px_-6px_rgba(229,9,20,0.95)]'
                      : 'border-white/10 bg-[#121218] text-zinc-200 hover:border-[#E50914]/60 hover:bg-[#1B1216]'
                  }`}
                >
                  <div
                    className={`flex h-14 w-full items-center justify-center p-2 ${
                      selected ? 'bg-black/20' : 'bg-[#07070A]'
                    }`}
                  >
                    {ch.logoUrl && !brokenDockLogos[ch.id] ? (
                      <img
                        src={ch.logoUrl}
                        alt={ch.name}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setBrokenDockLogos((prev) =>
                            prev[ch.id] ? prev : { ...prev, [ch.id]: true }
                          )
                        }
                        className="max-h-10 max-w-[78%] object-contain"
                      />
                    ) : ch.type === 'radio' ? (
                      <Radio className="h-6 w-6 opacity-75" />
                    ) : (
                      <Tv className="h-6 w-6 opacity-75" />
                    )}
                  </div>
                  <div className="px-2 py-1.5">
                    <span className="block truncate text-[11px] font-bold text-white">
                      {ch.name}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
