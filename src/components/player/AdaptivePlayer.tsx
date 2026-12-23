import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import shaka from 'shaka-player';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Layers,
  Lock,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Scaling,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Sun,
  Tv,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import { syncNativeKeepScreenOn, syncNativeLandscape } from '../../utils/androidBridge';
import { useDeviceProfile } from '../../hooks/useDeviceProfile';
import { MEME_ICON_SRC } from '../MemeBrandMark';
import {
  PLAYBACK_SPEEDS,
  buildQualityTierSummaries,
  clampBrightness,
  classifyTierFromHeight,
  detectNetworkBandwidthMbps,
  findBrightnessClass,
  formatBitrate,
  formatClock,
  formatSourceQualityBadge,
  rankServersAdaptive,
  reportPlaybackOutcome,
} from './playerHelpers';
import type {
  AdaptiveManifestLevel,
  AdaptivePlayerProps,
  LiveTelemetry,
  QualityTier,
} from './playerTypes';

const STORAGE_AUTO_HEAL_KEY = 'eileen_player_auto_heal_v2';
const STORAGE_BRIGHTNESS_KEY = 'eileen_player_brightness_v2';
const STORAGE_VOLUME_KEY = 'eileen_player_volume_v2';

function readBoolStorage(key: string, fallback: boolean): boolean {
  try {
    const val = localStorage.getItem(key);
    if (val === '0') return false;
    if (val === '1') return true;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function readNumStorage(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const n = Number.parseFloat(raw);
      if (Number.isFinite(n)) return n;
    }
  } catch {
    // ignore storage errors
  }
  return fallback;
}

const INITIAL_TELEMETRY: LiveTelemetry = {
  bandwidthMbps: 0,
  bitrateKbps: 0,
  resolutionWidth: 0,
  resolutionHeight: 0,
  fps: 0,
  bufferAheadSec: 0,
  latencyMs: 0,
  stalled: false,
  engineLabel: '—',
};

export function AdaptivePlayer({
  channel,
  customTitle,
  customSubtitle,
  isLiveStream = true,
  sources,
  activeSourceIndex,
  loadingStreams,
  isFavorite = false,
  defaultQuality = 'auto',
  antiFreezeEnabled: propAntiFreeze = true,
  hasPrevChannel = false,
  hasNextChannel = false,
  onPrevChannel,
  onNextChannel,
  onSelectSource,
  onRefreshStreams,
  onSilentRefreshStreams,
  onToggleFavorite,
}: AdaptivePlayerProps) {
  const deviceProfile = useDeviceProfile();
  const deviceProfileRef = useRef(deviceProfile);
  deviceProfileRef.current = deviceProfile;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const shakaRef = useRef<shaka.Player | null>(null);
  const controlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedVodTimeRef = useRef(0);
  const lastEntryKeyRef = useRef<string>('');
  const reportedOkRef = useRef<Set<string>>(new Set());
  const autoZeroRescueRef = useRef<string>('');
  const exhaustedRescueRef = useRef<string>('');
  const pinnedSourceRef = useRef<AdaptivePlayerProps['sources'][number] | null>(null);
  const pinnedEntryKeyRef = useRef<string>('');
  const [pinnedSourceId, setPinnedSourceId] = useState<string>('');

  const [failedIds, setFailedIds] = useState<Set<string>>(() => new Set());
  const failedIdsRef = useRef(failedIds);
  failedIdsRef.current = failedIds;

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(() =>
    Math.max(0, Math.min(1, readNumStorage(STORAGE_VOLUME_KEY, 1)))
  );
  const [playbackRate, setPlaybackRate] = useState(1);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [videoFitCover, setVideoFitCover] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pipSupported, setPipSupported] = useState(false);
  const [brightness, setBrightness] = useState(() =>
    clampBrightness(readNumStorage(STORAGE_BRIGHTNESS_KEY, 100))
  );
  const [autoHeal, setAutoHeal] = useState(() =>
    readBoolStorage(STORAGE_AUTO_HEAL_KEY, propAntiFreeze)
  );
  const autoHealRef = useRef(autoHeal);
  autoHealRef.current = autoHeal;

  const [controlsVisible, setControlsVisible] = useState(true);
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false);
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
  const [serversExpanded, setServersExpanded] = useState(false);
  const [isManualRefreshing, setIsManualRefreshing] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [manifestLevels, setManifestLevels] = useState<AdaptiveManifestLevel[]>([]);
  const [selectedTier, setSelectedTier] = useState<QualityTier>(() => {
    if (defaultQuality === 'high') return 'fhd';
    if (defaultQuality === 'medium') return 'hd';
    if (defaultQuality === 'low') return 'sd';
    return 'all';
  });
  const selectedTierRef = useRef<QualityTier>(selectedTier);
  selectedTierRef.current = selectedTier;

  const [selectedLevelId, setSelectedLevelId] = useState<number>(-1);
  const selectedLevelIdRef = useRef<number>(-1);
  selectedLevelIdRef.current = selectedLevelId;

  const [activeLevelHeight, setActiveLevelHeight] = useState<number>(0);
  const [telemetry, setTelemetry] = useState<LiveTelemetry>(INITIAL_TELEMETRY);

  const titleText = customTitle || channel?.name || 'اختر قناة أو عملاً للمشاهدة';
  const subtitleText =
    customSubtitle || (channel ? (channel.type === 'radio' ? 'بث إذاعي مباشر' : 'بث مباشر') : '');
  const entryKey = channel?.id || customTitle || '';
  const hasActiveMedia = Boolean(channel || customTitle);
  // Strict server pinning: keep the smoothly playing server locked even if background updates reorder or temporarily drop it
  const pinnedActiveSource =
    pinnedSourceRef.current && pinnedEntryKeyRef.current === entryKey
      ? sources.find(
          (s) =>
            s.id === pinnedSourceRef.current?.id ||
            (pinnedSourceRef.current?.proxiedUrl &&
              s.proxiedUrl === pinnedSourceRef.current.proxiedUrl)
        ) || pinnedSourceRef.current
      : null;
  const activeSource = pinnedActiveSource ?? sources[activeSourceIndex] ?? sources[0] ?? null;
  const isRadioOrAudio = channel?.type === 'radio' || activeSource?.format === 'audio';
  const isEmbedSource = activeSource?.format === 'iframe';

  const rankedServers = useMemo(
    () => rankServersAdaptive(sources, failedIds),
    [sources, failedIds]
  );

  const qualitySummaries = useMemo(
    () => buildQualityTierSummaries(sources, manifestLevels),
    [sources, manifestLevels]
  );

  const verifiedCount = useMemo(
    () => sources.filter((s) => s.status === 'verified' || s.status === 'embed').length,
    [sources]
  );

  const showNotice = useCallback((msg: string, durationMs = 2800) => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    setStatusNotice(msg);
    noticeTimerRef.current = setTimeout(() => {
      setStatusNotice(null);
    }, durationMs);
  }, []);

  const bumpControls = useCallback(() => {
    setControlsVisible(true);
    if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
    if (isPlaying && !qualityMenuOpen && !settingsMenuOpen && !streamError) {
      controlsTimerRef.current = setTimeout(() => {
        setControlsVisible(false);
      }, 3400);
    }
  }, [isPlaying, qualityMenuOpen, settingsMenuOpen, streamError]);

  useEffect(() => {
    setPipSupported(
      typeof document !== 'undefined' &&
        'pictureInPictureEnabled' in document &&
        Boolean((document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled)
    );
  }, []);

  useEffect(() => {
    if (qualityMenuOpen || settingsMenuOpen || !isPlaying || streamError) {
      setControlsVisible(true);
      if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
    } else {
      bumpControls();
    }
  }, [qualityMenuOpen, settingsMenuOpen, isPlaying, streamError, bumpControls]);

  // Reset per-channel state ONLY when switching to a genuinely different channel/VOD item
  useEffect(() => {
    if (lastEntryKeyRef.current === entryKey) return;
    lastEntryKeyRef.current = entryKey;
    pinnedSourceRef.current = null;
    pinnedEntryKeyRef.current = entryKey;
    setPinnedSourceId('');
    savedVodTimeRef.current = 0;
    reportedOkRef.current.clear();
    exhaustedRescueRef.current = '';
    setFailedIds(new Set());
    setStreamError(null);
    setStatusNotice(null);
    setManifestLevels([]);
    setSelectedLevelId(-1);
    setActiveLevelHeight(0);
    setDuration(0);
    setCurrentTime(0);
    setIsBuffering(Boolean(entryKey));
    setQualityMenuOpen(false);
    setSettingsMenuOpen(false);
    setServersExpanded(false);
    setTelemetry(INITIAL_TELEMETRY);
  }, [entryKey]);

  // Automatic zero-server rescue from upstream source when a channel opens empty
  useEffect(() => {
    if (!entryKey || loadingStreams || sources.length > 0 || !onSilentRefreshStreams) return;
    if (autoZeroRescueRef.current === entryKey) return;
    autoZeroRescueRef.current = entryKey;
    showNotice('جارٍ جلب السيرفرات لحظياً من المصدر...', 3500);
    void onSilentRefreshStreams();
  }, [entryKey, loadingStreams, sources.length, onSilentRefreshStreams, showNotice]);

  // Keep screen awake inside Android WebView wrapper while playing
  useEffect(() => {
    syncNativeKeepScreenOn(isPlaying);
    return () => syncNativeKeepScreenOn(false);
  }, [isPlaying]);

  // Track fullscreen state
  useEffect(() => {
    const onFsChange = () => {
      const active = Boolean(document.fullscreenElement);
      setIsFullscreen(active);
      syncNativeLandscape(active);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Cleanup helpers
  const destroyEngines = useCallback(async () => {
    if (hlsRef.current) {
      try {
        hlsRef.current.destroy();
      } catch {
        // ignore
      }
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
  }, []);

  // Sync volume, mute, playback rate onto native media element
  useEffect(() => {
    const el = isRadioOrAudio ? audioRef.current : videoRef.current;
    if (!el) return;
    el.muted = isMuted;
    el.volume = volume;
    if (!isLiveStream) {
      el.playbackRate = playbackRate;
    }
  }, [isMuted, volume, playbackRate, isRadioOrAudio, isLiveStream]);

  // Apply manifest ABR level selection onto active hls.js or shaka-player instance
  const applyManifestTierOrLevel = useCallback(
    (tier: QualityTier, exactLevelId = -1) => {
      const hls = hlsRef.current;
      if (hls && hls.levels && hls.levels.length > 0) {
        if (exactLevelId >= 0 && exactLevelId < hls.levels.length) {
          hls.currentLevel = exactLevelId;
          hls.loadLevel = exactLevelId;
          setActiveLevelHeight(hls.levels[exactLevelId]?.height || 0);
          return true;
        }
        if (tier === 'all') {
          hls.currentLevel = -1;
          hls.loadLevel = -1;
          return true;
        }
        const candidates = hls.levels
          .map((lvl, idx) => ({ idx, height: lvl.height || 0 }))
          .filter((item) => item.height > 0 && classifyTierFromHeight(item.height) === tier)
          .sort((a, b) => b.height - a.height);
        if (candidates.length > 0) {
          hls.currentLevel = candidates[0].idx;
          hls.loadLevel = candidates[0].idx;
          setActiveLevelHeight(candidates[0].height);
          return true;
        }
        return false;
      }

      const shakaPlayer = shakaRef.current;
      if (shakaPlayer) {
        const tracks = shakaPlayer.getVariantTracks();
        if (exactLevelId >= 0) {
          const match = tracks.find((t) => t.id === exactLevelId);
          if (match) {
            shakaPlayer.configure({ abr: { enabled: false } });
            shakaPlayer.selectVariantTrack(match, true);
            setActiveLevelHeight(match.height || 0);
            return true;
          }
        }
        if (tier === 'all') {
          shakaPlayer.configure({ abr: { enabled: true } });
          return true;
        }
        const matchingTracks = tracks
          .filter((t) => t.height && classifyTierFromHeight(t.height) === tier)
          .sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bandwidth || 0) - (a.bandwidth || 0));
        if (matchingTracks.length > 0) {
          shakaPlayer.configure({ abr: { enabled: false } });
          shakaPlayer.selectVariantTrack(matchingTracks[0], true);
          setActiveLevelHeight(matchingTracks[0].height || 0);
          return true;
        }
        return false;
      }
      return false;
    },
    []
  );

  // Adaptive seamless failover to next healthy server
  const handleFailover = useCallback(
    (reason: string, outcome: 'fail_video' | 'fail_audio' | 'stall' = 'fail_video') => {
      const current = pinnedSourceRef.current ?? sources[activeSourceIndex];
      // Unpin broken server so failover can cleanly switch to the next healthy server
      pinnedSourceRef.current = null;
      setPinnedSourceId('');
      const nextFailed = new Set(failedIdsRef.current);
      if (current) {
        nextFailed.add(current.id);
        reportPlaybackOutcome(entryKey, current.id, outcome);
      }
      setFailedIds(nextFailed);

      if (!autoHealRef.current) {
        setIsBuffering(false);
        setStreamError(reason || 'تعذر تشغيل السيرفر الحالي');
        return;
      }

      const targetTier = selectedTierRef.current;
      const rankedCandidates = rankServersAdaptive(sources, nextFailed).filter(
        (entry) =>
          !nextFailed.has(entry.source.id) &&
          (!current || entry.source.id !== current.id) &&
          entry.originalIndex !== activeSourceIndex
      );

      // Prefer a healthy server matching the user's locked quality tier first
      const preferredCandidate =
        targetTier !== 'all'
          ? rankedCandidates.find((entry) => entry.tier === targetTier && entry.isVerified) ||
            rankedCandidates.find((entry) => entry.tier === targetTier) ||
            rankedCandidates[0]
          : rankedCandidates[0];

      if (preferredCandidate) {
        setStreamError(null);
        setIsBuffering(true);
        const tierLabel = formatSourceQualityBadge(preferredCandidate.source);
        showNotice(`تحويل تلقائي إلى سيرفر ${preferredCandidate.displayNumber} · ${tierLabel}`, 2800);
        onSelectSource(preferredCandidate.originalIndex);
        return;
      }

      // All current servers failed: run one silent upstream rescue fetch before giving up
      if (onSilentRefreshStreams && exhaustedRescueRef.current !== entryKey) {
        exhaustedRescueRef.current = entryKey;
        setStreamError(null);
        setIsBuffering(true);
        showNotice('جارٍ البحث لحظياً عن سيرفرات محدثة من المصدر...', 4000);
        void Promise.resolve(onSilentRefreshStreams()).then((updated) => {
          if (updated) {
            setFailedIds(new Set());
            setReloadNonce((n) => n + 1);
          } else {
            setIsBuffering(false);
            setStreamError('لا يوجد سيرفر نشط حالياً من المصدر لهذه القناة');
          }
        });
        return;
      }

      setIsBuffering(false);
      setStreamError('لا يوجد سيرفر نشط حالياً لهذه القناة — اضغط تحديث السيرفرات');
    },
    [sources, activeSourceIndex, entryKey, onSelectSource, onSilentRefreshStreams, showNotice]
  );

  // Primary direct native playback engine (HLS.js + Shaka DASH/ClearKey + Native HTML5)
  useEffect(() => {
    const source = activeSource;
    const mediaEl = isRadioOrAudio ? audioRef.current : videoRef.current;
    if (!source || !mediaEl || source.format === 'iframe') {
      void destroyEngines();
      if (source?.format === 'iframe') {
        setIsBuffering(false);
        setStreamError(null);
        setTelemetry((prev) => ({ ...prev, engineLabel: 'Embed' }));
      }
      return;
    }

    let cancelled = false;
    let hasStarted = false;
    let frozenSecs = 0;
    let lastCurrentTime = -1;
    let startupTimer: ReturnType<typeof setTimeout> | null = null;
    let watchdogTimer: ReturnType<typeof setInterval> | null = null;

    setStreamError(null);
    setIsBuffering(true);
    setManifestLevels([]);
    setActiveLevelHeight(0);
    setTelemetry((prev) => ({
      ...INITIAL_TELEMETRY,
      latencyMs: source.latencyMs || prev.latencyMs || 0,
      engineLabel:
        source.format === 'hls'
          ? 'HLS ABR'
          : source.format === 'dash'
            ? 'DASH ABR'
            : source.format === 'audio'
              ? 'Audio'
              : 'MP4',
    }));

    const clearTimers = () => {
      if (startupTimer) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }
      if (watchdogTimer) {
        clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
    };

    const markReady = () => {
      if (cancelled) return;
      hasStarted = true;
      frozenSecs = 0;
      setIsBuffering(false);
      setStreamError(null);
      if (startupTimer) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }
      // Lock/pin this exact server once smooth playback is confirmed so live refreshes never interrupt it
      if (pinnedSourceRef.current?.id !== source.id || pinnedEntryKeyRef.current !== entryKey) {
        pinnedSourceRef.current = source;
        pinnedEntryKeyRef.current = entryKey;
        setPinnedSourceId(source.id);
      }
      if (!reportedOkRef.current.has(source.id)) {
        reportedOkRef.current.add(source.id);
        reportPlaybackOutcome(entryKey, source.id, 'ok');
      }
    };

    startupTimer = setTimeout(() => {
      if (!cancelled && !hasStarted && !mediaEl.paused) {
        handleFailover('تأخر استجابة السيرفر الحالي', 'stall');
      }
    }, isLiveStream ? 11_000 : 14_000);

    // Real-time anti-freeze watchdog + live bitrate/buffer telemetry (every 1s)
    watchdogTimer = setInterval(() => {
      if (cancelled) return;
      const cur = mediaEl.currentTime || 0;
      const videoEl = mediaEl as HTMLVideoElement;
      const hasFrame = isRadioOrAudio || (videoEl.videoWidth > 0 && videoEl.videoHeight > 0);

      if (!isLiveStream && Number.isFinite(mediaEl.duration) && mediaEl.duration > 0) {
        setDuration(mediaEl.duration);
        setCurrentTime(cur);
        if (cur > 1) savedVodTimeRef.current = cur;
      }

      if (!mediaEl.paused && cur > 0.15 && hasFrame) {
        markReady();
      }

      // Compute buffer ahead
      let bufferAheadSec = 0;
      try {
        for (let i = 0; i < mediaEl.buffered.length; i += 1) {
          const s = mediaEl.buffered.start(i);
          const e = mediaEl.buffered.end(i);
          if (cur >= s - 0.6 && cur <= e + 0.6) {
            bufferAheadSec = Math.max(0, Math.round((e - cur) * 10) / 10);
            break;
          }
        }
      } catch {
        // ignore
      }

      // Detect stall / freeze while playing
      if (!mediaEl.paused && (isLiveStream || !mediaEl.ended)) {
        if (lastCurrentTime >= 0 && Math.abs(cur - lastCurrentTime) < 0.04) {
          frozenSecs += 1;
          if (autoHealRef.current) {
            if (frozenSecs === 3) {
              setIsBuffering(true);
              if (isLiveStream && mediaEl.seekable.length > 0) {
                try {
                  const end = mediaEl.seekable.end(mediaEl.seekable.length - 1);
                  if (Number.isFinite(end) && end - cur > 2.2) {
                    mediaEl.currentTime = Math.max(cur + 0.5, end - 2.6);
                  }
                } catch {
                  // ignore
                }
              }
              hlsRef.current?.startLoad(isLiveStream ? -1 : Math.max(0, cur));
            } else if (frozenSecs === 7 && hlsRef.current) {
              hlsRef.current.recoverMediaError();
            } else if (frozenSecs >= (isLiveStream ? 11 : 14)) {
              handleFailover('توقف التدفق من السيرفر الحالي', 'stall');
              return;
            }
          }
        } else {
          lastCurrentTime = cur;
          frozenSecs = 0;
          if (hasStarted) setIsBuffering(false);
        }

        if (!isRadioOrAudio && hasStarted && cur > 2.5 && videoEl.videoWidth === 0) {
          handleFailover('تعذر عرض الصورة في السيرفر الحالي', 'fail_video');
          return;
        }
      }

      // Live throughput / bitrate / resolution telemetry
      let bwMbps = 0;
      let bitrateKbps = 0;
      let resolutionWidth = isRadioOrAudio ? 0 : videoEl.videoWidth || 0;
      let resolutionHeight = isRadioOrAudio ? 0 : videoEl.videoHeight || 0;
      let fps = 0;

      if (hlsRef.current) {
        const hls = hlsRef.current;
        if (Number.isFinite(hls.bandwidthEstimate) && hls.bandwidthEstimate > 0) {
          bwMbps = Math.round((hls.bandwidthEstimate / 1_000_000) * 100) / 100;
        }
        const lvlIdx = hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel;
        const lvl = hls.levels?.[lvlIdx];
        if (lvl) {
          if (lvl.bitrate > 0) bitrateKbps = Math.round(lvl.bitrate / 1000);
          if (lvl.height > 0 && !resolutionHeight) resolutionHeight = lvl.height;
          if (lvl.width > 0 && !resolutionWidth) resolutionWidth = lvl.width;
          if (lvl.frameRate && lvl.frameRate > 0) fps = Math.round(lvl.frameRate);
          if (lvl.height > 0) setActiveLevelHeight(lvl.height);
        }
      } else if (shakaRef.current) {
        const stats = shakaRef.current.getStats();
        if (stats.estimatedBandwidth > 0) {
          bwMbps = Math.round((stats.estimatedBandwidth / 1_000_000) * 100) / 100;
        }
        if (stats.streamBandwidth > 0) {
          bitrateKbps = Math.round(stats.streamBandwidth / 1000);
        }
        if (stats.height > 0) {
          resolutionHeight = stats.height;
          setActiveLevelHeight(stats.height);
        }
        if (stats.width > 0) resolutionWidth = stats.width;
      }

      if (bwMbps <= 0) bwMbps = Math.round(detectNetworkBandwidthMbps() * 100) / 100;

      setTelemetry({
        bandwidthMbps: bwMbps,
        bitrateKbps: bitrateKbps || source.bitrateKbps || 0,
        resolutionWidth,
        resolutionHeight,
        fps,
        bufferAheadSec,
        latencyMs: source.latencyMs || 0,
        stalled: frozenSecs >= 2 || (hasStarted && bufferAheadSec < 0.7),
        engineLabel:
          source.format === 'hls'
            ? 'HLS ABR'
            : source.format === 'dash'
              ? 'DASH ABR'
              : source.format === 'audio'
                ? 'Audio'
                : 'MP4',
      });
    }, 1000);

    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onPlaying = () => {
      frozenSecs = 0;
      setIsPlaying(true);
      setIsBuffering(false);
    };
    const onWaiting = () => {
      if (hasStarted) setIsBuffering(true);
    };
    const onLoadedMetadata = () => {
      if (!isLiveStream && savedVodTimeRef.current > 2 && mediaEl.duration > savedVodTimeRef.current + 2) {
        try {
          mediaEl.currentTime = savedVodTimeRef.current;
        } catch {
          // ignore
        }
      }
      if (!isLiveStream && Number.isFinite(mediaEl.duration)) {
        setDuration(mediaEl.duration);
      }
    };

    mediaEl.addEventListener('play', onPlay);
    mediaEl.addEventListener('pause', onPause);
    mediaEl.addEventListener('playing', onPlaying);
    mediaEl.addEventListener('waiting', onWaiting);
    mediaEl.addEventListener('loadedmetadata', onLoadedMetadata);

    const startPlayback = async () => {
      await destroyEngines();
      if (cancelled) return;

      const attemptPlay = () => {
        mediaEl.play().catch(() => {
          setIsBuffering(false);
        });
      };

      // 1) DASH via Shaka Player (supports ClearKey DRM)
      if (source.format === 'dash') {
        try {
          shaka.polyfill.installAll();
          if (!shaka.Player.isBrowserSupported()) {
            handleFailover('المتصفح لا يدعم صيغة DASH');
            return;
          }
          const player = new shaka.Player();
          await player.attach(mediaEl);
          if (cancelled) {
            await player.destroy();
            return;
          }
          shakaRef.current = player;

          if (source.clearKey) {
            player.configure({
              drm: {
                clearKeys: { [source.clearKey.kidHex]: source.clearKey.keyHex },
                preferredKeySystems: ['org.w3.clearkey'],
              },
            });
          }

          const prof = deviceProfileRef.current;
          player.configure({
            abr: {
              enabled: selectedTierRef.current === 'all' && selectedLevelIdRef.current < 0,
              defaultBandwidthEstimate:
                prof.saveData ? 350_000 : prof.recommendedQualityCap === '4k' ? 9_500_000 : 3_200_000,
              switchInterval: prof.device === 'mobile' ? 2 : 2.5,
              bandwidthDowngradeTarget: 0.85,
              bandwidthUpgradeTarget: 0.65,
              restrictToElementSize: selectedTierRef.current === 'all',
            },
            streaming: {
              bufferingGoal: Math.min(30, Math.max(12, Math.round(prof.recommendedBufferSeconds * 0.55))),
              rebufferingGoal: 2,
              lowLatencyMode: isLiveStream,
              retryParameters: { maxAttempts: 4, baseDelay: 400, backoffFactor: 1.4 },
            },
            preferredAudioLanguage: 'ar',
          });

          player.addEventListener('error', (event) => {
            if (cancelled) return;
            const detail = (event as unknown as { detail?: { code?: number } }).detail;
            handleFailover(`خطأ DASH ${detail?.code || ''}`.trim());
          });

          await player.load(source.proxiedUrl);
          if (cancelled) return;

          const tracks = player.getVariantTracks();
          const byHeight = new Map<number, AdaptiveManifestLevel>();
          tracks.forEach((tr) => {
            if (!tr.height) return;
            const kbps = tr.bandwidth ? Math.round(tr.bandwidth / 1000) : undefined;
            const existing = byHeight.get(tr.height);
            if (!existing || (kbps ?? 0) > (existing.bitrateKbps ?? 0)) {
              byHeight.set(tr.height, {
                id: tr.id,
                height: tr.height,
                width: tr.width || undefined,
                bitrateKbps: kbps,
                fps: tr.frameRate ? Math.round(tr.frameRate) : undefined,
                label: `${tr.height}p`,
                tier: classifyTierFromHeight(tr.height),
              });
            }
          });
          setManifestLevels(Array.from(byHeight.values()).sort((a, b) => b.height - a.height));

          if (selectedTierRef.current !== 'all') {
            applyManifestTierOrLevel(selectedTierRef.current, selectedLevelIdRef.current);
          }
          attemptPlay();
        } catch (err) {
          if (!cancelled) {
            const code = (err as { code?: number } | null)?.code;
            handleFailover(code ? `تعذر تشغيل DASH (${code})` : 'تعذر تشغيل DASH');
          }
        }
        return;
      }

      // 2) HLS via hls.js (with native Safari HLS fallback)
      if (source.format === 'hls') {
        if (Hls.isSupported()) {
          const prof = deviceProfileRef.current;
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            startLevel: -1,
            abrEwmaDefaultEstimate: prof.saveData
              ? 400_000
              : prof.recommendedQualityCap === '4k'
                ? 9_500_000
                : 3_000_000,
            abrBandWidthFactor: 0.8,
            abrBandWidthUpFactor: 0.65,
            abrEwmaFastLive: 2.0,
            abrEwmaSlowLive: 6.5,
            capLevelOnFPSDrop: true,
            capLevelToPlayerSize: selectedTierRef.current === 'all' && prof.recommendedQualityCap !== '4k',
            backBufferLength: prof.device === 'mobile' ? 16 : 24,
            maxBufferLength: Math.min(36, Math.max(16, prof.recommendedBufferSeconds)),
            maxMaxBufferLength: 68,
            maxBufferHole: 0.5,
            liveSyncDurationCount: isLiveStream ? (prof.device === 'smart-tv' ? 3 : 2.5) : undefined,
            liveMaxLatencyDurationCount: isLiveStream ? 8 : undefined,
            highBufferWatchdogPeriod: 2,
            nudgeMaxRetry: 8,
            manifestLoadingTimeOut: 7500,
            manifestLoadingMaxRetry: 3,
            manifestLoadingRetryDelay: 400,
            levelLoadingTimeOut: 9000,
            levelLoadingMaxRetry: 3,
            fragLoadingTimeOut: 12000,
            fragLoadingMaxRetry: 4,
            startFragPrefetch: true,
            testBandwidth: true,
            audioPreference: { lang: 'ar' },
          });
          hlsRef.current = hls;

          let mediaRecoveries = 0;
          let networkRecoveries = 0;

          hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
            if (cancelled) return;
            const byHeight = new Map<number, AdaptiveManifestLevel>();
            (data.levels || []).forEach((lvl, idx) => {
              if (!lvl.height) return;
              const kbps = lvl.bitrate ? Math.round(lvl.bitrate / 1000) : undefined;
              const existing = byHeight.get(lvl.height);
              if (!existing || (kbps ?? 0) > (existing.bitrateKbps ?? 0)) {
                byHeight.set(lvl.height, {
                  id: idx,
                  height: lvl.height,
                  width: lvl.width || undefined,
                  bitrateKbps: kbps,
                  fps: lvl.frameRate ? Math.round(lvl.frameRate) : undefined,
                  label: `${lvl.height}p`,
                  tier: classifyTierFromHeight(lvl.height),
                });
              }
            });
            setManifestLevels(Array.from(byHeight.values()).sort((a, b) => b.height - a.height));
            if (selectedTierRef.current !== 'all' || selectedLevelIdRef.current >= 0) {
              applyManifestTierOrLevel(selectedTierRef.current, selectedLevelIdRef.current);
            }
            attemptPlay();
          });

          hls.on(Hls.Events.LEVEL_SWITCHED, (_evt, data) => {
            if (cancelled) return;
            const lvl = hls.levels?.[data.level];
            if (lvl?.height) setActiveLevelHeight(lvl.height);
          });

          hls.on(Hls.Events.FRAG_BUFFERED, () => {
            if (!cancelled) {
              networkRecoveries = 0;
              mediaRecoveries = 0;
              frozenSecs = 0;
              setIsBuffering(false);
              setStreamError(null);
            }
          });

          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (cancelled || !data.fatal) return;
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 3) {
              mediaRecoveries += 1;
              if (mediaRecoveries === 2) hls.swapAudioCodec();
              hls.recoverMediaError();
              return;
            }
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRecoveries < 2) {
              networkRecoveries += 1;
              hls.startLoad(isLiveStream ? -1 : undefined);
              return;
            }
            handleFailover('انقطع الاتصال بالسيرفر الحالي');
          });

          hls.loadSource(source.proxiedUrl);
          hls.attachMedia(mediaEl);
          return;
        }

        if (mediaEl.canPlayType('application/vnd.apple.mpegurl')) {
          mediaEl.src = source.proxiedUrl;
          attemptPlay();
          return;
        }
        handleFailover('المتصفح لا يدعم تشغيل HLS');
        return;
      }

      // 3) Direct MP4 / Audio streams
      mediaEl.src = source.proxiedUrl;
      const onError = () => {
        if (!cancelled) handleFailover('تعذر تشغيل هذا الرابط المباشر');
      };
      mediaEl.addEventListener('error', onError, { once: true });
      attemptPlay();
    };

    void startPlayback();

    return () => {
      cancelled = true;
      clearTimers();
      mediaEl.removeEventListener('play', onPlay);
      mediaEl.removeEventListener('pause', onPause);
      mediaEl.removeEventListener('playing', onPlaying);
      mediaEl.removeEventListener('waiting', onWaiting);
      mediaEl.removeEventListener('loadedmetadata', onLoadedMetadata);
      void destroyEngines();
      try {
        mediaEl.pause();
        mediaEl.removeAttribute('src');
        mediaEl.load();
      } catch {
        // ignore
      }
    };
  }, [
    activeSource?.id,
    activeSource?.proxiedUrl,
    activeSource?.format,
    isRadioOrAudio,
    isLiveStream,
    reloadNonce,
    entryKey,
    destroyEngines,
    applyManifestTierOrLevel,
    handleFailover,
  ]);

  // Actions
  const togglePlay = useCallback(() => {
    const el = isRadioOrAudio ? audioRef.current : videoRef.current;
    if (!el || isEmbedSource) return;
    if (el.paused) {
      el.play().catch(() => undefined);
    } else {
      el.pause();
    }
    bumpControls();
  }, [isRadioOrAudio, isEmbedSource, bumpControls]);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      if (!next && volume === 0) setVolume(0.8);
      return next;
    });
    bumpControls();
  }, [volume, bumpControls]);

  const handleVolumeChange = useCallback(
    (nextVal: number) => {
      const clamped = Math.max(0, Math.min(1, nextVal));
      setVolume(clamped);
      setIsMuted(clamped === 0);
      try {
        localStorage.setItem(STORAGE_VOLUME_KEY, String(clamped));
      } catch {
        // ignore
      }
      bumpControls();
    },
    [bumpControls]
  );

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch {
      // ignore fullscreen restrictions
    }
  }, []);

  const togglePiP = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !pipSupported || isEmbedSource || isRadioOrAudio) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await video.requestPictureInPicture();
      }
    } catch {
      // ignore PiP restrictions
    }
  }, [pipSupported, isEmbedSource, isRadioOrAudio]);

  const jumpToLiveEdge = useCallback(() => {
    const el = isRadioOrAudio ? audioRef.current : videoRef.current;
    if (!el || !isLiveStream) return;
    if (el.seekable.length > 0) {
      const end = el.seekable.end(el.seekable.length - 1);
      if (Number.isFinite(end)) {
        el.currentTime = Math.max(0, end - 1.5);
        showNotice('تمت العودة إلى البث المباشر', 1800);
      }
    }
    hlsRef.current?.startLoad(-1);
    el.play().catch(() => undefined);
  }, [isRadioOrAudio, isLiveStream, showNotice]);

  const handleSeek = useCallback(
    (nextTime: number) => {
      const el = isRadioOrAudio ? audioRef.current : videoRef.current;
      if (!el || isLiveStream || !Number.isFinite(nextTime)) return;
      el.currentTime = Math.max(0, Math.min(duration || nextTime, nextTime));
      setCurrentTime(el.currentTime);
      bumpControls();
    },
    [isRadioOrAudio, isLiveStream, duration, bumpControls]
  );

  const handleSelectTier = useCallback(
    (tier: QualityTier) => {
      setSelectedTier(tier);
      setSelectedLevelId(-1);
      setQualityMenuOpen(false);

      if (tier === 'all') {
        applyManifestTierOrLevel('all', -1);
        showNotice('وضع الجودة التلقائي (ABR) مفعّل', 2000);
        return;
      }

      // 1) Try instant zero-reload switch inside active stream manifest first
      if (applyManifestTierOrLevel(tier, -1)) {
        showNotice(`تم ضبط الجودة على ${tier.toUpperCase()} داخل البث الحالي`, 2200);
        return;
      }

      // 2) Otherwise seamlessly switch to the fastest verified server matching that tier
      const bestMatch = rankedServers.find((entry) => entry.tier === tier && !entry.isFailed);
      if (bestMatch) {
        if (bestMatch.originalIndex !== activeSourceIndex || pinnedSourceRef.current?.id !== bestMatch.source.id) {
          pinnedSourceRef.current = bestMatch.source;
          pinnedEntryKeyRef.current = entryKey;
          setPinnedSourceId(bestMatch.source.id);
          showNotice(`التحويل وتثبيت سيرفر ${bestMatch.displayNumber} · ${tier.toUpperCase()}`, 2400);
          onSelectSource(bestMatch.originalIndex);
        }
        return;
      }

      showNotice(`لا يتوفر حالياً بث بدقة ${tier.toUpperCase()} لهذه القناة`, 2400);
    },
    [applyManifestTierOrLevel, rankedServers, activeSourceIndex, entryKey, onSelectSource, showNotice]
  );

  const handleSelectManifestLevel = useCallback(
    (level: AdaptiveManifestLevel) => {
      setSelectedTier(level.tier);
      setSelectedLevelId(level.id);
      setQualityMenuOpen(false);
      applyManifestTierOrLevel(level.tier, level.id);
      showNotice(
        `تم تثبيت الدقة على ${level.label}${level.bitrateKbps ? ` · ${formatBitrate(level.bitrateKbps)}` : ''}`,
        2200
      );
    },
    [applyManifestTierOrLevel, showNotice]
  );

  const handleManualServerClick = useCallback(
    (originalIndex: number, displayNumber: number) => {
      const target = sources[originalIndex];
      if (!target) return;
      if (failedIds.has(target.id)) {
        const next = new Set(failedIds);
        next.delete(target.id);
        setFailedIds(next);
      }
      setStreamError(null);
      setSelectedLevelId(-1);
      // User explicitly chose a server: move pin immediately to that chosen server
      pinnedSourceRef.current = target;
      pinnedEntryKeyRef.current = entryKey;
      setPinnedSourceId(target.id);
      if (originalIndex === activeSourceIndex) {
        setReloadNonce((n) => n + 1);
        showNotice(`إعادة تشغيل وتثبيت سيرفر ${displayNumber}`, 1800);
      } else {
        showNotice(`تم تثبيت سيرفر ${displayNumber} · ${formatSourceQualityBadge(target)}`, 2000);
        onSelectSource(originalIndex);
      }
    },
    [sources, failedIds, activeSourceIndex, entryKey, onSelectSource, showNotice]
  );

  const handleInstantRefresh = useCallback(async () => {
    if (isManualRefreshing) return;
    setIsManualRefreshing(true);
    setFailedIds(new Set());
    setStreamError(null);
    exhaustedRescueRef.current = '';
    autoZeroRescueRef.current = '';
    try {
      if (onSilentRefreshStreams) {
        const updated = await onSilentRefreshStreams();
        showNotice(
          updated
            ? 'تم تحديث السيرفرات والجودات لحظياً من المصدر'
            : 'السيرفرات الحالية محدثة بأحدث نسخة من المصدر',
          2400
        );
      } else {
        onRefreshStreams();
      }
    } finally {
      setIsManualRefreshing(false);
    }
  }, [isManualRefreshing, onSilentRefreshStreams, onRefreshStreams, showNotice]);

  const handleToggleAutoHeal = useCallback(() => {
    setAutoHeal((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(STORAGE_AUTO_HEAL_KEY, next ? '1' : '0');
      } catch {
        // ignore
      }
      showNotice(next ? 'تم تفعيل التبديل التلقائي ومنع التقطيع' : 'تم إيقاف التبديل التلقائي', 2000);
      return next;
    });
  }, [showNotice]);

  const handleBrightnessChange = useCallback((next: number) => {
    const clamped = clampBrightness(next);
    setBrightness(clamped);
    try {
      localStorage.setItem(STORAGE_BRIGHTNESS_KEY, String(clamped));
    } catch {
      // ignore
    }
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (!hasActiveMedia) return;
      if (e.key === ' ' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        void toggleFullscreen();
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        toggleMute();
      } else if (e.key.toLowerCase() === 'p') {
        e.preventDefault();
        void togglePiP();
      } else if (e.key.toLowerCase() === 'r') {
        e.preventDefault();
        void handleInstantRefresh();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        handleVolumeChange(volume + 0.1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        handleVolumeChange(volume - 0.1);
      } else if (e.key === 'ArrowRight' && !isLiveStream) {
        e.preventDefault();
        handleSeek(currentTime + 10);
      } else if (e.key === 'ArrowLeft' && !isLiveStream) {
        e.preventDefault();
        handleSeek(currentTime - 10);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    hasActiveMedia,
    togglePlay,
    toggleFullscreen,
    toggleMute,
    togglePiP,
    handleInstantRefresh,
    handleVolumeChange,
    handleSeek,
    volume,
    currentTime,
    isLiveStream,
  ]);

  const activeResolutionLabel =
    telemetry.resolutionHeight > 0
      ? `${telemetry.resolutionHeight}p`
      : activeLevelHeight > 0
        ? `${activeLevelHeight}p`
        : activeSource
          ? formatSourceQualityBadge(activeSource)
          : '';

  const visibleServers = serversExpanded ? rankedServers : rankedServers.slice(0, 10);
  const currentTierLabel =
    selectedLevelId >= 0
      ? manifestLevels.find((l) => l.id === selectedLevelId)?.label || selectedTier.toUpperCase()
      : selectedTier === 'all'
        ? activeLevelHeight > 0
          ? `تلقائي (${activeLevelHeight}p)`
          : 'تلقائي'
        : selectedTier.toUpperCase();

  return (
    <section
      aria-label="المشغل التكيفي المباشر"
      className="mx-0 sm:mx-0 overflow-hidden sm:rounded-2xl bg-[#09090d] border-y sm:border border-white/10 shadow-[0_24px_60px_-24px_rgba(0,0,0,0.9)]"
    >
      {/* ─── Cinema Adaptive Playback Stage ─── */}
      <div
        ref={containerRef}
        onMouseMove={bumpControls}
        onTouchStart={bumpControls}
        onClick={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest('button, input, a, [data-player-ui="true"]')) return;
          if (qualityMenuOpen || settingsMenuOpen) {
            setQualityMenuOpen(false);
            setSettingsMenuOpen(false);
            return;
          }
          togglePlay();
        }}
        onDoubleClick={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest('button, input, a, [data-player-ui="true"]')) return;
          void toggleFullscreen();
        }}
        className="relative aspect-video w-full select-none overflow-hidden bg-black group"
      >
        {/* Native Video Surface */}
        {!isEmbedSource && !isRadioOrAudio && (
          <video
            ref={videoRef}
            playsInline
            autoPlay
            preload="auto"
            className={`h-full w-full transition-[filter,transform] duration-200 ${
              videoFitCover ? 'object-cover' : 'object-contain'
            } ${findBrightnessClass(brightness)}`}
          />
        )}

        {/* Native Audio Surface for Radio */}
        {isRadioOrAudio && !isEmbedSource && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-[radial-gradient(circle_at_center,rgba(229,9,20,0.2)_0%,#060608_72%)] p-6 text-center">
            <audio ref={audioRef} autoPlay preload="auto" />
            <div className="flex h-20 w-20 items-center justify-center rounded-2xl bg-white/5 border border-white/10 mb-4">
              <Radio className="h-9 w-9 text-[#FF4D58]" />
            </div>
            <h3 className="font-display text-lg font-extrabold text-white">{titleText}</h3>
            <p className="mt-1 text-xs text-zinc-400">
              {isPlaying ? 'يُبث الآن مباشرة' : 'متوقف مؤقتاً'}
            </p>
          </div>
        )}

        {/* Direct Iframe strictly for upstream embed sources */}
        {hasActiveMedia && isEmbedSource && activeSource && (
          <iframe
            key={`${activeSource.id}-${reloadNonce}`}
            src={activeSource.proxiedUrl}
            title={titleText}
            allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
            allowFullScreen
            className="h-full w-full border-0 bg-black"
          />
        )}

        {/* Idle State */}
        {!hasActiveMedia && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#07070a] p-6 text-center">
            <img
              src={MEME_ICON_SRC}
              alt="ايلين"
              referrerPolicy="no-referrer"
              className="mb-4 h-16 w-16 rounded-2xl object-cover ring-1 ring-white/10"
            />
            <h3 className="font-display text-base sm:text-lg font-extrabold text-white">
              المشغل التكيفي جاهز للبث المباشر
            </h3>
            <p className="mt-1.5 text-xs text-zinc-400 max-w-sm">
              اختر أي قناة أو مسلسل أو فيلم ليبدأ التشغيل تلقائياً على أسرع سيرفر وبأعلى جودة متاحة من المصدر.
            </p>
          </div>
        )}

        {/* Top Contrast Scrim: Clean Unboxed Channel Info & Real-Time Readout */}
        {hasActiveMedia && (
          <div
            data-player-ui="true"
            className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-4 bg-gradient-to-b from-black/85 via-black/45 to-transparent px-4 pt-3.5 pb-10 transition-opacity duration-200 ${
              controlsVisible || !isPlaying || isBuffering ? 'opacity-100' : 'opacity-0'
            }`}
          >
            <div className="min-w-0 flex-1 text-right">
              <div className="flex items-center gap-2.5 min-w-0">
                <h2 className="font-display truncate text-sm sm:text-base font-extrabold text-white drop-shadow">
                  {titleText}
                </h2>
                {isLiveStream && !streamError && (
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] font-bold text-[#FF4D58] whitespace-nowrap">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#FF1F2D]" />
                    مباشر
                  </span>
                )}
              </div>

              {/* Clean unboxed inline metadata separated by · */}
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-medium text-zinc-300 font-mono-num">
                {subtitleText && <span className="font-sans text-zinc-300">{subtitleText}</span>}
                {activeResolutionLabel && (
                  <>
                    {subtitleText && <span aria-hidden="true" className="text-zinc-500">·</span>}
                    <span className="text-white font-semibold">{activeResolutionLabel}</span>
                  </>
                )}
                {telemetry.bitrateKbps > 0 && (
                  <>
                    <span aria-hidden="true" className="text-zinc-500">·</span>
                    <span>{formatBitrate(telemetry.bitrateKbps)}</span>
                  </>
                )}
                {telemetry.bandwidthMbps > 0 && (
                  <>
                    <span aria-hidden="true" className="text-zinc-500">·</span>
                    <span className="inline-flex items-center gap-1">
                      {telemetry.stalled ? (
                        <WifiOff className="h-3 w-3 text-amber-400" />
                      ) : (
                        <Wifi className="h-3 w-3 text-emerald-400" />
                      )}
                      {telemetry.bandwidthMbps.toFixed(1)} Mbps
                    </span>
                  </>
                )}
                {telemetry.latencyMs > 0 && (
                  <>
                    <span aria-hidden="true" className="text-zinc-500">·</span>
                    <span>{telemetry.latencyMs} ms</span>
                  </>
                )}
                {sources.length > 0 && (
                  <>
                    <span aria-hidden="true" className="text-zinc-500">·</span>
                    <span className="font-sans">
                      {verifiedCount}/{sources.length} سيرفر
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="pointer-events-auto flex items-center gap-2 shrink-0">
              {channel && onToggleFavorite && (
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => onToggleFavorite(channel.id)}
                  aria-label={isFavorite ? 'إزالة من المفضلة' : 'إضافة إلى المفضلة'}
                  className="flex h-9 w-9 items-center justify-center rounded-lg bg-black/50 text-zinc-200 hover:bg-white/15 hover:text-white transition-colors tv-focus-target"
                >
                  <Star
                    className={`h-4 w-4 ${isFavorite ? 'fill-[#FF1F2D] text-[#FF1F2D]' : ''}`}
                  />
                </button>
              )}
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => void handleInstantRefresh()}
                disabled={isManualRefreshing}
                aria-label="تحديث السيرفرات لحظياً"
                className="flex h-9 items-center gap-1.5 rounded-lg bg-black/50 px-2.5 text-[11px] font-semibold text-zinc-200 hover:bg-white/15 hover:text-white transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 tv-focus-target"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isManualRefreshing ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">تحديث</span>
              </button>
            </div>
          </div>
        )}

        {/* Quiet Transient Status Notice (failover / quality switch / live sync) */}
        {statusNotice && !streamError && (
          <div className="pointer-events-none absolute top-16 right-4 z-30 rounded-lg bg-black/80 px-3 py-1.5 text-xs font-semibold text-white ring-1 ring-white/15 backdrop-blur-sm">
            {statusNotice}
          </div>
        )}

        {/* Center Buffering Indicator */}
        {hasActiveMedia && !streamError && !isEmbedSource && (loadingStreams || isBuffering) && (
          <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center bg-black/35">
            <div className="h-11 w-11 animate-spin rounded-full border-2 border-white/20 border-t-[#FF1F2D]" />
            <span className="mt-3 text-xs font-semibold text-zinc-200">
              {loadingStreams ? 'جارٍ فحص وترتيب السيرفرات من المصدر...' : 'جارٍ مواءمة الجودة والاتصال...'}
            </span>
          </div>
        )}

        {/* Error / Zero-Server Rescue Overlay */}
        {hasActiveMedia && streamError && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-black/85 p-6 text-center">
            <AlertTriangle className="h-9 w-9 text-[#FF4D58] mb-3" />
            <p className="font-display text-sm sm:text-base font-bold text-white max-w-md">
              {streamError}
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => void handleInstantRefresh()}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#E50914] px-4 text-xs font-bold text-white hover:bg-[#FF1F2D] transition-colors whitespace-nowrap tv-focus-target"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isManualRefreshing ? 'animate-spin' : ''}`} />
                جلب السيرفرات من المصدر
              </button>
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => {
                  setFailedIds(new Set());
                  setStreamError(null);
                  setReloadNonce((n) => n + 1);
                }}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-white/10 px-4 text-xs font-semibold text-white hover:bg-white/20 transition-colors whitespace-nowrap tv-focus-target"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                إعادة المحاولة
              </button>
            </div>
          </div>
        )}

        {/* Subtle Bandwidth Stall Warning */}
        {hasActiveMedia && !streamError && telemetry.stalled && isPlaying && !isBuffering && (
          <div className="pointer-events-none absolute top-16 left-4 z-20 flex items-center gap-1.5 rounded-lg bg-amber-950/85 px-2.5 py-1 text-[11px] font-semibold text-amber-200 ring-1 ring-amber-400/30">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
            تذبذب في السرعة — يتم التكيف تلقائياً
          </div>
        )}

        {/* Bottom Interactive Controls Dock */}
        {hasActiveMedia && !isEmbedSource && (
          <div
            data-player-ui="true"
            className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-3 sm:px-4 pt-10 pb-3 transition-opacity duration-200 ${
              controlsVisible || !isPlaying || qualityMenuOpen || settingsMenuOpen
                ? 'opacity-100'
                : 'opacity-0 pointer-events-none'
            }`}
          >
            {/* VOD Progress Scrub Bar */}
            {!isLiveStream && duration > 0 && (
              <div className="mb-2.5 flex items-center gap-2.5" dir="ltr">
                <span className="font-mono-num text-[11px] text-zinc-200 w-11 text-right">
                  {formatClock(currentTime)}
                </span>
                <input
                  type="range"
                  min={0}
                  max={duration}
                  step={0.5}
                  value={Math.min(currentTime, duration)}
                  onChange={(e) => handleSeek(Number.parseFloat(e.target.value))}
                  aria-label="التقدم في الفيديو"
                  className="h-1 flex-1 cursor-pointer appearance-none rounded-full bg-white/20 accent-[#FF1F2D]"
                />
                <span className="font-mono-num text-[11px] text-zinc-400 w-11">
                  {formatClock(duration)}
                </span>
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              {/* Right Group (RTL Primary Actions) */}
              <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={togglePlay}
                  aria-label={isPlaying ? 'إيقاف مؤقت' : 'تشغيل'}
                  className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#E50914] text-white hover:bg-[#FF1F2D] transition-colors shrink-0 tv-focus-target"
                >
                  {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 fill-white" />}
                </button>

                {hasPrevChannel && onPrevChannel && (
                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={onPrevChannel}
                    aria-label="القناة السابقة"
                    className="hidden sm:flex h-9 w-9 items-center justify-center rounded-lg text-zinc-200 hover:bg-white/15 hover:text-white transition-colors shrink-0 tv-focus-target"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                )}

                {hasNextChannel && onNextChannel && (
                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={onNextChannel}
                    aria-label="القناة التالية"
                    className="hidden sm:flex h-9 w-9 items-center justify-center rounded-lg text-zinc-200 hover:bg-white/15 hover:text-white transition-colors shrink-0 tv-focus-target"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                )}

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={toggleMute}
                    aria-label={isMuted ? 'تشغيل الصوت' : 'كتم الصوت'}
                    className="flex h-9 w-9 items-center justify-center rounded-lg text-zinc-200 hover:bg-white/15 hover:text-white transition-colors shrink-0 tv-focus-target"
                  >
                    {isMuted || volume === 0 ? (
                      <VolumeX className="h-4 w-4 text-zinc-400" />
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
                    onChange={(e) => handleVolumeChange(Number.parseFloat(e.target.value))}
                    aria-label="مستوى الصوت"
                    className="hidden md:block h-1 w-20 cursor-pointer appearance-none rounded-full bg-white/25 accent-[#FF1F2D]"
                  />
                </div>

                {isLiveStream && (
                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={jumpToLiveEdge}
                    className="hidden sm:inline-flex h-8 items-center gap-1.5 rounded-lg bg-white/10 px-2.5 text-[11px] font-semibold text-zinc-100 hover:bg-white/20 transition-colors whitespace-nowrap shrink-0 tv-focus-target"
                  >
                    <Zap className="h-3 w-3 text-[#FF4D58]" />
                    مباشر
                  </button>
                )}
              </div>

              {/* Left Group (Quality, Settings, Aspect, PiP, Fullscreen) */}
              <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                {/* Unified Quality Menu Trigger */}
                <div className="relative">
                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => {
                      setSettingsMenuOpen(false);
                      setQualityMenuOpen((v) => !v);
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white/12 px-2.5 text-[11px] font-bold text-white hover:bg-white/22 transition-colors whitespace-nowrap shrink-0 tv-focus-target"
                  >
                    <Layers className="h-3.5 w-3.5 text-[#FF4D58]" />
                    <span>{currentTierLabel}</span>
                  </button>

                  {qualityMenuOpen && (
                    <div
                      data-player-ui="true"
                      className="absolute bottom-11 left-0 z-40 w-64 rounded-xl bg-[#101016]/95 p-2 shadow-2xl ring-1 ring-white/15 backdrop-blur-md text-right"
                    >
                      <div className="px-2 py-1 text-[11px] font-bold text-zinc-400">
                        مستويات البث والجودات
                      </div>

                      <button
                        type="button"
                        onClick={() => handleSelectTier('all')}
                        className={`mt-1 flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-semibold transition-colors ${
                          selectedTier === 'all' && selectedLevelId < 0
                            ? 'bg-[#E50914]/20 text-white'
                            : 'text-zinc-200 hover:bg-white/10'
                        }`}
                      >
                        <span>تلقائي (يتكيف مع السرعة)</span>
                        {selectedTier === 'all' && selectedLevelId < 0 && (
                          <Check className="h-3.5 w-3.5 text-[#FF4D58]" />
                        )}
                      </button>

                      {/* Exact ABR Manifest Levels */}
                      {manifestLevels.length > 0 && (
                        <div className="mt-1.5 border-t border-white/10 pt-1.5 space-y-0.5">
                          <div className="px-2 py-0.5 text-[10px] font-medium text-zinc-400">
                            دقات السيرفر الحالي ({telemetry.engineLabel})
                          </div>
                          {manifestLevels.map((lvl) => {
                            const active = selectedLevelId === lvl.id;
                            return (
                              <button
                                key={lvl.id}
                                type="button"
                                onClick={() => handleSelectManifestLevel(lvl)}
                                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
                                  active
                                    ? 'bg-[#E50914]/20 font-bold text-white'
                                    : 'text-zinc-200 hover:bg-white/10'
                                }`}
                              >
                                <span className="font-mono-num">
                                  {lvl.label}
                                  {lvl.fps ? ` ${lvl.fps}fps` : ''}
                                  {lvl.bitrateKbps ? ` · ${formatBitrate(lvl.bitrateKbps)}` : ''}
                                </span>
                                {active && <Check className="h-3.5 w-3.5 text-[#FF4D58]" />}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {/* Cross-server Quality Tiers */}
                      <div className="mt-1.5 border-t border-white/10 pt-1.5 space-y-0.5">
                        <div className="px-2 py-0.5 text-[10px] font-medium text-zinc-400">
                          جودات كل السيرفرات
                        </div>
                        {qualitySummaries
                          .filter((item) => item.tier !== 'all' && item.available)
                          .map((item) => {
                            const active = selectedTier === item.tier && selectedLevelId < 0;
                            return (
                              <button
                                key={item.tier}
                                type="button"
                                onClick={() => handleSelectTier(item.tier)}
                                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
                                  active
                                    ? 'bg-[#E50914]/20 font-bold text-white'
                                    : 'text-zinc-200 hover:bg-white/10'
                                }`}
                              >
                                <span>
                                  {item.label} <span className="text-zinc-400">({item.subLabel})</span>
                                </span>
                                <span className="flex items-center gap-1.5 font-mono-num text-[11px] text-zinc-400">
                                  {item.serverCount > 0 ? `${item.serverCount} سيرفر` : 'متاح'}
                                  {active && <Check className="h-3.5 w-3.5 text-[#FF4D58]" />}
                                </span>
                              </button>
                            );
                          })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Settings Popover (Brightness, Speed for VOD, Fit) */}
                <div className="relative">
                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => {
                      setQualityMenuOpen(false);
                      setSettingsMenuOpen((v) => !v);
                    }}
                    aria-label="إعدادات العرض"
                    className="flex h-9 w-9 items-center justify-center rounded-lg text-zinc-200 hover:bg-white/15 hover:text-white transition-colors shrink-0 tv-focus-target"
                  >
                    <SlidersHorizontal className="h-4 w-4" />
                  </button>

                  {settingsMenuOpen && (
                    <div
                      data-player-ui="true"
                      className="absolute bottom-11 left-0 z-40 w-60 rounded-xl bg-[#101016]/95 p-3 shadow-2xl ring-1 ring-white/15 backdrop-blur-md space-y-3 text-right"
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] text-zinc-300">
                          <span className="inline-flex items-center gap-1.5">
                            <Sun className="h-3.5 w-3.5 text-zinc-400" />
                            السطوع
                          </span>
                          <span className="font-mono-num">{brightness}%</span>
                        </div>
                        <input
                          type="range"
                          min={50}
                          max={140}
                          step={10}
                          value={brightness}
                          onChange={(e) => handleBrightnessChange(Number.parseInt(e.target.value, 10))}
                          className="h-1 w-full cursor-pointer appearance-none rounded-full bg-white/20 accent-[#FF1F2D]"
                        />
                      </div>

                      {!isLiveStream && (
                        <div className="space-y-1.5 border-t border-white/10 pt-2.5">
                          <div className="text-[11px] text-zinc-300">سرعة التشغيل</div>
                          <div className="grid grid-cols-3 gap-1">
                            {PLAYBACK_SPEEDS.map((spd) => (
                              <button
                                key={spd}
                                type="button"
                                onClick={() => setPlaybackRate(spd)}
                                className={`rounded-md py-1 text-[11px] font-mono-num transition-colors ${
                                  playbackRate === spd
                                    ? 'bg-[#E50914] text-white font-bold'
                                    : 'bg-white/10 text-zinc-200 hover:bg-white/20'
                                }`}
                              >
                                {spd}x
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => setVideoFitCover((v) => !v)}
                        className="flex w-full items-center justify-between rounded-lg bg-white/5 px-2.5 py-2 text-xs text-zinc-200 hover:bg-white/10 transition-colors"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Scaling className="h-3.5 w-3.5 text-zinc-400" />
                          أبعاد الشاشة
                        </span>
                        <span className="font-semibold text-white">
                          {videoFitCover ? 'ملء الشاشة' : 'احتواء'}
                        </span>
                      </button>
                    </div>
                  )}
                </div>

                {!isRadioOrAudio && pipSupported && (
                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => void togglePiP()}
                    aria-label="صورة داخل صورة"
                    className="hidden sm:flex h-9 w-9 items-center justify-center rounded-lg text-zinc-200 hover:bg-white/15 hover:text-white transition-colors shrink-0 tv-focus-target"
                  >
                    <PictureInPicture2 className="h-4 w-4" />
                  </button>
                )}

                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => void toggleFullscreen()}
                  aria-label={isFullscreen ? 'إنهاء ملء الشاشة' : 'ملء الشاشة'}
                  className="flex h-9 w-9 items-center justify-center rounded-lg text-zinc-200 hover:bg-white/15 hover:text-white transition-colors shrink-0 tv-focus-target"
                >
                  {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ─── Multi-Server & Adaptive Quality Control Strip (Below Stage) ─── */}
      {hasActiveMedia && (
        <div className="divide-y divide-white/[0.06] bg-[#0c0c11]">
          {/* Row 1: Quality Tiers + Protection Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
            <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
              <span className="ml-1 text-[11px] font-semibold text-zinc-400 whitespace-nowrap shrink-0">
                الجودة
              </span>
              {qualitySummaries.map((item) => {
                const isActive =
                  item.tier === 'all'
                    ? selectedTier === 'all' && selectedLevelId < 0
                    : selectedTier === item.tier;
                return (
                  <button
                    key={item.tier}
                    type="button"
                    data-tv-focusable="true"
                    disabled={!item.available}
                    onClick={() => handleSelectTier(item.tier)}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[11px] font-bold transition-colors whitespace-nowrap shrink-0 disabled:opacity-35 disabled:cursor-not-allowed tv-focus-target ${
                      isActive
                        ? 'bg-[#E50914] text-white'
                        : 'bg-white/[0.06] text-zinc-200 hover:bg-white/[0.12]'
                    }`}
                  >
                    <span>{item.label}</span>
                    {item.tier !== 'all' && item.serverCount > 0 && (
                      <span
                        className={`font-mono-num text-[10px] ${
                          isActive ? 'text-white/85' : 'text-zinc-400'
                        }`}
                      >
                        {item.serverCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {pinnedSourceId && !streamError && (
                <span className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white/[0.06] px-2.5 text-[11px] font-semibold text-zinc-200 whitespace-nowrap shrink-0">
                  <Lock className="h-3 w-3 text-[#FF4D58]" />
                  <span>السيرفر مُثبّت</span>
                </span>
              )}

              <button
                type="button"
                data-tv-focusable="true"
                onClick={handleToggleAutoHeal}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 tv-focus-target ${
                  autoHeal
                    ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-400/25'
                    : 'bg-white/[0.06] text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>{autoHeal ? 'انتقال عند الانقطاع فقط' : 'تبديل تلقائي متوقف'}</span>
              </button>

              <span className="hidden md:inline-flex items-center gap-1 text-[11px] text-zinc-400 font-mono-num whitespace-nowrap">
                <Tv className="h-3.5 w-3.5 text-zinc-500" />
                {telemetry.engineLabel}
                {telemetry.bufferAheadSec > 0 ? ` · ${telemetry.bufferAheadSec.toFixed(1)}s` : ''}
              </span>
            </div>
          </div>

          {/* Row 2: ALL Available Multi-Servers for This Channel */}
          <div className="px-4 py-3 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-zinc-300 min-w-0">
                <span className="font-display font-bold text-white whitespace-nowrap">
                  السيرفرات المتاحة
                </span>
                <span aria-hidden="true" className="text-zinc-600">·</span>
                <span className="font-mono-num text-[11px] text-zinc-400 truncate">
                  {verifiedCount} نشط من أصل {sources.length}
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {rankedServers.length > 10 && (
                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => setServersExpanded((v) => !v)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-white/[0.06] px-2.5 text-[11px] font-semibold text-zinc-200 hover:bg-white/[0.12] transition-colors whitespace-nowrap tv-focus-target"
                  >
                    {serversExpanded ? (
                      <>
                        <span>طي</span>
                        <ChevronUp className="h-3.5 w-3.5" />
                      </>
                    ) : (
                      <>
                        <span>عرض الكل ({rankedServers.length})</span>
                        <ChevronDown className="h-3.5 w-3.5" />
                      </>
                    )}
                  </button>
                )}

                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => void handleInstantRefresh()}
                  disabled={isManualRefreshing}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white/[0.06] px-2.5 text-[11px] font-semibold text-zinc-200 hover:bg-white/[0.12] transition-colors whitespace-nowrap disabled:opacity-60 tv-focus-target"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isManualRefreshing ? 'animate-spin' : ''}`} />
                  <span>تحديث لحظي</span>
                </button>
              </div>
            </div>

            {rankedServers.length === 0 ? (
              <p className="text-xs text-zinc-400 py-1">
                {loadingStreams
                  ? 'جارٍ جلب السيرفرات الحقيقية من المصدر...'
                  : 'لا توجد سيرفرات متوفرة حالياً من المصدر لهذه القناة.'}
              </p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
                {visibleServers.map((entry) => {
                  const isActive = activeSource
                    ? entry.source.id === activeSource.id
                    : entry.originalIndex === activeSourceIndex;
                  const isPinned = isActive && pinnedSourceId === entry.source.id;
                  const qualityBadge = formatSourceQualityBadge(entry.source);
                  const speedText =
                    typeof entry.source.latencyMs === 'number' && entry.source.latencyMs > 0
                      ? `${entry.source.latencyMs}ms`
                      : entry.source.format.toUpperCase();
                  return (
                    <button
                      key={`${entry.source.id}-${entry.originalIndex}`}
                      type="button"
                      data-tv-focusable="true"
                      onClick={() => handleManualServerClick(entry.originalIndex, entry.displayNumber)}
                      className={`flex flex-col items-start gap-0.5 rounded-xl px-3 py-2 text-right transition-colors tv-focus-target ${
                        isActive
                          ? 'bg-[#E50914]/18 ring-1 ring-[#FF1F2D] text-white'
                          : entry.isFailed
                            ? 'bg-white/[0.03] text-zinc-500 ring-1 ring-white/[0.05] hover:bg-white/[0.08]'
                            : 'bg-white/[0.05] text-zinc-200 ring-1 ring-white/[0.08] hover:bg-white/[0.11]'
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-2 text-xs font-bold">
                        <span className="inline-flex items-center gap-1 truncate">
                          {isPinned && <Lock className="h-3 w-3 shrink-0 text-[#FF4D58]" />}
                          <span className="truncate">سيرفر {entry.displayNumber}</span>
                        </span>
                        <span
                          className={`font-mono-num text-[10px] shrink-0 ${
                            isActive ? 'text-[#FF4D58]' : entry.isVerified ? 'text-emerald-400' : 'text-zinc-500'
                          }`}
                        >
                          {qualityBadge}
                        </span>
                      </div>
                      <div className="flex w-full items-center gap-1.5 text-[10px] font-mono-num text-zinc-400">
                        <span className="truncate">
                          {isPinned ? 'مُثبّت' : entry.source.resolution || entry.source.format.toUpperCase()}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="shrink-0">{entry.isFailed ? 'معطّل' : speedText}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
