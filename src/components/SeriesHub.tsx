import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ChevronLeft,
  Film,
  Layers,
  Play,
  RefreshCw,
  Search,
  Tv2,
  X,
} from 'lucide-react';
import { VideoStage } from './VideoStage';
import { AnimatedMoviesIcon, AnimatedSeriesIcon } from './AnimatedCategoryIcons';
import { useRealtimeWatch } from '../hooks/useRealtimeWatch';
import type {
  QualityPreset,
  StreamSource,
  VodEpisode,
  VodItem,
  VodTopic,
} from '../types/broadcast';

interface SeriesHubProps {
  fgCode: string;
  defaultQuality: QualityPreset;
  antiFreezeEnabled: boolean;
  initialCategoryFilter?: 'all' | 'series' | 'movies';
  initialShow?: VodItem | null;
  onInitialShowConsumed?: () => void;
}

type CategoryFilter = 'all' | 'series' | 'movies';

function VodPosterImage({ item }: { item: VodItem }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [item.imageUrl]);

  if (item.imageUrl && !failed) {
    return (
      <img
        src={item.imageUrl}
        alt={item.name}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
      />
    );
  }

  return (
    <div className="flex h-full w-full flex-col items-center justify-center p-3 text-center bg-gradient-to-b from-[#2A0B0F] to-[#0A0A0E]">
      {item.isSeries ? (
        <Tv2 className="mb-2 h-8 w-8 text-[#FF3B47]/80" />
      ) : (
        <Film className="mb-2 h-8 w-8 text-[#FF3B47]/80" />
      )}
      <span className="line-clamp-2 text-xs font-bold text-zinc-200">{item.name}</span>
    </div>
  );
}

export function SeriesHub({
  fgCode,
  defaultQuality,
  antiFreezeEnabled,
  initialCategoryFilter = 'all',
  initialShow = null,
  onInitialShowConsumed,
}: SeriesHubProps) {
  const [topics, setTopics] = useState<VodTopic[]>([]);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>(initialCategoryFilter);
  const [activeTopicId, setActiveTopicId] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [items, setItems] = useState<VodItem[]>([]);
  const [loadingTopics, setLoadingTopics] = useState<boolean>(true);
  const [loadingItems, setLoadingItems] = useState<boolean>(false);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchResults, setSearchResults] = useState<VodItem[] | null>(null);
  const [searching, setSearching] = useState<boolean>(false);

  const [selectedShow, setSelectedShow] = useState<VodItem | null>(null);
  const [episodes, setEpisodes] = useState<VodEpisode[]>([]);
  const [loadingEpisodes, setLoadingEpisodes] = useState<boolean>(false);
  const [activeEpisode, setActiveEpisode] = useState<VodEpisode | null>(null);

  const [vodSources, setVodSources] = useState<StreamSource[]>([]);
  const [activeSourceIndex, setActiveSourceIndex] = useState<number>(0);
  const [loadingStreams, setLoadingStreams] = useState<boolean>(false);
  const vodSourcesRef = useRef<StreamSource[]>(vodSources);
  vodSourcesRef.current = vodSources;
  const activeSourceIndexRef = useRef<number>(activeSourceIndex);
  activeSourceIndexRef.current = activeSourceIndex;
  const activeVodTargetRef = useRef<string>('');
  activeVodTargetRef.current = activeEpisode ? activeEpisode.id : selectedShow?.id || '';

  useEffect(() => {
    setCategoryFilter(initialCategoryFilter);
  }, [initialCategoryFilter]);

  const loadTopics = useCallback(
    async (force = false) => {
      setLoadingTopics(true);
      try {
        const params = new URLSearchParams({ fgCode, lang: 'ar' });
        if (force) params.set('refresh', '1');
        const res = await fetch(`/api/vod/topics?${params.toString()}`);
        if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
          const data = (await res.json()) as { topics: VodTopic[] };
          const list = data.topics || [];
          setTopics(list);
          if (list.length > 0) {
            const preferred =
              (initialCategoryFilter === 'movies'
                ? list.find((t) => t.categoryKind === 'movies')
                : initialCategoryFilter === 'series'
                ? list.find((t) => t.id.includes('ramadan2026')) ||
                  list.find((t) => t.categoryKind === 'series')
                : list.find((t) => t.id.includes('ramadan2026')) ||
                  list.find((t) => t.id === 'most_watched')) || list[0];
            setActiveTopicId((prev) => prev || preferred.id);
          }
        }
      } catch {
        // Keep existing topics on temporary disruption
      } finally {
        setLoadingTopics(false);
      }
    },
    [fgCode, initialCategoryFilter]
  );

  // When category filter changes, ensure active topic belongs to that filter
  useEffect(() => {
    if (topics.length === 0) return;
    if (categoryFilter === 'all') return;
    const current = topics.find((t) => t.id === activeTopicId);
    if (!current || current.categoryKind !== categoryFilter) {
      const next =
        (categoryFilter === 'series'
          ? topics.find((t) => t.categoryKind === 'series' && t.id.includes('ramadan2026'))
          : undefined) || topics.find((t) => t.categoryKind === categoryFilter);
      if (next) {
        setActiveTopicId(next.id);
        setPage(1);
      }
    }
  }, [categoryFilter, topics, activeTopicId]);

  const loadPage = useCallback(
    async (topicId: string, pageNum: number, force = false) => {
      if (!topicId) return;
      setLoadingItems(true);
      try {
        const params = new URLSearchParams({
          topic: topicId,
          page: String(pageNum),
          fgCode,
          lang: 'ar',
        });
        if (force) params.set('refresh', '1');
        const res = await fetch(`/api/vod/items?${params.toString()}`);
        if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
          const data = (await res.json()) as { items: VodItem[] };
          setItems(data.items || []);
        }
      } catch {
        // Keep empty/existing items on error
      } finally {
        setLoadingItems(false);
      }
    },
    [fgCode]
  );

  useEffect(() => {
    void loadTopics(false);
  }, [loadTopics]);

  useEffect(() => {
    if (activeTopicId && searchResults === null) {
      void loadPage(activeTopicId, page, false);
    }
  }, [activeTopicId, page, searchResults, loadPage]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults(null);
      setSearching(false);
      return;
    }
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(
          `/api/vod/search?q=${encodeURIComponent(q)}&fgCode=${encodeURIComponent(fgCode)}&lang=ar`
        );
        if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
          const data = (await res.json()) as { items: VodItem[] };
          setSearchResults(data.items || []);
        }
      } catch {
        setSearchResults([]);
      } finally {
        setSearching(false);
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [searchQuery, fgCode]);

  const loadStreamsForId = useCallback(
    async (targetId: string, force = false) => {
      if (!force) {
        setLoadingStreams(true);
        setVodSources([]);
        setActiveSourceIndex(0);
      } else {
        setLoadingStreams(true);
      }
      try {
        const params = new URLSearchParams({ id: targetId, fgCode, lang: 'ar' });
        if (force) params.set('refresh', '1');
        const res = await fetch(`/api/vod/streams?${params.toString()}`);
        if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
          const data = (await res.json()) as { sources: StreamSource[] };
          if (activeVodTargetRef.current !== targetId) return;
          const nextSources = data.sources || [];
          if (nextSources.length > 0 || !force) {
            if (!force) {
              setVodSources(nextSources);
              setActiveSourceIndex(0);
            } else {
              const curId = vodSourcesRef.current[activeSourceIndexRef.current]?.id;
              const keepIdx = curId ? nextSources.findIndex((s) => s.id === curId) : -1;
              setVodSources(nextSources);
              setActiveSourceIndex(keepIdx >= 0 ? keepIdx : 0);
            }
          }
        }
      } catch {
        if (!force && activeVodTargetRef.current === targetId) setVodSources([]);
      } finally {
        if (activeVodTargetRef.current === targetId) setLoadingStreams(false);
      }
    },
    [fgCode]
  );

  const silentRefreshVodStreams = useCallback(
    async (useCacheFirst = false): Promise<boolean> => {
      const targetId = activeVodTargetRef.current;
      if (!targetId) return false;
      try {
        const params = new URLSearchParams({
          id: targetId,
          fgCode,
          lang: 'ar',
        });
        if (!useCacheFirst) {
          params.set('refresh', '1');
        }
      const res = await fetch(`/api/vod/streams?${params.toString()}`);
      if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) {
        return false;
      }
      const data = (await res.json()) as { sources: StreamSource[] };
      if (activeVodTargetRef.current !== targetId) return false;
      const nextSources = [...(data.sources || [])];
      if (nextSources.length === 0) return false;
      const currentSource = vodSourcesRef.current[activeSourceIndexRef.current];
      let keepIdx = -1;
      if (currentSource) {
        keepIdx = nextSources.findIndex(
          (s) =>
            s.id === currentSource.id ||
            (currentSource.proxiedUrl && s.proxiedUrl === currentSource.proxiedUrl)
        );
        if (keepIdx < 0) {
          nextSources.unshift(currentSource);
          keepIdx = 0;
        }
      }
      setVodSources(nextSources);
      setActiveSourceIndex(keepIdx >= 0 ? keepIdx : 0);
      return true;
    } catch {
      return false;
    }
  }, [fgCode]);

  useRealtimeWatch({
    entryKey: activeEpisode?.id || (!selectedShow?.isSeries ? selectedShow?.id : null) || null,
    kind: 'vod',
    onUpdated: () => silentRefreshVodStreams(true),
  });

  const handleOpenItem = useCallback(
    async (item: VodItem) => {
      setSelectedShow(item);
      setActiveEpisode(null);
      setEpisodes([]);
      setVodSources([]);
      window.scrollTo({ top: 0, behavior: 'smooth' });

      if (item.isSeries) {
        setLoadingEpisodes(true);
        try {
          const res = await fetch(
            `/api/vod/episodes?id=${encodeURIComponent(item.id)}&fgCode=${encodeURIComponent(fgCode)}&lang=ar`
          );
          if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
            const data = (await res.json()) as { episodes: VodEpisode[] };
            const eps = data.episodes || [];
            setEpisodes(eps);
            if (eps.length > 0) {
              setActiveEpisode(eps[0]);
              void loadStreamsForId(eps[0].id, false);
              return;
            }
          }
        } catch {
          // Fallback to item stream probe
        } finally {
          setLoadingEpisodes(false);
        }
      }

      void loadStreamsForId(item.id, false);
    },
    [fgCode, loadStreamsForId]
  );

  // Open an item routed directly from the Home screen or Unified Search
  useEffect(() => {
    if (initialShow) {
      void handleOpenItem(initialShow);
      onInitialShowConsumed?.();
    }
  }, [initialShow, handleOpenItem, onInitialShowConsumed]);

  const handleSelectEpisode = (ep: VodEpisode) => {
    setActiveEpisode(ep);
    void loadStreamsForId(ep.id, false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const filteredTopics = useMemo(() => {
    if (categoryFilter === 'all') return topics;
    return topics.filter((t) => t.categoryKind === categoryFilter);
  }, [topics, categoryFilter]);

  const displayedItems = searchResults !== null ? searchResults : items;
  const activeTopicName = useMemo(() => {
    if (searchResults !== null) return `نتائج البحث: ${searchQuery}`;
    return (
      topics.find((t) => t.id === activeTopicId)?.name ||
      (categoryFilter === 'movies' ? 'الأفلام' : 'المسلسلات والأفلام')
    );
  }, [searchResults, searchQuery, topics, activeTopicId, categoryFilter]);

  const currentPlaybackTitle = selectedShow
    ? activeEpisode
      ? `${selectedShow.name} — ${activeEpisode.displayTitle}`
      : selectedShow.name
    : '';

  return (
    <div className="space-y-5">
      {/* VOD Player Stage when a Show/Movie is selected */}
      {selectedShow && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-0">
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => {
                setSelectedShow(null);
                setActiveEpisode(null);
                setEpisodes([]);
                setVodSources([]);
              }}
              className="flex min-h-[42px] items-center gap-2 rounded-xl bg-[#121218] border border-white/12 px-4 py-2 text-xs font-bold text-zinc-200 hover:border-[#E50914]/60 hover:text-white transition-all tv-focus-target"
            >
              <ArrowRight className="h-4 w-4" />
              <span>العودة إلى المكتبة</span>
            </button>

            <div className="text-right">
              <h2 className="font-display text-sm sm:text-base font-extrabold text-white">
                {selectedShow.name}
              </h2>
              {activeEpisode && (
                <p className="text-xs font-semibold text-[#FF4D58]">{activeEpisode.displayTitle}</p>
              )}
            </div>
          </div>

          <VideoStage
            channel={null}
            customTitle={currentPlaybackTitle}
            customSubtitle={activeEpisode ? selectedShow.name : 'مشاهدة مباشرة متعددة السيرفرات'}
            isLiveStream={false}
            sources={vodSources}
            activeSourceIndex={activeSourceIndex}
            loadingStreams={loadingStreams}
            defaultQuality={defaultQuality}
            antiFreezeEnabled={antiFreezeEnabled}
            onSelectSource={(idx) => setActiveSourceIndex(idx)}
            onRefreshStreams={() => {
              const targetId = activeEpisode ? activeEpisode.id : selectedShow.id;
              void loadStreamsForId(targetId, true);
            }}
            onSilentRefreshStreams={silentRefreshVodStreams}
          />

          {/* Episodes Drawer / Grid */}
          {(loadingEpisodes || episodes.length > 0) && (
            <section className="mx-4 sm:mx-0 rounded-2xl bg-[#121218] border border-white/10 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Layers className="h-4 w-4 text-[#FF1F2D]" />
                  <h3 className="font-display text-sm font-extrabold text-white">
                    الحلقات المتوفرة
                  </h3>
                </div>
                <span className="font-mono-num text-xs text-zinc-400">
                  {episodes.length} حلقة
                </span>
              </div>

              {loadingEpisodes ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2">
                  {Array.from({ length: 6 }).map((_, idx) => (
                    <div key={idx} className="h-11 animate-pulse rounded-xl bg-white/5" />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2 max-h-64 overflow-y-auto pl-1">
                  {episodes.map((ep) => {
                    const isCurrent = activeEpisode?.id === ep.id;
                    return (
                      <button
                        key={ep.id}
                        type="button"
                        data-tv-focusable="true"
                        onClick={() => handleSelectEpisode(ep)}
                        className={`flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition-all active:scale-95 tv-focus-target ${
                          isCurrent
                            ? 'border-[#FF1F2D] bg-[#E50914] text-white shadow-[0_0_16px_-6px_rgba(229,9,20,0.9)]'
                            : 'border-white/10 bg-[#0A0A0E] text-zinc-200 hover:border-[#E50914]/55 hover:bg-[#191319]'
                        }`}
                      >
                        <Play className="h-3 w-3 shrink-0" />
                        <span className="truncate">{ep.displayTitle}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* Search & Filter Toolbar */}
      <div className="px-4 sm:px-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 rounded-xl bg-[#121218] border border-white/10 self-start">
          {(
            [
              { id: 'all', label: 'الكل' },
              { id: 'series', label: 'المسلسلات' },
              { id: 'movies', label: 'الأفلام' },
            ] as const
          ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                data-tv-focusable="true"
                onClick={() => setCategoryFilter(tab.id)}
                className={`group inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold whitespace-nowrap transition-all min-h-[38px] tv-focus-target ${
                  categoryFilter === tab.id
                    ? 'bg-[#E50914] text-white shadow-[0_0_14px_-4px_rgba(229,9,20,0.9)]'
                    : 'text-zinc-300 hover:text-white'
                }`}
              >
                {tab.id === 'series' && (
                  <AnimatedSeriesIcon active={categoryFilter === 'series'} className="h-4 w-4" />
                )}
                {tab.id === 'movies' && (
                  <AnimatedMoviesIcon active={categoryFilter === 'movies'} className="h-4 w-4" />
                )}
                <span>{tab.label}</span>
              </button>
            ))}
        </div>

        <div className="relative flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="ابحث عن فيلم أو مسلسل..."
            className="w-full rounded-full bg-[#121218] border border-white/12 py-2.5 pr-10 pl-9 text-xs sm:text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSearchResults(null);
              }}
              aria-label="مسح البحث"
              className="absolute left-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-zinc-400 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Category Topics Rail */}
      <div className="px-4 sm:px-0">
        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1.5">
          {loadingTopics && topics.length === 0 ? (
            Array.from({ length: 8 }).map((_, idx) => (
              <div key={idx} className="h-10 w-28 shrink-0 animate-pulse rounded-xl bg-white/5" />
            ))
          ) : (
            filteredTopics.map((topic) => {
              const selected = topic.id === activeTopicId && searchResults === null;
              return (
                <button
                  key={topic.id}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchResults(null);
                    setActiveTopicId(topic.id);
                    setPage(1);
                  }}
                  className={`shrink-0 whitespace-nowrap rounded-xl px-4 py-2.5 text-xs font-bold transition-all min-h-[42px] active:scale-95 tv-focus-target ${
                    selected
                      ? 'bg-[#E50914] text-white shadow-[0_0_16px_-6px_rgba(229,9,20,0.9)]'
                      : 'bg-[#121218] border border-white/10 text-zinc-300 hover:border-[#E50914]/55 hover:text-white'
                  }`}
                >
                  {topic.name}
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* VOD Items Grid */}
      <section className="px-4 sm:px-0 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-sm sm:text-base font-extrabold text-white">
              {activeTopicName}
            </h2>
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() =>
                searchResults !== null
                  ? void loadTopics(true)
                  : void loadPage(activeTopicId, page, true)
              }
              aria-label="تحديث القائمة"
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/6 text-zinc-300 hover:bg-[#E50914] hover:text-white tv-focus-target"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingItems ? 'animate-spin' : ''}`} />
            </button>
          </div>
          <span className="font-mono-num text-xs text-zinc-400">
            {searching ? 'جارٍ البحث...' : `${displayedItems.length} عرض`}
          </span>
        </div>

        {(loadingItems && searchResults === null) || searching ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {Array.from({ length: 12 }).map((_, idx) => (
              <div key={idx} className="aspect-[2/3] animate-pulse rounded-2xl bg-[#121218]" />
            ))}
          </div>
        ) : displayedItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl bg-[#121218] border border-white/10 py-14 text-center">
            <Film className="mb-2 h-8 w-8 text-zinc-600" />
            <p className="text-sm font-semibold text-zinc-300">لا توجد عروض متاحة حالياً</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {displayedItems.map((item) => (
              <button
                key={item.id}
                type="button"
                data-tv-focusable="true"
                onClick={() => void handleOpenItem(item)}
                className={`group flex flex-col overflow-hidden rounded-2xl bg-[#121218] border text-right transition-all duration-150 hover:-translate-y-0.5 active:scale-[0.98] tv-focus-target ${
                  selectedShow?.id === item.id
                    ? 'border-[#FF1F2D] shadow-[0_0_24px_-8px_rgba(229,9,20,0.85)]'
                    : 'border-white/10 hover:border-[#E50914]/65'
                }`}
              >
                <div className="relative aspect-[2/3] w-full overflow-hidden bg-[#0A0A0E]">
                  <VodPosterImage item={item} />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/15 to-transparent" />
                  <span className="absolute bottom-2 right-2 text-[11px] font-semibold text-zinc-200">
                    {item.isSeries ? 'مسلسل' : 'فيلم'}
                  </span>
                </div>
                <div className="p-2.5">
                  <h3 className="line-clamp-2 text-xs font-bold leading-snug text-zinc-100 group-hover:text-[#FF5560] transition-colors">
                    {item.name}
                  </h3>
                </div>
              </button>
            ))}
          </div>
        )}

        {/* Pagination */}
        {searchResults === null && displayedItems.length > 0 && (
          <div className="flex items-center justify-center gap-3 pt-2">
            <button
              type="button"
              data-tv-focusable="true"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#121218] border border-white/10 px-4 py-2 text-xs font-bold text-zinc-200 hover:border-[#E50914]/60 disabled:opacity-40 tv-focus-target"
            >
              <span>السابق</span>
            </button>
            <span className="font-mono-num text-xs font-bold text-zinc-300">
              صفحة {page}
            </span>
            <button
              type="button"
              data-tv-focusable="true"
              disabled={items.length < 10}
              onClick={() => setPage((p) => p + 1)}
              className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#121218] border border-white/10 px-4 py-2 text-xs font-bold text-zinc-200 hover:border-[#E50914]/60 disabled:opacity-40 tv-focus-target"
            >
              <span>التالي</span>
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
