import fs from 'node:fs';
import path from 'node:path';
import { dramaLiveService, DEFAULT_FG } from './dramaliveService.ts';
import { vodService } from './vodService.ts';
import { controlPanelStore } from './controlPanelStore.ts';
import { posterService } from './posterService.ts';
import { contentOverridesStore } from './contentOverridesStore.ts';
import { vodRegistryService } from './vodRegistryService.ts';
import type {
  BroadcastChannel,
  CatalogSyncSnapshot,
  HeroSlide,
  HomeFeedPayload,
  SportMatch,
  UnifiedSearchPayload,
  VodItem,
  VodTopic,
} from '../src/types/broadcast.ts';

const SNAPSHOT_DIR = path.resolve(process.cwd(), 'data');
const SNAPSHOT_PATH = path.join(SNAPSHOT_DIR, 'catalog-snapshot.json');
const HOME_TTL_MS = 90 * 1000;

interface StoredCatalog {
  fgCode: string;
  updatedAt: string;
  home: HomeFeedPayload;
  channelsCount: number;
  vodTopicsCount: number;
}

function dedupeChannels(list: BroadcastChannel[]): BroadcastChannel[] {
  const seen = new Set<string>();
  const out: BroadcastChannel[] = [];
  for (const ch of list) {
    if (!ch.id || seen.has(ch.id)) continue;
    seen.add(ch.id);
    out.push(ch);
  }
  return out;
}

function dedupeVod(list: VodItem[]): VodItem[] {
  const seen = new Set<string>();
  const out: VodItem[] = [];
  for (const item of list) {
    if (!item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

function pickPreferredChannels(channels: BroadcastChannel[]): BroadcastChannel[] {
  const priorityPatterns = [
    /bein\s*s\.?\s*1\b/i,
    /bein\s*s\.?\s*news/i,
    /bein\s*s\.?\s*2\b/i,
    /mbc\s*1\b/i,
    /mbc\s*action/i,
    /mbc\s*masr/i,
    /shahid|رياض|ssc|alkass|كاس|اد|أبو ظبي/i,
    /الجزيرة|jazeera/i,
    /العربية|alarabiya/i,
    /sky\s*news|سكاي/i,
    /trt|الشرقية|bbc|\bon\b|dmc|cbc/i,
  ];

  const unique = dedupeChannels(channels);
  const scored = unique.map((ch) => {
    const label = ch.name.trim();
    let score = 0;
    if (ch.logoUrl) score += 10;
    for (let i = 0; i < priorityPatterns.length; i++) {
      if (priorityPatterns[i].test(label)) {
        score += 100 - i * 6;
        break;
      }
    }
    return { ch, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 24).map((x) => x.ch);
}

function buildHeroSlides(
  series: VodItem[],
  movies: VodItem[],
  channels: BroadcastChannel[],
  matches: SportMatch[]
): HeroSlide[] {
  const slides: HeroSlide[] = [];

  const withPosterSeries = series.filter((s) => s.imageUrl).slice(0, 3);
  for (const s of withPosterSeries) {
    slides.push({
      id: `hero_series_${s.id}`,
      title: s.name,
      subtitle: 'مسلسل مميز متوفر بجودات متعددة وسيرفرات سريعة',
      imageUrl: s.imageUrl,
      targetType: 'series',
      topicId: s.topicId,
      vodItem: s,
    });
  }

  const withPosterMovies = movies.filter((m) => m.imageUrl).slice(0, 2);
  for (const m of withPosterMovies) {
    slides.push({
      id: `hero_movie_${m.id}`,
      title: m.name,
      subtitle: 'أحدث الأفلام المختارة للمشاهدة المباشرة بدون تقطيع',
      imageUrl: m.imageUrl,
      targetType: 'movie',
      topicId: m.topicId,
      vodItem: m,
    });
  }

  if (slides.length < 5) {
    const liveMatch = matches.find((m) => m.channelId);
    const sportCh =
      (liveMatch?.channelId && channels.find((c) => c.id === liveMatch.channelId)) ||
      channels.find((c) => /bein|رياض|ssc|shahid/i.test(c.name));
    if (sportCh) {
      slides.push({
        id: `hero_live_${sportCh.id}`,
        title: liveMatch?.title || sportCh.name,
        subtitle: liveMatch?.league || 'بث مباشر رياضي بكل السيرفرات والجودات حتى 4K',
        imageUrl: '/assets/meme-intro-poster.jpg',
        targetType: 'channel',
        topicId: sportCh.topicId,
        channel: sportCh,
      });
    }
  }

  if (slides.length === 0) {
    slides.push({
      id: 'hero_brand_default',
      title: 'منصة ميمي MEME للبث المباشر',
      subtitle: 'القنوات الرياضية والتلفزيونية والمسلسلات والأفلام في مكان واحد',
      imageUrl: '/assets/meme-intro-poster.jpg',
      targetType: 'channel',
    });
  }

  return slides.slice(0, 6);
}

class CatalogSyncService {
  private memoryHome: HomeFeedPayload | null = null;
  private memoryFgCode = DEFAULT_FG;
  private memoryFetchedAt = 0;
  private channelsCount = 0;
  private vodTopicsCount = 0;
  private syncingPromise: Promise<HomeFeedPayload> | null = null;
  private lastError: string | undefined;

  constructor() {
    this.loadSnapshotFromDisk();
  }

  private loadSnapshotFromDisk(): void {
    try {
      if (!fs.existsSync(SNAPSHOT_PATH)) return;
      const raw = fs.readFileSync(SNAPSHOT_PATH, 'utf8');
      const parsed = JSON.parse(raw) as StoredCatalog;
      if (parsed && parsed.home && Array.isArray(parsed.home.featuredChannels)) {
        this.memoryHome = parsed.home;
        this.memoryFgCode = parsed.fgCode || DEFAULT_FG;
        this.channelsCount = parsed.channelsCount || parsed.home.featuredChannels.length;
        this.vodTopicsCount =
          parsed.vodTopicsCount ||
          parsed.home.seriesTopics.length + parsed.home.movieTopics.length;
        // Keep fetchedAt slightly stale so first boot refreshes live in background
        this.memoryFetchedAt = 0;
      }
    } catch {
      // Ignore corrupt snapshot and rebuild from upstream
    }
  }

  private saveSnapshotToDisk(payload: StoredCatalog): void {
    try {
      if (!fs.existsSync(SNAPSHOT_DIR)) {
        fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
      }
      const tmpPath = `${SNAPSHOT_PATH}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmpPath, SNAPSHOT_PATH);
    } catch {
      // Non-fatal if filesystem is read-only
    }
  }

  reloadSnapshotFromDisk(): CatalogSyncSnapshot {
    this.loadSnapshotFromDisk();
    if (this.memoryHome) {
      // Keep the freshly embedded external snapshot warm for 5 minutes
      this.memoryFetchedAt = Date.now() + 3 * 60 * 1000;
    }
    return this.getSnapshot();
  }

  private beinWarming = false;
  private lastBeinWarmAt = 0;

  async warmBeinSportsHidden(
    fgCode?: string,
    force = false
  ): Promise<{ total: number; warmed: number; withServers: number }> {
    const cfg = controlPanelStore.getConfig();
    const targetFg = (fgCode || cfg.fgCode || DEFAULT_FG).trim() || DEFAULT_FG;
    if (this.beinWarming) {
      return { total: 0, warmed: 0, withServers: 0 };
    }
    if (!force && Date.now() - this.lastBeinWarmAt < 20 * 1000) {
      return { total: 0, warmed: 0, withServers: 0 };
    }

    this.beinWarming = true;
    try {
      const channels = await dramaLiveService
        .getChannelsByTopic('bein_sport', 'tv', targetFg, 'ar', force)
        .catch(() => []);
      if (channels.length === 0) {
        return { total: 0, warmed: 0, withServers: 0 };
      }

      let cursor = 0;
      let warmed = 0;
      let withServers = 0;
      const concurrency = 4;

      const workers = Array.from({ length: Math.min(concurrency, channels.length) }, async () => {
        while (cursor < channels.length) {
          const ch = channels[cursor++];
          try {
            const payload = await dramaLiveService.getChannelStreams(
              ch.id,
              'tv',
              targetFg,
              'ar',
              force
            );
            warmed += 1;
            if ((payload.sources || []).length > 0) {
              withServers += 1;
            }
          } catch {
            // Silent retry on next cycle
          }
        }
      });

      await Promise.all(workers);
      this.lastBeinWarmAt = Date.now();
      return { total: channels.length, warmed, withServers };
    } finally {
      this.beinWarming = false;
    }
  }

  private vodWarming = false;
  private lastVodWarmAt = 0;

  async warmVodFeaturedHidden(
    fgCode?: string,
    force = false
  ): Promise<{ seriesChecked: number; moviesChecked: number; workingServersTotal: number }> {
    const cfg = controlPanelStore.getConfig();
    if (!cfg.vodEnabled) {
      return { seriesChecked: 0, moviesChecked: 0, workingServersTotal: 0 };
    }
    const targetFg = (fgCode || cfg.fgCode || DEFAULT_FG).trim() || DEFAULT_FG;
    if (this.vodWarming) {
      return { seriesChecked: 0, moviesChecked: 0, workingServersTotal: 0 };
    }
    if (!force && Date.now() - this.lastVodWarmAt < 85 * 1000) {
      return { seriesChecked: 0, moviesChecked: 0, workingServersTotal: 0 };
    }

    const home = this.memoryHome;
    if (!home) {
      return { seriesChecked: 0, moviesChecked: 0, workingServersTotal: 0 };
    }

    this.vodWarming = true;
    let seriesChecked = 0;
    let moviesChecked = 0;
    let workingServersTotal = 0;

    try {
      const seriesTargets = (home.latestSeries || [])
        .filter((s) => !contentOverridesStore.isVodExcluded(s.id))
        .slice(0, 6);
      const movieTargets = (home.latestMovies || [])
        .filter((m) => !contentOverridesStore.isVodExcluded(m.id))
        .slice(0, 6);

      for (const s of seriesTargets) {
        try {
          const episodes = await vodService.getEpisodes(s.id, targetFg, 'ar', force);
          vodRegistryService.upsertShow({
            id: s.id,
            name: contentOverridesStore.getVodTitle(s.id, s.name),
            isSeries: true,
            topicId: s.topicId || 'series',
            episodes,
          });
          seriesChecked += 1;
          if (episodes.length > 0) {
            const firstEp = episodes[episodes.length - 1] || episodes[0];
            const res = await vodService.getVodStreams(firstEp.id, targetFg, 'ar', force);
            workingServersTotal += res.sources.filter(
              (src) => src.status === 'verified' || src.status === 'embed'
            ).length;
          }
        } catch {
          // Silent retry next cycle
        }
      }

      for (const m of movieTargets) {
        try {
          const res = await vodService.getVodStreams(m.id, targetFg, 'ar', force);
          moviesChecked += 1;
          workingServersTotal += res.sources.filter(
            (src) => src.status === 'verified' || src.status === 'embed'
          ).length;
        } catch {
          // Silent retry next cycle
        }
      }

      this.lastVodWarmAt = Date.now();
      return { seriesChecked, moviesChecked, workingServersTotal };
    } finally {
      this.vodWarming = false;
    }
  }

  private applyOverridesToHome(home: HomeFeedPayload): HomeFeedPayload {
    const featuredChannels = home.featuredChannels
      .filter((ch) => !contentOverridesStore.isChannelExcluded(ch.id))
      .map((ch) => ({
        ...ch,
        name: contentOverridesStore.getChannelName(ch.id, ch.name),
      }));

    const latestSeries = home.latestSeries
      .filter((s) => !contentOverridesStore.isVodExcluded(s.id))
      .map((s) => ({
        ...s,
        name: contentOverridesStore.getVodTitle(s.id, s.name),
      }));

    const latestMovies = home.latestMovies
      .filter((m) => !contentOverridesStore.isVodExcluded(m.id))
      .map((m) => ({
        ...m,
        name: contentOverridesStore.getVodTitle(m.id, m.name),
      }));

    const heroSlides = home.heroSlides
      .filter((slide) => {
        if (slide.channel && contentOverridesStore.isChannelExcluded(slide.channel.id)) return false;
        if (slide.vodItem && contentOverridesStore.isVodExcluded(slide.vodItem.id)) return false;
        return true;
      })
      .map((slide) => {
        if (slide.channel) {
          return {
            ...slide,
            title: contentOverridesStore.getChannelName(slide.channel.id, slide.title),
          };
        }
        if (slide.vodItem) {
          return {
            ...slide,
            title: contentOverridesStore.getVodTitle(slide.vodItem.id, slide.title),
          };
        }
        return slide;
      });

    return {
      ...home,
      featuredChannels,
      latestSeries,
      latestMovies,
      heroSlides: heroSlides.length > 0 ? heroSlides : home.heroSlides.slice(0, 1),
    };
  }

  getCachedHomeFeed(): HomeFeedPayload | null {
    return this.memoryHome ? this.applyOverridesToHome(this.memoryHome) : null;
  }

  async getHomeFeed(
    fgCode?: string,
    lang: 'ar' | 'en' = 'ar',
    force = false
  ): Promise<HomeFeedPayload> {
    const cfg = controlPanelStore.getConfig();
    const targetFg = (fgCode || cfg.fgCode || DEFAULT_FG).trim() || DEFAULT_FG;
    const isFresh =
      this.memoryHome &&
      this.memoryFgCode === targetFg &&
      Date.now() - this.memoryFetchedAt < HOME_TTL_MS;

    if (!force && isFresh && this.memoryHome) {
      return this.applyOverridesToHome(this.memoryHome);
    }

    if (this.syncingPromise && !force) {
      return this.syncingPromise.then((res) => this.applyOverridesToHome(res));
    }

    const runner = this.syncCatalog(targetFg, lang, force);
    this.syncingPromise = runner;
    try {
      const res = await runner;
      return this.applyOverridesToHome(res);
    } finally {
      if (this.syncingPromise === runner) {
        this.syncingPromise = null;
      }
    }
  }

  async syncCatalog(
    fgCode?: string,
    lang: 'ar' | 'en' = 'ar',
    force = false
  ): Promise<HomeFeedPayload> {
    const cfg = controlPanelStore.getConfig();
    const targetFg = (fgCode || cfg.fgCode || DEFAULT_FG).trim() || DEFAULT_FG;

    try {
      await dramaLiveService.ensureSettings(force);
      await dramaLiveService.ensureActivated(targetFg);

      const [tvTopics, vodTopics, matches] = await Promise.all([
        dramaLiveService.getTopics('tv', targetFg, lang, force).catch(() => []),
        cfg.vodEnabled
          ? vodService.getTopics(targetFg, lang, force).catch(() => [])
          : Promise.resolve([] as VodTopic[]),
        vodService.getSportMatches(targetFg, lang, force).catch(() => [] as SportMatch[]),
      ]);

      const channelTopicIds = ['hot_now', 'bein_sport', 'arabic_sport'].filter((id) =>
        tvTopics.some((t) => t.id === id)
      );
      if (channelTopicIds.length === 0 && tvTopics.length > 0) {
        channelTopicIds.push(tvTopics[0].id);
      }

      const channelLists = await Promise.all(
        channelTopicIds.map((topicId) =>
          dramaLiveService.getChannelsByTopic(topicId, 'tv', targetFg, lang, force).catch(() => [])
        )
      );
      const allChannels = dedupeChannels(channelLists.flat());
      const featuredChannels = pickPreferredChannels(allChannels);

      const seriesTopics = vodTopics.filter((t) => t.categoryKind === 'series');
      const movieTopics = vodTopics.filter((t) => t.categoryKind === 'movies');

      const preferredSeriesTopics = [
        seriesTopics.find((t) => t.id.toLowerCase().includes('ramadan2026')),
        seriesTopics.find((t) => t.id.toLowerCase().includes('turkish')),
        seriesTopics.find((t) => t.id.toLowerCase().includes('arabic')),
        seriesTopics[0],
      ]
        .filter((t): t is VodTopic => Boolean(t))
        .filter((t, i, arr) => arr.findIndex((x) => x.id === t.id) === i)
        .slice(0, 2);

      const preferredMovieTopics = [
        movieTopics.find((t) => t.id.toLowerCase().includes('arabic')),
        movieTopics.find(
          (t) =>
            t.id.toLowerCase().includes('english') ||
            t.id.toLowerCase().includes('foreign') ||
            t.id.toLowerCase().includes('international')
        ),
        movieTopics[0],
      ]
        .filter((t): t is VodTopic => Boolean(t))
        .filter((t, i, arr) => arr.findIndex((x) => x.id === t.id) === i)
        .slice(0, 2);

      const [seriesLists, movieLists] = await Promise.all([
        Promise.all(
          preferredSeriesTopics.map((t) =>
            vodService.getItemsByTopic(t.id, 1, targetFg, lang, force).catch(() => [])
          )
        ),
        Promise.all(
          preferredMovieTopics.map((t) =>
            vodService.getItemsByTopic(t.id, 1, targetFg, lang, force).catch(() => [])
          )
        ),
      ]);

      const [latestSeries, latestMovies] = await Promise.all([
        posterService.enrichVodItems(dedupeVod(seriesLists.flat()).slice(0, 20), 18, 6),
        posterService.enrichVodItems(dedupeVod(movieLists.flat()).slice(0, 20), 18, 6),
      ]);

      const nowIso = new Date().toISOString();
      const home: HomeFeedPayload = {
        heroSlides: buildHeroSlides(latestSeries, latestMovies, featuredChannels, matches),
        featuredChannels,
        latestSeries,
        latestMovies,
        seriesTopics,
        movieTopics,
        sportMatches: matches.slice(0, 20),
        tvTopicsCount: tvTopics.length,
        updatedAt: nowIso,
      };

      this.memoryHome = home;
      this.memoryFgCode = targetFg;
      this.memoryFetchedAt = Date.now();
      this.channelsCount = allChannels.length;
      this.vodTopicsCount = vodTopics.length;
      this.lastError = undefined;

      this.saveSnapshotToDisk({
        fgCode: targetFg,
        updatedAt: nowIso,
        home,
        channelsCount: this.channelsCount,
        vodTopicsCount: this.vodTopicsCount,
      });

      // Silently pre-warm all beIN Sports channels & hidden multi-server lists in background
      void this.warmBeinSportsHidden(targetFg, false);

      return home;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'تعذر مزامنة الكتالوج';
      if (this.memoryHome) {
        return this.memoryHome;
      }
      throw err;
    }
  }

  async searchAll(
    query: string,
    fgCode?: string,
    lang: 'ar' | 'en' = 'ar'
  ): Promise<UnifiedSearchPayload> {
    const cleanQ = query.trim();
    const cfg = controlPanelStore.getConfig();
    const targetFg = (fgCode || cfg.fgCode || DEFAULT_FG).trim() || DEFAULT_FG;
    const nowIso = new Date().toISOString();

    if (!cleanQ) {
      return { query: '', channels: [], series: [], movies: [], updatedAt: nowIso };
    }

    const [channels, vodItems] = await Promise.all([
      dramaLiveService.searchChannels(cleanQ, targetFg, lang).catch(() => []),
      cfg.vodEnabled
        ? vodService.searchShows(cleanQ, targetFg, lang).catch(() => [])
        : Promise.resolve([]),
    ]);

    const series = vodItems.filter((item) => item.isSeries);
    const movies = vodItems.filter((item) => !item.isSeries);

    return {
      query: cleanQ,
      channels,
      series,
      movies,
      updatedAt: nowIso,
    };
  }

  getSnapshot(): CatalogSyncSnapshot {
    return {
      updatedAt: this.memoryHome?.updatedAt || '',
      fgCode: this.memoryFgCode,
      channelsCount: this.channelsCount,
      featuredChannelsCount: this.memoryHome?.featuredChannels.length || 0,
      seriesCount: this.memoryHome?.latestSeries.length || 0,
      moviesCount: this.memoryHome?.latestMovies.length || 0,
      tvTopicsCount: this.memoryHome?.tvTopicsCount || 0,
      vodTopicsCount: this.vodTopicsCount,
      isSyncing: Boolean(this.syncingPromise),
      lastError: this.lastError,
    };
  }

  clearCaches(): void {
    this.memoryFetchedAt = 0;
  }
}

export const catalogSyncService = new CatalogSyncService();
