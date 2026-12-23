import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Clapperboard,
  Cloud,
  Film,
  Home,
  LogOut,
  Radio,
  RefreshCw,
  Search,
  Star,
  Tv,
  X,
} from 'lucide-react';
import {
  AnimatedChannelsIcon,
  AnimatedMoviesIcon,
  AnimatedSeriesIcon,
} from './components/AnimatedCategoryIcons';
import { AuthorizedPlaylistsPanel } from './components/AuthorizedPlaylistsPanel';
import { CategorySidebar } from './components/CategorySidebar';
import { ChannelCard } from './components/ChannelCard';
import { IntroSplash } from './components/IntroSplash';
import { MemeAdminGate } from './components/MemeAdminGate';
import { MemeBrandMark } from './components/MemeBrandMark';
import { MemeHome } from './components/MemeHome';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SeriesHub } from './components/SeriesHub';
import { VideoStage } from './components/VideoStage';
import { useTvRemoteNavigation } from './hooks/useTvRemoteNavigation';
import { useDeviceProfile } from './hooks/useDeviceProfile';
import { useRealtimeWatch } from './hooks/useRealtimeWatch';
import { auth, logOutUser, signInWithGoogle } from './lib/firebase.ts';
import {
  deleteAuthorizedPlaylistItem,
  ensureUserProfile,
  loadUserPlaylists,
  loadUserWatchHistory,
  recordWatchHistory,
  removeFavoriteChannel,
  saveAuthorizedPlaylistItem,
  saveFavoriteChannel,
  syncLocalFavoritesToCloud,
  type AuthorizedPlaylistRecord,
  type SyncQualityTier,
  type WatchHistoryRecord,
} from './lib/firebaseSync.ts';
import { registerAndroidBackHandler } from './utils/androidBridge';
import type {
  AndroidRemoteManifest,
  BroadcastChannel,
  BroadcastKind,
  BroadcastTopic,
  ChannelStreamsPayload,
  ControlPanelConfig,
  HomeFeedPayload,
  SportMatch,
  StreamSource,
  SyncStatus,
  UnifiedSearchPayload,
  VodItem,
} from './types/broadcast';

const STORAGE_FAVS_KEY = 'dramalive_favorites_v1';

const DEFAULT_CONFIG: ControlPanelConfig = {
  fgCode: '232425',
  autoSyncEnabled: true,
  syncIntervalSeconds: 60,
  defaultQuality: 'auto',
  hideStreamUrls: true,
  antiFreezeEnabled: true,
  vodEnabled: true,
  androidApp: {
    appName: 'ايلين EILEEN',
    packageId: 'tv.dramalive.webapp',
    serverBaseUrl: '',
    autoSyncOnLaunch: true,
    tvRemoteDpad: true,
    wakeLockOnPlay: true,
    autoFullscreenLandscape: true,
    syncVersion: 1,
  },
  updatedAt: '',
};

type ViewMode = 'home' | 'browse' | 'series' | 'movies' | 'favorites' | 'control';

function isMemeRoute(): boolean {
  if (typeof window === 'undefined') return false;
  const p = window.location.pathname.replace(/\/+$/, '');
  const h = window.location.hash.replace(/\/+$/, '');
  return p === '/meme' || h === '#/meme';
}

function readStoredChannels(key: string): BroadcastChannel[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as BroadcastChannel[]) : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [config, setConfig] = useState<ControlPanelConfig>(DEFAULT_CONFIG);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [adminToken, setAdminToken] = useState<string | null>(null);

  const [homeFeed, setHomeFeed] = useState<HomeFeedPayload | null>(null);
  const [loadingHome, setLoadingHome] = useState<boolean>(true);
  const [introReady, setIntroReady] = useState<boolean>(() => isMemeRoute());

  const [kind, setKind] = useState<BroadcastKind>('tv');
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    isMemeRoute() ? 'control' : 'home'
  );
  const [pendingVodItem, setPendingVodItem] = useState<VodItem | null>(null);

  const [topics, setTopics] = useState<BroadcastTopic[]>([]);
  const [activeTopicId, setActiveTopicId] = useState<string>('hot_now');
  const [channels, setChannels] = useState<BroadcastChannel[]>([]);
  const [sportMatches, setSportMatches] = useState<SportMatch[]>([]);
  const [loadingTopics, setLoadingTopics] = useState<boolean>(true);
  const [loadingChannels, setLoadingChannels] = useState<boolean>(true);

  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [unifiedSearch, setUnifiedSearch] = useState<UnifiedSearchPayload | null>(null);
  const [searching, setSearching] = useState<boolean>(false);

  const [activeChannel, setActiveChannel] = useState<BroadcastChannel | null>(null);
  const [activeSources, setActiveSources] = useState<StreamSource[]>([]);
  const [activeSourceIndex, setActiveSourceIndex] = useState<number>(0);
  const activeSourcesRef = useRef<StreamSource[]>(activeSources);
  activeSourcesRef.current = activeSources;
  const activeSourceIndexRef = useRef<number>(activeSourceIndex);
  activeSourceIndexRef.current = activeSourceIndex;
  const [loadingStreams, setLoadingStreams] = useState<boolean>(false);

  const [favorites, setFavorites] = useState<BroadcastChannel[]>(() =>
    readStoredChannels(STORAGE_FAVS_KEY)
  );
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authBusy, setAuthBusy] = useState<boolean>(false);
  const [cloudPlaylists, setCloudPlaylists] = useState<AuthorizedPlaylistRecord[]>([]);
  const [watchHistory, setWatchHistory] = useState<WatchHistoryRecord[]>([]);
  const [loadingCloudPlaylists, setLoadingCloudPlaylists] = useState<boolean>(false);

  const [syncingAll, setSyncingAll] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const activeChannelRef = useRef<BroadcastChannel | null>(null);
  activeChannelRef.current = activeChannel;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const favoritesRef = useRef<BroadcastChannel[]>(favorites);
  favoritesRef.current = favorites;
  const syncedUidRef = useRef<string | null>(null);
  const lastRecordedHistoryRef = useRef<string | null>(null);

  const deviceProfile = useDeviceProfile();
  useTvRemoteNavigation({
    enabled: config.androidApp.tvRemoteDpad || deviceProfile.device === 'smart-tv',
  });

  const favoriteIds = useMemo(
    () => new Set(favorites.map((c) => c.id)),
    [favorites]
  );

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_FAVS_KEY, JSON.stringify(favorites));
    } catch {
      // ignore storage errors
    }
  }, [favorites]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
      if (!user) {
        syncedUidRef.current = null;
        lastRecordedHistoryRef.current = null;
        setCloudPlaylists([]);
        setWatchHistory([]);
      }
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (
      !authReady ||
      !firebaseUser ||
      !firebaseUser.emailVerified ||
      syncedUidRef.current === firebaseUser.uid
    ) {
      return;
    }
    syncedUidRef.current = firebaseUser.uid;
    let active = true;
    const mappedQuality: SyncQualityTier =
      config.defaultQuality === 'high'
        ? '4k'
        : config.defaultQuality === 'medium'
          ? 'hd'
          : config.defaultQuality === 'low'
            ? 'sd'
            : 'auto';

    const syncAccountData = async () => {
      setLoadingCloudPlaylists(true);
      try {
        await ensureUserProfile(firebaseUser, mappedQuality);
        const [mergedFavs, playlists, history] = await Promise.all([
          syncLocalFavoritesToCloud(firebaseUser.uid, favoritesRef.current),
          loadUserPlaylists(firebaseUser.uid),
          loadUserWatchHistory(firebaseUser.uid),
        ]);
        if (!active) return;
        setFavorites(mergedFavs);
        setCloudPlaylists(playlists);
        setWatchHistory(history);
      } catch (err) {
        console.error('Cloud sync failed:', err);
      } finally {
        if (active) setLoadingCloudPlaylists(false);
      }
    };

    void syncAccountData();
    return () => {
      active = false;
    };
  }, [authReady, firebaseUser, config.defaultQuality]);

  const refreshStatusAndConfig = useCallback(async () => {
    try {
      const [cfgRes, statusRes] = await Promise.all([
        fetch('/api/public-config'),
        fetch('/api/status'),
      ]);
      if (cfgRes.ok) {
        const cfgPayload = (await cfgRes.json()) as { config: ControlPanelConfig };
        if (cfgPayload.config) {
          setConfig(cfgPayload.config);
        }
      }
      if (statusRes.ok) {
        const statusPayload = (await statusRes.json()) as SyncStatus;
        setSyncStatus(statusPayload);
      }
    } catch {
      // Keep default config on temporary network disruption
    }
  }, []);

  const loadHomeFeed = useCallback(
    async (forceRefresh = false) => {
      setLoadingHome(true);
      try {
        const params = new URLSearchParams({ fgCode: config.fgCode, lang: 'ar' });
        if (forceRefresh) params.set('refresh', '1');
        const res = await fetch(`/api/home?${params.toString()}`);
        if (res.ok) {
          const data = (await res.json()) as HomeFeedPayload;
          setHomeFeed(data);
          if (data.sportMatches?.length) {
            setSportMatches(data.sportMatches);
          }
          setErrorMessage(null);
        }
      } catch {
        // Silent retry available via refresh button
      } finally {
        setLoadingHome(false);
        setIntroReady(true);
      }
    },
    [config.fgCode]
  );

  useEffect(() => {
    void refreshStatusAndConfig();
  }, [refreshStatusAndConfig]);

  // Load home feed immediately on boot & dismiss intro splash automatically once ready
  useEffect(() => {
    if (isMemeRoute()) {
      setIntroReady(true);
      return;
    }
    const safetyTimer = window.setTimeout(() => {
      setIntroReady(true);
    }, 6000);
    void loadHomeFeed(false).finally(() => {
      window.clearTimeout(safetyTimer);
    });
    return () => window.clearTimeout(safetyTimer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const syncRoute = () => {
      if (isMemeRoute()) {
        setViewMode('control');
        setIntroReady(true);
      } else {
        setViewMode((prev) => (prev === 'control' ? 'home' : prev));
      }
    };
    window.addEventListener('popstate', syncRoute);
    window.addEventListener('hashchange', syncRoute);
    return () => {
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('hashchange', syncRoute);
    };
  }, []);

  const navigateToPublicHome = useCallback(() => {
    if (isMemeRoute()) {
      window.history.pushState(null, '', '/');
    }
    setSearchQuery('');
    setUnifiedSearch(null);
    setSearchOpen(false);
    setViewMode('home');
  }, []);

  useEffect(() => {
    if (viewMode !== 'control' && isMemeRoute()) {
      window.history.replaceState(null, '', '/');
    }
  }, [viewMode]);

  useEffect(() => {
    const onAndroidConfig = (ev: Event) => {
      const detail = (ev as CustomEvent<AndroidRemoteManifest>).detail;
      if (!detail || typeof detail !== 'object') return;
      setConfig((prev) => ({
        ...prev,
        fgCode: detail.fgCode || prev.fgCode,
        autoSyncEnabled: detail.autoSyncEnabled ?? prev.autoSyncEnabled,
        syncIntervalSeconds: detail.syncIntervalSeconds ?? prev.syncIntervalSeconds,
        defaultQuality: detail.defaultQuality || prev.defaultQuality,
        hideStreamUrls: detail.hideStreamUrls ?? prev.hideStreamUrls,
        antiFreezeEnabled: detail.antiFreezeEnabled ?? prev.antiFreezeEnabled,
        vodEnabled: detail.vodEnabled ?? prev.vodEnabled,
        androidApp: detail.androidApp || prev.androidApp,
        updatedAt: detail.updatedAt || prev.updatedAt,
      }));
    };
    window.addEventListener('dramalive:android-config', onAndroidConfig);
    return () => window.removeEventListener('dramalive:android-config', onAndroidConfig);
  }, []);

  useEffect(() => {
    const handleBackAction = (): boolean => {
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
        return true;
      }
      if (searchOpen || searchQuery) {
        setSearchQuery('');
        setUnifiedSearch(null);
        setSearchOpen(false);
        return true;
      }
      if (viewMode !== 'home') {
        navigateToPublicHome();
        return true;
      }
      return false;
    };

    const unregisterAndroidBack = registerAndroidBackHandler(handleBackAction);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'GoBack' && e.key !== 'BrowserBack') {
        return;
      }
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT') &&
        e.key !== 'Escape'
      ) {
        return;
      }
      if (handleBackAction()) {
        e.preventDefault();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      unregisterAndroidBack();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [searchOpen, searchQuery, viewMode, navigateToPublicHome]);

  const selectChannel = useCallback(
    async (channel: BroadcastChannel, forceRefresh = false) => {
      setActiveChannel(channel);
      setActiveSources(channel.sources);
      setActiveSourceIndex(0);
      setLoadingStreams(true);
      setViewMode('browse');
      setKind(channel.type || 'tv');

      if (
        firebaseUser?.uid &&
        firebaseUser.emailVerified &&
        lastRecordedHistoryRef.current !== channel.id
      ) {
        lastRecordedHistoryRef.current = channel.id;
        const entry: WatchHistoryRecord = {
          itemId: channel.id,
          title: channel.name,
          kind: channel.type === 'radio' ? 'radio' : 'tv',
          logoUrl: channel.logoUrl || '',
        };
        setWatchHistory((prev) => [
          entry,
          ...prev.filter((item) => item.itemId !== entry.itemId),
        ].slice(0, 12));
        void recordWatchHistory(firebaseUser.uid, entry).catch(() => undefined);
      }

      if (channel.topicId === 'cloud_playlists' && channel.sources.length > 0) {
        setLoadingStreams(false);
        if (window.innerWidth < 1024) {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
        return;
      }

      if (window.innerWidth < 1024) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }

      try {
        const params = new URLSearchParams({
          type: channel.type,
          fgCode: config.fgCode,
          lang: 'ar',
        });
        if (forceRefresh) {
          params.set('refresh', '1');
        }
        const res = await fetch(
          `/api/live-hub/${encodeURIComponent(channel.id)}?${params.toString()}`
        );
        if (res.ok) {
          const payload = (await res.json()) as ChannelStreamsPayload;
          if (activeChannelRef.current?.id === channel.id) {
            if (payload.sources.length > 0) {
              setActiveSources(payload.sources);
              setActiveSourceIndex(0);
            }
            setActiveChannel((prev) =>
              prev && prev.id === channel.id
                ? {
                    ...prev,
                    name: payload.channel?.name || prev.name,
                    topicId: payload.channel?.topicId || prev.topicId,
                    logoUrl: payload.channel?.logoUrl || prev.logoUrl,
                    sources: payload.sources.length > 0 ? payload.sources : prev.sources,
                  }
                : prev
            );
          }
        }
      } catch {
        // Keep inline sources
      } finally {
        if (activeChannelRef.current?.id === channel.id) {
          setLoadingStreams(false);
        }
      }
    },
    [config.fgCode, firebaseUser]
  );

  const silentRefreshActiveChannel = useCallback(
    async (useCacheFirst = false): Promise<boolean> => {
      const ch = activeChannelRef.current;
      if (!ch || ch.topicId === 'cloud_playlists') return false;
      try {
        const params = new URLSearchParams({
          type: ch.type,
          fgCode: config.fgCode,
          lang: 'ar',
        });
        if (!useCacheFirst) {
          params.set('refresh', '1');
        }
        const res = await fetch(
          `/api/live-hub/${encodeURIComponent(ch.id)}?${params.toString()}`
        );
        if (!res.ok) return false;
        const payload = (await res.json()) as ChannelStreamsPayload;
        if (activeChannelRef.current?.id !== ch.id || !payload.sources?.length) {
          return false;
        }
        const currentSource = activeSourcesRef.current[activeSourceIndexRef.current];
        const nextSources = [...payload.sources];
        let preservedIdx = -1;
        if (currentSource) {
          preservedIdx = nextSources.findIndex(
            (s) =>
              s.id === currentSource.id ||
              (currentSource.proxiedUrl && s.proxiedUrl === currentSource.proxiedUrl)
          );
          // Strict pinning: never drop the currently playing healthy server on a background refresh
          if (preservedIdx < 0) {
            nextSources.unshift(currentSource);
            preservedIdx = 0;
          }
        }
        setActiveSources(nextSources);
        setActiveSourceIndex(preservedIdx >= 0 ? preservedIdx : 0);
        setActiveChannel((prev) =>
          prev && prev.id === ch.id
            ? {
                ...prev,
                name: payload.channel?.name || prev.name,
                topicId: payload.channel?.topicId || prev.topicId,
                logoUrl: payload.channel?.logoUrl || prev.logoUrl,
                sources: nextSources,
              }
            : prev
        );
        return true;
      } catch {
        return false;
      }
    },
    [config.fgCode]
  );

  useRealtimeWatch({
    entryKey:
      activeChannel && activeChannel.topicId !== 'cloud_playlists' ? activeChannel.id : null,
    kind: 'channel',
    mediaType: activeChannel?.type || 'tv',
    onUpdated: () => silentRefreshActiveChannel(true),
  });

  const loadTopics = useCallback(
    async (targetKind: BroadcastKind, forceRefresh = false): Promise<BroadcastTopic[]> => {
      setLoadingTopics(true);
      try {
        const params = new URLSearchParams({
          type: targetKind,
          fgCode: config.fgCode,
          lang: 'ar',
        });
        if (forceRefresh) {
          params.set('refresh', '1');
        }
        const res = await fetch(`/api/topics?${params.toString()}`);
        if (!res.ok) {
          throw new Error('تعذر جلب باقات القنوات');
        }
        const data = (await res.json()) as { topics: BroadcastTopic[] };
        const list = data.topics || [];
        setTopics(list);
        setErrorMessage(null);
        return list;
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'تعذر الاتصال بخدمة البث');
        return [];
      } finally {
        setLoadingTopics(false);
      }
    },
    [config.fgCode]
  );

  const loadChannelsForTopic = useCallback(
    async (
      topicId: string,
      targetKind: BroadcastKind,
      forceRefresh = false,
      autoPickFirst = false
    ) => {
      if (!topicId) return;
      setLoadingChannels(true);
      try {
        const params = new URLSearchParams({
          topic: topicId,
          type: targetKind,
          fgCode: config.fgCode,
          lang: 'ar',
        });
        if (forceRefresh) {
          params.set('refresh', '1');
        }
        const res = await fetch(`/api/channels?${params.toString()}`);
        if (!res.ok) {
          throw new Error('تعذر جلب القنوات');
        }
        const data = (await res.json()) as { channels: BroadcastChannel[] };
        const list = data.channels || [];
        setChannels(list);
        setErrorMessage(null);

        if (autoPickFirst && !activeChannelRef.current && list.length > 0) {
          void selectChannel(list[0], false);
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'تعذر تحميل القنوات');
      } finally {
        setLoadingChannels(false);
      }
    },
    [config.fgCode, selectChannel]
  );

  const loadSportMatches = useCallback(
    async (forceRefresh = false) => {
      try {
        const params = new URLSearchParams({ fgCode: config.fgCode, lang: 'ar' });
        if (forceRefresh) params.set('refresh', '1');
        const res = await fetch(`/api/sport/matches?${params.toString()}`);
        if (res.ok) {
          const data = (await res.json()) as { matches: SportMatch[] };
          setSportMatches(data.matches || []);
        }
      } catch {
        // Optional match bar
      }
    },
    [config.fgCode]
  );

  // Lazy-load live topics/channels for browse or favorites when needed
  useEffect(() => {
    let active = true;
    const bootstrap = async () => {
      const loadedTopics = await loadTopics(kind, false);
      if (!active) return;
      const defaultTopic =
        kind === 'tv'
          ? loadedTopics.find((t) => t.id === 'hot_now')?.id || loadedTopics[0]?.id || 'hot_now'
          : loadedTopics[0]?.id || '';

      if (defaultTopic) {
        setActiveTopicId(defaultTopic);
        await loadChannelsForTopic(defaultTopic, kind, false, false);
      }
    };
    void bootstrap();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, config.fgCode]);

  const isSportsActive =
    kind === 'tv' &&
    viewMode === 'browse' &&
    (activeTopicId === 'live_matches' ||
      activeTopicId === 'arabic_sport' ||
      activeTopicId === 'bein_sport');

  useEffect(() => {
    if (isSportsActive) {
      void loadSportMatches(false);
    }
  }, [isSportsActive, loadSportMatches]);

  useEffect(() => {
    if (!config.autoSyncEnabled) return;
    const intervalMs = Math.max(20, config.syncIntervalSeconds || 60) * 1000;
    const interval = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (viewMode === 'home') {
        void loadHomeFeed(true);
      } else if (viewMode === 'browse' && activeTopicId) {
        void loadChannelsForTopic(activeTopicId, kind, true, false);
        if (isSportsActive) {
          void loadSportMatches(true);
        }
        if (activeChannelRef.current) {
          void silentRefreshActiveChannel();
        }
      }
    }, intervalMs);

    return () => clearInterval(interval);
  }, [
    config.autoSyncEnabled,
    config.syncIntervalSeconds,
    activeTopicId,
    kind,
    viewMode,
    isSportsActive,
    loadHomeFeed,
    loadChannelsForTopic,
    loadSportMatches,
    silentRefreshActiveChannel,
  ]);

  // Unified live search across Channels, Series & Movies
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setUnifiedSearch(null);
      setSearching(false);
      return;
    }

    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(
          `/api/search/all?q=${encodeURIComponent(q)}&fgCode=${encodeURIComponent(config.fgCode)}&lang=ar`
        );
        if (res.ok) {
          const data = (await res.json()) as UnifiedSearchPayload;
          setUnifiedSearch(data);
        }
      } catch {
        const lower = q.toLowerCase();
        setUnifiedSearch({
          query: q,
          channels: channels.filter((c) => c.name.toLowerCase().includes(lower)),
          series: [],
          movies: [],
          updatedAt: new Date().toISOString(),
        });
      } finally {
        setSearching(false);
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [searchQuery, channels, config.fgCode]);

  const handleSelectTopic = (topicId: string) => {
    setViewMode('browse');
    setSearchQuery('');
    setUnifiedSearch(null);
    setActiveTopicId(topicId);
    void loadChannelsForTopic(topicId, kind, false, false);
  };

  const handleOpenAllChannels = () => {
    setSearchQuery('');
    setUnifiedSearch(null);
    setSearchOpen(false);
    setKind('tv');
    setViewMode('browse');
    if (!activeChannelRef.current && channels.length > 0) {
      void selectChannel(channels[0], false);
    }
  };

  const handleOpenVodItem = (item: VodItem) => {
    setSearchQuery('');
    setUnifiedSearch(null);
    setSearchOpen(false);
    setPendingVodItem(item);
    setViewMode(item.isSeries ? 'series' : 'movies');
  };

  const handleForceSync = useCallback(async () => {
    setSyncingAll(true);
    try {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fgCode: config.fgCode, force: true, lang: 'ar' }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          status: SyncStatus;
          tvTopics: BroadcastTopic[];
          radioTopics: BroadcastTopic[];
        };
        if (data.status) {
          setSyncStatus(data.status);
        }
        setTopics(kind === 'tv' ? data.tvTopics : data.radioTopics);
        await loadHomeFeed(true);
        if (activeTopicId) {
          await loadChannelsForTopic(activeTopicId, kind, true, false);
        }
        if (activeChannelRef.current) {
          await selectChannel(activeChannelRef.current, true);
        }
        if (isSportsActive) {
          await loadSportMatches(true);
        }
      }
    } catch {
      setErrorMessage('تعذر تحديث القنوات حالياً.');
    } finally {
      setSyncingAll(false);
    }
  }, [
    config.fgCode,
    kind,
    activeTopicId,
    isSportsActive,
    loadHomeFeed,
    loadChannelsForTopic,
    selectChannel,
    loadSportMatches,
  ]);

  const handleCloudAuthAction = useCallback(async () => {
    setAuthBusy(true);
    try {
      if (firebaseUser) {
        await logOutUser();
      } else {
        await signInWithGoogle();
      }
      setErrorMessage(null);
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (
        code !== 'auth/popup-closed-by-user' &&
        code !== 'auth/cancelled-popup-request'
      ) {
        setErrorMessage(
          code === 'auth/popup-blocked'
            ? 'يرجى السماح بالنوافذ المنبثقة لإتمام تسجيل الدخول بحساب Google.'
            : 'تعذر إتمام تسجيل الدخول السحابي حالياً.'
        );
      }
    } finally {
      setAuthBusy(false);
    }
  }, [firebaseUser]);

  const handleToggleFavorite = (channelId: string) => {
    const currentlyExists = favorites.some((c) => c.id === channelId);
    const foundChannel = !currentlyExists
      ? channels.find((c) => c.id === channelId) ||
        homeFeed?.featuredChannels.find((c) => c.id === channelId) ||
        unifiedSearch?.channels.find((c) => c.id === channelId) ||
        (activeChannel?.id === channelId ? activeChannel : undefined)
      : undefined;

    setFavorites((prev) => {
      if (currentlyExists) {
        return prev.filter((c) => c.id !== channelId);
      }
      if (!foundChannel) return prev;
      return [foundChannel, ...prev];
    });

    if (firebaseUser?.uid && firebaseUser.emailVerified) {
      if (currentlyExists) {
        void removeFavoriteChannel(firebaseUser.uid, channelId).catch((err) =>
          console.error('Remove favorite failed:', err)
        );
      } else if (foundChannel) {
        void saveFavoriteChannel(firebaseUser.uid, foundChannel).catch((err) =>
          console.error('Save favorite failed:', err)
        );
      }
    }
  };

  const displayedChannels = useMemo(() => {
    if (viewMode === 'favorites') return favorites;
    return channels;
  }, [viewMode, favorites, channels]);

  const activeChannelIndex = useMemo(() => {
    if (!activeChannel) return -1;
    return displayedChannels.findIndex((c) => c.id === activeChannel.id);
  }, [activeChannel, displayedChannels]);

  const hasPrevChannel = activeChannelIndex > 0;
  const hasNextChannel =
    activeChannelIndex >= 0 && activeChannelIndex < displayedChannels.length - 1;

  const handlePrevChannel = useCallback(() => {
    if (activeChannelIndex > 0) {
      void selectChannel(displayedChannels[activeChannelIndex - 1], false);
    }
  }, [activeChannelIndex, displayedChannels, selectChannel]);

  const handleNextChannel = useCallback(() => {
    if (activeChannelIndex >= 0 && activeChannelIndex < displayedChannels.length - 1) {
      void selectChannel(displayedChannels[activeChannelIndex + 1], false);
    }
  }, [activeChannelIndex, displayedChannels, selectChannel]);

  const activeTopicName = useMemo(() => {
    if (viewMode === 'favorites') return 'القنوات المفضلة';
    return topics.find((t) => t.id === activeTopicId)?.name || 'القنوات';
  }, [viewMode, topics, activeTopicId]);

  const handleOpenMatchChannel = (match: SportMatch) => {
    if (!match.channelId) return;
    const existing = channels.find((c) => c.id === match.channelId);
    if (existing) {
      void selectChannel(existing, true);
      return;
    }
    void selectChannel(
      {
        id: match.channelId,
        name: match.title,
        topicId: 'live_matches',
        type: 'tv',
        logoUrl: match.homeLogo || match.awayLogo || '',
        rawUrl: '',
        agent: '',
        backupRaw: '',
        sources: [],
      },
      true
    );
  };

  const navItems: Array<{
    id: 'home' | 'browse' | 'series' | 'movies' | 'favorites';
    label: string;
    icon: typeof Home;
    active: boolean;
    onClick: () => void;
    hidden?: boolean;
  }> = [
    {
      id: 'home',
      label: 'الرئيسية',
      icon: Home,
      active: viewMode === 'home',
      onClick: navigateToPublicHome,
    },
    {
      id: 'browse',
      label: 'القنوات',
      icon: Tv,
      active: viewMode === 'browse' && kind === 'tv',
      onClick: handleOpenAllChannels,
    },
    {
      id: 'series',
      label: 'المسلسلات',
      icon: Clapperboard,
      active: viewMode === 'series',
      hidden: !config.vodEnabled,
      onClick: () => {
        setSearchQuery('');
        setUnifiedSearch(null);
        setSearchOpen(false);
        setPendingVodItem(null);
        setViewMode('series');
      },
    },
    {
      id: 'movies',
      label: 'الأفلام',
      icon: Film,
      active: viewMode === 'movies',
      hidden: !config.vodEnabled,
      onClick: () => {
        setSearchQuery('');
        setUnifiedSearch(null);
        setSearchOpen(false);
        setPendingVodItem(null);
        setViewMode('movies');
      },
    },
    {
      id: 'favorites',
      label: 'المفضلة',
      icon: Star,
      active: viewMode === 'favorites',
      onClick: () => {
        setSearchQuery('');
        setUnifiedSearch(null);
        setSearchOpen(false);
        setViewMode('favorites');
      },
    },
  ];

  const visibleNavItems = navItems.filter((item) => !item.hidden);
  const showUnifiedSearchOverlay = Boolean(searchQuery.trim()) && viewMode !== 'control';

  return (
    <div className="min-h-screen bg-[#060608] text-zinc-100 flex flex-col pb-[62px] md:pb-0">
      {/* Cinematic Entrance Splash (no skip button, no visible timer) */}
      <IntroSplash ready={introReady} />

      {/* Sticky Top Header (Mobile + Tablet + Desktop / TV) */}
      <header className="sticky top-0 z-40 border-b border-white/8 bg-[#060608]/95 backdrop-blur-md">
        <div className="mx-auto flex h-14 sm:h-16 max-w-[1440px] 2xl:max-w-[1720px] items-center justify-between gap-3 px-4 sm:px-6 lg:gap-8">
          {/* Zone 1: Official EILEEN Brand Mark */}
          <button
            type="button"
            data-tv-focusable="true"
            onClick={navigateToPublicHome}
            className="flex items-center rounded-xl py-1 tv-focus-target"
          >
            <MemeBrandMark compact />
          </button>

          {/* Zone 2: Desktop Single-Line Navigation Links */}
          <nav aria-label="الأقسام الرئيسية" className="hidden lg:flex items-center gap-2">
            {visibleNavItems.map((item) => {
              const renderIcon = () => {
                if (item.id === 'browse') {
                  return <AnimatedChannelsIcon active={item.active} className="h-5 w-5" />;
                }
                if (item.id === 'series') {
                  return <AnimatedSeriesIcon active={item.active} className="h-5 w-5" />;
                }
                if (item.id === 'movies') {
                  return <AnimatedMoviesIcon active={item.active} className="h-5 w-5" />;
                }
                return null;
              };
              return (
                <button
                  key={item.id}
                  type="button"
                  data-tv-focusable="true"
                  onClick={item.onClick}
                  className={`group inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-full px-4 py-2 text-sm font-bold transition-all tv-focus-target ${
                    item.active
                      ? 'bg-[#E50914] text-white shadow-[0_0_20px_-6px_rgba(229,9,20,0.9)]'
                      : 'text-zinc-300 hover:bg-white/6 hover:text-white'
                  }`}
                >
                  {renderIcon()}
                  <span>{item.label}</span>
                </button>
              );
            })}

            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => {
                setSearchQuery('');
                setUnifiedSearch(null);
                setSearchOpen(false);
                setKind('radio');
                setViewMode('browse');
              }}
              className={`whitespace-nowrap shrink-0 rounded-full px-4 py-2 text-sm font-bold transition-all tv-focus-target ${
                viewMode === 'browse' && kind === 'radio'
                  ? 'bg-[#E50914] text-white shadow-[0_0_20px_-6px_rgba(229,9,20,0.9)]'
                  : 'text-zinc-300 hover:bg-white/6 hover:text-white'
              }`}
            >
              الإذاعة
            </button>
          </nav>

          {/* Tablet Pill Search Bar (matching Tablet mockup) */}
          {viewMode !== 'control' && (
            <div className="hidden md:flex lg:hidden flex-1 max-w-md relative mx-2">
              <Search className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ابحث عن فيلم أو مسلسل أو قناة..."
                className="w-full rounded-full bg-[#121218] border border-white/12 py-2 pr-10 pl-9 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="مسح البحث"
                  onClick={() => {
                    setSearchQuery('');
                    setUnifiedSearch(null);
                  }}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {/* Zone 3: Quick Functional Actions */}
          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />

            <button
              type="button"
              data-tv-focusable="true"
              disabled={authBusy}
              onClick={() => void handleCloudAuthAction()}
              aria-label={firebaseUser ? 'تسجيل الخروج من المزامنة' : 'المزامنة السحابية عبر Google'}
              className={`flex h-10 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-full border px-3 text-xs font-bold transition-colors tv-focus-target ${
                firebaseUser
                  ? 'border-white/15 bg-[#121218] text-zinc-100 hover:border-[#E50914]/60'
                  : 'border-white/10 bg-[#121218] text-zinc-300 hover:border-[#E50914]/55 hover:text-white'
              }`}
            >
              {firebaseUser ? (
                <>
                  <LogOut className="h-3.5 w-3.5 text-[#FF3B47]" />
                  <span className="hidden sm:inline max-w-[100px] truncate">
                    {firebaseUser.displayName?.split(' ')[0] || 'حسابي'}
                  </span>
                </>
              ) : (
                <>
                  <Cloud className="h-3.5 w-3.5 text-[#FF3B47]" />
                  <span className="hidden sm:inline">مزامنة</span>
                </>
              )}
            </button>

            {viewMode !== 'control' && (
              <button
                type="button"
                data-tv-focusable="true"
                aria-label="بحث"
                onClick={() => {
                  setSearchOpen((prev) => {
                    const next = !prev;
                    if (next) {
                      setTimeout(() => searchInputRef.current?.focus(), 40);
                    }
                    return next;
                  });
                }}
                className={`flex md:hidden lg:flex h-10 w-10 items-center justify-center rounded-full border transition-colors tv-focus-target ${
                  searchOpen || searchQuery
                    ? 'border-[#FF1F2D] bg-[#E50914]/25 text-white'
                    : 'border-white/10 bg-[#121218] text-zinc-300 hover:border-[#E50914]/55 hover:text-white'
                }`}
              >
                <Search className="h-4 w-4" />
              </button>
            )}

            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => void handleForceSync()}
              disabled={syncingAll}
              aria-label="تحديث المحتوى"
              className="flex h-10 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-full bg-[#E50914] px-3.5 sm:px-4 text-xs font-bold text-white shadow-[0_0_20px_-6px_rgba(229,9,20,0.9)] hover:bg-[#FF1F2D] active:scale-95 disabled:opacity-60 tv-focus-target"
            >
              <RefreshCw className={`h-4 w-4 ${syncingAll ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">تحديث</span>
            </button>
          </div>
        </div>

        {/* Expandable Search Input (Mobile & Desktop) */}
        {(searchOpen || searchQuery) && viewMode !== 'control' && (
          <div className="md:hidden lg:block border-t border-white/8 bg-[#0B0B0F] px-4 py-2.5 sm:px-6">
            <div className="mx-auto relative max-w-[1440px] 2xl:max-w-[1720px]">
              <Search className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
              <input
                ref={searchInputRef}
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ابحث عن قناة، مسلسل، أو فيلم..."
                className="w-full rounded-full bg-[#121218] border border-white/12 py-2.5 pr-10 pl-10 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
              />
              <button
                type="button"
                aria-label="إغلاق البحث"
                onClick={() => {
                  setSearchQuery('');
                  setUnifiedSearch(null);
                  setSearchOpen(false);
                }}
                className="absolute left-3 top-1/2 -translate-y-1/2 rounded-lg p-1 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </header>

      {/* Main Workspace (Tablet has slim side rail matching Tablet mockup) */}
      <div className="mx-auto flex w-full max-w-[1440px] 2xl:max-w-[1720px] flex-1">
        {viewMode !== 'control' && (
          <aside
            aria-label="شريط التنقل الجانبي"
            className="hidden md:flex lg:hidden w-20 shrink-0 flex-col items-center gap-2 border-l border-white/8 bg-[#08080C] py-4 sticky top-16 h-[calc(100vh-4rem)]"
          >
            {visibleNavItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-tv-focusable="true"
                  onClick={item.onClick}
                  className={`flex w-16 flex-col items-center justify-center gap-1 rounded-2xl py-2.5 text-[10px] font-bold transition-all tv-focus-target ${
                    item.active
                      ? 'bg-[#E50914] text-white shadow-[0_0_20px_-6px_rgba(229,9,20,0.95)]'
                      : 'text-zinc-400 hover:bg-white/6 hover:text-white'
                  }`}
                >
                  <Icon className="h-5 w-5" />
                  <span className="leading-tight">{item.label}</span>
                </button>
              );
            })}

            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => {
                setSearchQuery('');
                setUnifiedSearch(null);
                setKind('radio');
                setViewMode('browse');
              }}
              className={`flex w-16 flex-col items-center justify-center gap-1 rounded-2xl py-2.5 text-[10px] font-bold transition-all tv-focus-target ${
                viewMode === 'browse' && kind === 'radio'
                  ? 'bg-[#E50914] text-white shadow-[0_0_20px_-6px_rgba(229,9,20,0.95)]'
                  : 'text-zinc-400 hover:bg-white/6 hover:text-white'
              }`}
            >
              <Radio className="h-5 w-5" />
              <span className="leading-tight">الإذاعة</span>
            </button>
          </aside>
        )}

        <main className="min-w-0 flex-1 flex flex-col gap-5 sm:px-6 sm:py-5">
          {errorMessage && (viewMode === 'browse' || viewMode === 'home') && (
            <div className="mx-4 sm:mx-0 mt-3 sm:mt-0 flex items-center justify-between gap-3 rounded-xl bg-[#1A0C0E] border border-[#E50914]/40 px-4 py-2.5 text-xs text-zinc-100">
              <span>{errorMessage}</span>
              <button
                type="button"
                onClick={() => void handleForceSync()}
                className="shrink-0 rounded-lg bg-[#E50914] px-3 py-1 font-bold text-white"
              >
                إعادة المحاولة
              </button>
            </div>
          )}

          {/* Unified Live Search Results Overlay */}
          {showUnifiedSearchOverlay ? (
            <div className="animate-stage-in space-y-6 px-4 py-3 sm:px-0 sm:py-0">
              <div className="flex items-center justify-between gap-3">
                <h2 className="font-display text-base sm:text-lg font-extrabold text-white">
                  نتائج البحث عن: {searchQuery}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setUnifiedSearch(null);
                    setSearchOpen(false);
                  }}
                  className="rounded-full border border-white/15 bg-white/5 px-3.5 py-1.5 text-xs font-bold text-zinc-200 hover:bg-[#E50914] hover:border-[#FF1F2D]"
                >
                  مسح البحث
                </button>
              </div>

              {searching ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-3">
                  {Array.from({ length: 8 }).map((_, idx) => (
                    <div key={idx} className="h-36 animate-pulse rounded-2xl bg-[#121218]" />
                  ))}
                </div>
              ) : (
                <>
                  {unifiedSearch && unifiedSearch.channels.length > 0 && (
                    <section className="space-y-3">
                      <h3 className="font-display text-sm font-bold text-zinc-200">
                        القنوات ({unifiedSearch.channels.length})
                      </h3>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
                        {unifiedSearch.channels.map((ch) => (
                          <ChannelCard
                            key={`search_${ch.id}`}
                            channel={ch}
                            isActive={activeChannel?.id === ch.id}
                            isFavorite={favoriteIds.has(ch.id)}
                            onSelect={(selected) => {
                              setSearchQuery('');
                              setUnifiedSearch(null);
                              setSearchOpen(false);
                              void selectChannel(selected, false);
                            }}
                            onToggleFavorite={handleToggleFavorite}
                          />
                        ))}
                      </div>
                    </section>
                  )}

                  {unifiedSearch && unifiedSearch.series.length > 0 && (
                    <section className="space-y-3">
                      <h3 className="font-display text-sm font-bold text-zinc-200">
                        المسلسلات ({unifiedSearch.series.length})
                      </h3>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5 xl:grid-cols-6">
                        {unifiedSearch.series.map((item) => (
                          <button
                            key={`s_${item.id}`}
                            type="button"
                            onClick={() => handleOpenVodItem(item)}
                            className="group overflow-hidden rounded-2xl border border-white/10 bg-[#121218] text-right hover:border-[#E50914]/70"
                          >
                            <div className="aspect-[2/3] w-full bg-[#0A0A0E] overflow-hidden">
                              {item.imageUrl ? (
                                <img
                                  src={item.imageUrl}
                                  alt={item.name}
                                  loading="lazy"
                                  referrerPolicy="no-referrer"
                                  className="h-full w-full object-cover group-hover:scale-105 transition-transform"
                                />
                              ) : (
                                <div className="flex h-full w-full items-center justify-center bg-[#1A0C0E]">
                                  <Clapperboard className="h-7 w-7 text-[#FF3B47]" />
                                </div>
                              )}
                            </div>
                            <div className="p-2.5 text-xs font-bold text-zinc-100 line-clamp-2">
                              {item.name}
                            </div>
                          </button>
                        ))}
                      </div>
                    </section>
                  )}

                  {unifiedSearch && unifiedSearch.movies.length > 0 && (
                    <section className="space-y-3">
                      <h3 className="font-display text-sm font-bold text-zinc-200">
                        الأفلام ({unifiedSearch.movies.length})
                      </h3>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5 xl:grid-cols-6">
                        {unifiedSearch.movies.map((item) => (
                          <button
                            key={`m_${item.id}`}
                            type="button"
                            onClick={() => handleOpenVodItem(item)}
                            className="group overflow-hidden rounded-2xl border border-white/10 bg-[#121218] text-right hover:border-[#E50914]/70"
                          >
                            <div className="aspect-[2/3] w-full bg-[#0A0A0E] overflow-hidden">
                              {item.imageUrl ? (
                                <img
                                  src={item.imageUrl}
                                  alt={item.name}
                                  loading="lazy"
                                  referrerPolicy="no-referrer"
                                  className="h-full w-full object-cover group-hover:scale-105 transition-transform"
                                />
                              ) : (
                                <div className="flex h-full w-full items-center justify-center bg-[#1A0C0E]">
                                  <Film className="h-7 w-7 text-[#FF3B47]" />
                                </div>
                              )}
                            </div>
                            <div className="p-2.5 text-xs font-bold text-zinc-100 line-clamp-2">
                              {item.name}
                            </div>
                          </button>
                        ))}
                      </div>
                    </section>
                  )}

                  {unifiedSearch &&
                    unifiedSearch.channels.length === 0 &&
                    unifiedSearch.series.length === 0 &&
                    unifiedSearch.movies.length === 0 && (
                      <div className="rounded-2xl border border-white/10 bg-[#121218] py-14 text-center text-sm text-zinc-400">
                        لا توجد نتائج مطابقة حالياً
                      </div>
                    )}
                </>
              )}
            </div>
          ) : viewMode === 'home' ? (
            <div className="animate-stage-in">
              <MemeHome
                feed={homeFeed}
                loading={loadingHome}
                onOpenChannel={(ch) => void selectChannel(ch, false)}
                onOpenAllChannels={handleOpenAllChannels}
                onOpenSeriesSection={() => {
                  setPendingVodItem(null);
                  setViewMode('series');
                }}
                onOpenMoviesSection={() => {
                  setPendingVodItem(null);
                  setViewMode('movies');
                }}
                onOpenVodItem={handleOpenVodItem}
              />
            </div>
          ) : (viewMode === 'series' || viewMode === 'movies') && config.vodEnabled ? (
            <div className="animate-stage-in py-3 sm:py-0">
              <SeriesHub
                fgCode={config.fgCode}
                defaultQuality={config.defaultQuality}
                antiFreezeEnabled={config.antiFreezeEnabled}
                initialCategoryFilter={viewMode === 'movies' ? 'movies' : 'series'}
                initialShow={pendingVodItem}
                onInitialShowConsumed={() => setPendingVodItem(null)}
              />
            </div>
          ) : viewMode === 'control' ? (
            <div className="animate-stage-in py-3 sm:py-0">
              <MemeAdminGate
                authToken={adminToken}
                config={config}
                status={syncStatus}
                onAuthenticated={(token) => setAdminToken(token)}
                onLogout={() => {
                  setAdminToken(null);
                  void fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
                }}
                onConfigUpdated={(next) => {
                  setConfig(next);
                  void refreshStatusAndConfig();
                }}
                onForceFullSync={handleForceSync}
                onBackToApp={navigateToPublicHome}
              />
            </div>
          ) : (
            <div className="flex flex-col gap-5 lg:flex-row lg:items-start animate-stage-in">
              {/* Desktop Category Column */}
              <div className="hidden lg:block">
                <CategorySidebar
                  kind={kind}
                  topics={topics}
                  activeTopicId={activeTopicId}
                  loading={loadingTopics}
                  onSelectTopic={handleSelectTopic}
                />
              </div>

              <div className="min-w-0 flex-1 space-y-5">
                {/* Multi-Server Broadcast Video Stage */}
                <VideoStage
                  channel={activeChannel}
                  sources={activeSources}
                  activeSourceIndex={activeSourceIndex}
                  loadingStreams={loadingStreams}
                  isFavorite={activeChannel ? favoriteIds.has(activeChannel.id) : false}
                  defaultQuality={config.defaultQuality}
                  antiFreezeEnabled={config.antiFreezeEnabled}
                  dockChannels={displayedChannels}
                  hasPrevChannel={hasPrevChannel}
                  hasNextChannel={hasNextChannel}
                  onPrevChannel={handlePrevChannel}
                  onNextChannel={handleNextChannel}
                  onSelectChannel={(selected) => void selectChannel(selected, false)}
                  onSelectSource={(idx) => setActiveSourceIndex(idx)}
                  onRefreshStreams={() => {
                    if (activeChannel) {
                      void selectChannel(activeChannel, true);
                    }
                  }}
                  onSilentRefreshStreams={silentRefreshActiveChannel}
                  onToggleFavorite={handleToggleFavorite}
                />

                {/* Live Matches Strip when Sports is active */}
                {isSportsActive && sportMatches.length > 0 && (
                  <section className="px-4 sm:px-0 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h2 className="font-display text-sm font-extrabold text-white">
                        مباريات اليوم
                      </h2>
                      <span className="font-mono-num text-xs text-zinc-400">
                        {sportMatches.length} مباراة
                      </span>
                    </div>
                    <div className="no-scrollbar flex items-stretch gap-2.5 overflow-x-auto pb-1">
                      {sportMatches.slice(0, 20).map((match) => (
                        <button
                          key={match.id}
                          type="button"
                          data-tv-focusable="true"
                          onClick={() => handleOpenMatchChannel(match)}
                          disabled={!match.channelId}
                          className="meme-channel-tile flex w-60 shrink-0 flex-col justify-between rounded-2xl p-3 text-right disabled:opacity-75 tv-focus-target"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                            <span className="truncate">{match.league}</span>
                            <span className="font-mono-num shrink-0 text-[#FF4D58] font-bold">
                              {match.status || match.time}
                            </span>
                          </div>
                          <div className="mt-2 flex items-center justify-between gap-2 text-xs font-bold text-zinc-100">
                            <span className="truncate flex-1">{match.homeTeam || match.title}</span>
                            {match.awayTeam && (
                              <>
                                <span className="text-[10px] text-zinc-500">×</span>
                                <span className="truncate flex-1 text-left">{match.awayTeam}</span>
                              </>
                            )}
                          </div>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {/* Mobile & Tablet Category Bar */}
                <div className="px-4 sm:px-0 lg:hidden">
                  <CategorySidebar
                    kind={kind}
                    topics={topics}
                    activeTopicId={activeTopicId}
                    loading={loadingTopics}
                    onSelectTopic={handleSelectTopic}
                  />
                </div>

                {viewMode === 'favorites' && (
                  <div className="px-4 sm:px-0 space-y-4">
                    {!firebaseUser || !firebaseUser.emailVerified ? (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#101015] p-4">
                        <div className="space-y-1">
                          <h3 className="font-display text-sm font-extrabold text-white">
                            المزامنة السحابية عبر الأجهزة
                          </h3>
                          <p className="text-xs text-zinc-400">
                            {firebaseUser && !firebaseUser.emailVerified
                              ? 'يرجى تأكيد بريدك الإلكتروني في حساب Google لتفعيل المزامنة السحابية وحفظ الروابط.'
                              : 'سجّل الدخول بحساب Google لحفظ قنواتك المفضلة وروابط البث المرخصة عبر جميع أجهزتك.'}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={authBusy}
                          onClick={() => void handleCloudAuthAction()}
                          className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl bg-[#E50914] px-4 text-xs font-bold text-white hover:bg-[#FF1F2D] disabled:opacity-60"
                        >
                          <Cloud className="h-4 w-4" />
                          <span>
                            {firebaseUser ? 'تسجيل الخروج' : 'تسجيل الدخول بحساب Google'}
                          </span>
                        </button>
                      </div>
                    ) : (
                      <>
                        {watchHistory.length > 0 && (
                          <section className="rounded-2xl border border-white/10 bg-[#101015] p-4 space-y-2.5">
                            <div className="flex items-center justify-between">
                              <h3 className="font-display text-sm font-extrabold text-white">
                                شوهد مؤخراً
                              </h3>
                              <span className="font-mono-num text-xs text-zinc-400">
                                {watchHistory.length}
                              </span>
                            </div>
                            <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1">
                              {watchHistory.map((item) => (
                                <button
                                  key={item.itemId}
                                  type="button"
                                  onClick={() =>
                                    void selectChannel(
                                      {
                                        id: item.itemId,
                                        name: item.title,
                                        topicId: 'hot_now',
                                        type: item.kind === 'radio' ? 'radio' : 'tv',
                                        logoUrl: item.logoUrl,
                                        rawUrl: '',
                                        agent: '',
                                        backupRaw: '',
                                        sources: [],
                                      },
                                      false
                                    )
                                  }
                                  className="shrink-0 rounded-xl border border-white/10 bg-[#16161E] px-3 py-2 text-xs font-bold text-zinc-100 hover:border-[#E50914]/60 hover:text-white"
                                >
                                  {item.title}
                                </button>
                              ))}
                            </div>
                          </section>
                        )}

                        <AuthorizedPlaylistsPanel
                          playlists={cloudPlaylists}
                          loading={loadingCloudPlaylists}
                          onAdd={async (input) => {
                            const created = await saveAuthorizedPlaylistItem(
                              firebaseUser.uid,
                              input
                            );
                            setCloudPlaylists((prev) => [
                              created,
                              ...prev.filter((item) => item.playlistId !== created.playlistId),
                            ]);
                          }}
                          onDelete={async (playlistId) => {
                            await deleteAuthorizedPlaylistItem(
                              firebaseUser.uid,
                              playlistId
                            );
                            setCloudPlaylists((prev) =>
                              prev.filter((item) => item.playlistId !== playlistId)
                            );
                          }}
                          onPlay={(ch) => void selectChannel(ch, false)}
                        />
                      </>
                    )}
                  </div>
                )}

                {/* Channels Grid */}
                <section className="px-4 sm:px-0 space-y-3 pb-4">
                  <div className="flex items-center justify-between">
                    <h2 className="font-display text-sm sm:text-base font-extrabold text-white">
                      {activeTopicName}
                    </h2>
                    <span className="text-xs text-zinc-400 font-mono-num">
                      {displayedChannels.length} قناة
                    </span>
                  </div>

                  {loadingChannels && viewMode === 'browse' ? (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
                      {Array.from({ length: 10 }).map((_, idx) => (
                        <div
                          key={idx}
                          className="h-36 animate-pulse rounded-2xl bg-[#121218]"
                        />
                      ))}
                    </div>
                  ) : displayedChannels.length === 0 ? (
                    <div className="flex flex-col items-center justify-center rounded-2xl bg-[#121218] border border-white/10 py-12 px-4 text-center">
                      <Tv className="mb-2 h-7 w-7 text-zinc-600" />
                      <p className="text-sm font-semibold text-zinc-200">
                        {viewMode === 'favorites' ? 'لا توجد قنوات مفضلة' : 'لا توجد قنوات متاحة'}
                      </p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
                      {displayedChannels.map((ch) => (
                        <ChannelCard
                          key={`${ch.topicId}_${ch.id}`}
                          channel={ch}
                          isActive={activeChannel?.id === ch.id}
                          isFavorite={favoriteIds.has(ch.id)}
                          onSelect={(selected) => void selectChannel(selected, false)}
                          onToggleFavorite={handleToggleFavorite}
                        />
                      ))}
                    </div>
                  )}
                </section>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* 5-Tab Mobile Bottom Bar (exact match to Mobile mockup) */}
      <nav
        aria-label="التنقل السفلي"
        className={`fixed bottom-0 inset-x-0 z-40 grid ${
          visibleNavItems.length === 5 ? 'grid-cols-5' : 'grid-cols-3'
        } border-t border-[#E50914]/35 bg-[#08080C]/98 backdrop-blur-md md:hidden pb-[env(safe-area-inset-bottom)]`}
      >
        {visibleNavItems.map((item) => {
          const Icon = item.icon;
          const renderMobileIcon = () => {
            if (item.id === 'browse') {
              return <AnimatedChannelsIcon active={item.active} className="h-6 w-6" />;
            }
            if (item.id === 'series') {
              return <AnimatedSeriesIcon active={item.active} className="h-6 w-6" />;
            }
            if (item.id === 'movies') {
              return <AnimatedMoviesIcon active={item.active} className="h-6 w-6" />;
            }
            return (
              <Icon className={`h-5 w-5 ${item.active && item.id === 'favorites' ? 'fill-[#FF3B47]' : ''}`} />
            );
          };
          return (
            <button
              key={item.id}
              type="button"
              onClick={item.onClick}
              className={`group relative flex flex-col items-center justify-center gap-0.5 min-h-[56px] text-[10px] font-bold transition-colors ${
                item.active
                  ? 'text-[#FF3B47] bg-gradient-to-t from-[#E50914]/22 to-transparent'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {renderMobileIcon()}
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      <OfflineIndicator />
    </div>
  );
}
