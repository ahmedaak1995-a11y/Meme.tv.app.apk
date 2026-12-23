import crypto from 'node:crypto';
import { dramaLiveService, DEFAULT_FG, REAL_CHROME_UA, postEncryptedPayload } from './dramaliveService.ts';
import { safeFetchStreamSnippet } from './proxy.ts';
import { streamVault } from './streamVault.ts';
import { controlPanelStore } from './controlPanelStore.ts';
import { cleanVodTitle, posterService } from './posterService.ts';
import { streamRegistryService } from './streamRegistryService.ts';
import { vodRegistryService } from './vodRegistryService.ts';
import { contentOverridesStore } from './contentOverridesStore.ts';
import type {
  SportMatch,
  StreamSource,
  VodEpisode,
  VodItem,
  VodTopic,
} from '../src/types/broadcast.ts';

const VOD_TOPICS_TTL_MS = 2 * 60 * 1000;
const VOD_PAGE_TTL_MS = 90 * 1000;
const VOD_EPISODES_TTL_MS = 90 * 1000;
const VOD_STREAMS_TTL_MS = 25 * 1000;
const SPORT_MATCHES_TTL_MS = 45 * 1000;

interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
}

function normalizeImageUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('data:')) return '';
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return `/api/logo?url=${encodeURIComponent(trimmed)}`;
  }
  return '';
}

function classifyVodTopic(id: string, name: string): VodTopic['categoryKind'] {
  const lower = `${id} ${name}`.toLowerCase();
  if (
    lower.includes('series') ||
    lower.includes('مسلسل') ||
    lower.includes('برامج') ||
    lower.includes('انيمي') && lower.includes('كرتون') && !lower.includes('أفلام')
  ) {
    return 'series';
  }
  if (
    lower.includes('movie') ||
    lower.includes('أفلام') ||
    lower.includes('آفلام') ||
    lower.includes('افلام') ||
    lower.includes('مسرح')
  ) {
    return 'movies';
  }
  return 'special';
}

function parseEpisodeOrder(rawName: string): {
  displayTitle: string;
  seasonNumber?: number;
  episodeNumber?: number;
} {
  const trimmed = rawName.trim();
  const sMatch = trimmed.match(/S(\d+)_E(\d+)/i);
  if (sMatch) {
    const s = Number.parseInt(sMatch[1], 10);
    const e = Number.parseInt(sMatch[2], 10);
    return {
      displayTitle: `الموسم ${s} · الحلقة ${e}`,
      seasonNumber: s,
      episodeNumber: e,
    };
  }
  const numMatch = trimmed.match(/^\d+$/);
  if (numMatch) {
    const e = Number.parseInt(trimmed, 10);
    return {
      displayTitle: `الحلقة ${e}`,
      episodeNumber: e,
    };
  }
  return { displayTitle: trimmed || 'الحلقة' };
}

function unpackDeanEdwards(html: string): string {
  const match = html.match(
    /eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\('([\s\S]*?)',\s*(\d+),\s*(\d+),\s*'([^']*)'\.split\('\|'\)/
  );
  if (!match) return '';
  try {
    let p = match[1];
    const a = Number.parseInt(match[2], 10);
    let c = Number.parseInt(match[3], 10);
    const k = match[4].split('|');
    const encodeBase = (n: number): string => {
      const prefix = n < a ? '' : encodeBase(Math.floor(n / a));
      const rem = n % a;
      return prefix + (rem > 35 ? String.fromCharCode(rem + 29) : rem.toString(36));
    };
    while (c--) {
      if (k[c]) {
        const token = encodeBase(c);
        p = p.replace(new RegExp(`\\b${token}\\b`, 'g'), k[c]);
      }
    }
    return p;
  } catch {
    return '';
  }
}

function extractDirectVideoMedia(html: string): Array<{ url: string; format: 'hls' | 'direct' }> {
  const found: Array<{ url: string; format: 'hls' | 'direct' }> = [];
  const seen = new Set<string>();
  const corpus = `${html}\n${unpackDeanEdwards(html)}`;

  const pushUrl = (raw: string, format: 'hls' | 'direct') => {
    const clean = raw.replace(/\\/g, '').trim();
    if (!clean.startsWith('http') || seen.has(clean)) return;
    if (clean.includes('.jpg') || clean.includes('.png') || clean.includes('.webp')) return;
    seen.add(clean);
    found.push({ url: clean, format });
  };

  const m3u8Matches = corpus.match(/https?:\/\/[^\s"'<>\\]+?\.m3u8(?:\?[^\s"'<>\\]*)?/gi) || [];
  for (const u of m3u8Matches) pushUrl(u, 'hls');

  const mp4Matches = corpus.match(/https?:\/\/[^\s"'<>\\]+?\.(?:mp4|mp5)(?:\?[^\s"'<>\\]*)?/gi) || [];
  for (const u of mp4Matches) pushUrl(u, 'direct');

  // Common player JS object patterns (file: "...", src: "...")
  const fileKeyMatches =
    corpus.matchAll(/(?:file|source|src|hls)\s*[:=]\s*["'](https?:\/\/[^"']+\.(?:m3u8|mp4|mp5)(?:\?[^"']*)?)["']/gi) ||
    [];
  for (const match of fileKeyMatches) {
    const candidate = match[1];
    if (candidate) {
      pushUrl(candidate, candidate.toLowerCase().includes('.m3u8') ? 'hls' : 'direct');
    }
  }

  return found;
}

function deriveHostTag(targetUrl: string): string {
  try {
    const parsed = new URL(targetUrl);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    const full = `${host}${parsed.pathname}`.toLowerCase();
    if (host.includes('vidmoly') || /\bvm\b/.test(host)) return 'VM';
    if (host.includes('vidspeed') || host.includes('vidfast') || /\bvs\b/.test(host)) return 'VS';
    if (host.includes('voe.sx') || host.includes('voe.') || /\bvoe\b/.test(host)) return 'VOE';
    if (host.includes('mixdrop') || host.includes('mixdr') || host.includes('mdy48tn')) return 'MIXDR';
    if (host.includes('uqload') || /\buq\b/.test(host)) return 'UQ';
    if (host.includes('mp5plus') || full.includes('.mp5')) return 'MP5';
    if (host.includes('mp4plus') || host.includes('mp4upload') || full.includes('.mp4')) return 'MP4';
    if (host.includes('rty') || host.includes('renty')) return 'RTY';
    if (host.includes('vidoba') || /\bvo\b/.test(host)) return 'VO';
    if (host.includes('vidaraa') || host.includes('vidara')) return 'VR';
    if (host.includes('anafast') || /\baf\b/.test(host)) return 'AF';
    if (host.includes('ok.ru')) return 'OK';
    if (host.includes('dood') || host.includes('d000')) return 'DD';
    if (host.includes('streamtape')) return 'ST';
    if (host.includes('streamsb') || host.includes('sbembed')) return 'SB';
    return host.split('.')[0].slice(0, 6).toUpperCase() || 'VOD';
  } catch {
    return 'VOD';
  }
}

export class VodService {
  private topicsCache = new Map<string, CacheEntry<VodTopic[]>>();
  private pagesCache = new Map<string, CacheEntry<VodItem[]>>();
  private episodesCache = new Map<string, CacheEntry<VodEpisode[]>>();
  private streamsCache = new Map<string, CacheEntry<StreamSource[]>>();
  private matchesCache = new Map<string, CacheEntry<SportMatch[]>>();

  private async getSearchBaseUrl(forceRefresh = false): Promise<string> {
    const endpoints = await dramaLiveService.ensureSettings(forceRefresh);
    return endpoints.smartSearchUrl.replace(/\/+$/, '');
  }

  private async getSportBaseUrl(forceRefresh = false): Promise<string> {
    const endpoints = await dramaLiveService.ensureSettings(forceRefresh);
    return endpoints.sportServerUrl.replace(/\/+$/, '');
  }

  async getTopics(
    fgCode = DEFAULT_FG,
    language: 'ar' | 'en' = 'ar',
    forceRefresh = false
  ): Promise<VodTopic[]> {
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG;
    const key = `${cleanCode}:${language}`;
    const cached = this.topicsCache.get(key);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < VOD_TOPICS_TTL_MS) {
      return cached.value;
    }

    const base = await this.getSearchBaseUrl(forceRefresh);
    const res = await postEncryptedPayload<{
      result?: number;
      data?: Array<{ id?: string; name?: string; image?: string | null }>;
    }>(`${base}/getShowsTopics`, {
      ...dramaLiveService.createPayload(cleanCode, language),
    });

    const topics: VodTopic[] = (res.data || [])
      .filter((t) => Boolean(t.id && t.name))
      .map((t) => ({
        id: String(t.id),
        name: String(t.name),
        iconUrl: normalizeImageUrl(t.image),
        categoryKind: classifyVodTopic(String(t.id), String(t.name)),
      }));

    this.topicsCache.set(key, { value: topics, fetchedAt: Date.now() });
    return topics;
  }

  async getItemsByTopic(
    topicId: string,
    page = 1,
    fgCode = DEFAULT_FG,
    language: 'ar' | 'en' = 'ar',
    forceRefresh = false
  ): Promise<VodItem[]> {
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG;
    const key = `${cleanCode}:${topicId}:${page}:${language}`;
    const cached = this.pagesCache.get(key);
    const applyItemOverrides = (list: VodItem[]): VodItem[] =>
      list
        .filter((item) => !contentOverridesStore.isVodExcluded(item.id))
        .map((item) => ({
          ...item,
          name: contentOverridesStore.getVodTitle(item.id, item.name),
        }));

    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < VOD_PAGE_TTL_MS) {
      return applyItemOverrides(cached.value);
    }

    const base = await this.getSearchBaseUrl(forceRefresh);
    const res = await postEncryptedPayload<{
      result?: number;
      data?: Array<{ id?: string; name?: string; image?: string | null }>;
    }>(`${base}/getShowsPage`, {
      ...dramaLiveService.createPayload(cleanCode, language),
      id: topicId,
      page,
    });

    const topicLower = topicId.toLowerCase();
    const isSeriesTopic =
      topicLower.includes('series') ||
      topicLower.includes('selary') ||
      topicLower.includes('wwe');

    const seen = new Set<string>();
    const items: VodItem[] = [];
    for (const raw of res.data || []) {
      const id = String(raw.id || '').trim();
      const name = String(raw.name || '').trim();
      if (!id || !name || seen.has(id)) continue;
      seen.add(id);
      const isSeries =
        isSeriesTopic ||
        id.toLowerCase().includes('/selary/') ||
        id.toLowerCase().includes('/series/') ||
        name.includes('مسلسل');
      items.push({
        id,
        name: cleanVodTitle(name),
        imageUrl: normalizeImageUrl(raw.image),
        isSeries,
        topicId,
      });
    }

    const enriched = await posterService.enrichVodItems(items, 14, 5);
    this.pagesCache.set(key, { value: enriched, fetchedAt: Date.now() });
    return applyItemOverrides(enriched);
  }

  async searchShows(
    query: string,
    fgCode = DEFAULT_FG,
    language: 'ar' | 'en' = 'ar'
  ): Promise<VodItem[]> {
    const q = query.trim();
    if (!q) return [];
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG;
    const base = await this.getSearchBaseUrl(false);

    const res = await postEncryptedPayload<{
      result?: number;
      data?: Array<{ id?: string; name?: string; image?: string | null }>;
    }>(`${base}/searchShows`, {
      ...dramaLiveService.createPayload(cleanCode, language),
      word: q,
      smart_search: 'true',
    });

    const seen = new Set<string>();
    const items: VodItem[] = [];
    for (const raw of res.data || []) {
      const id = String(raw.id || '').trim();
      const name = String(raw.name || '').trim();
      if (!id || !name || seen.has(id)) continue;
      seen.add(id);
      const isSeries =
        id.toLowerCase().includes('/selary/') ||
        id.toLowerCase().includes('/series/') ||
        (!id.toLowerCase().includes('/movie/') && name.includes('مسلسل'));
      items.push({
        id,
        name: cleanVodTitle(name),
        imageUrl: normalizeImageUrl(raw.image),
        isSeries,
        topicId: 'search',
      });
    }
    const enriched = await posterService.enrichVodItems(items, 10, 5);
    return enriched
      .filter((item) => !contentOverridesStore.isVodExcluded(item.id))
      .map((item) => ({
        ...item,
        name: contentOverridesStore.getVodTitle(item.id, item.name),
      }));
  }

  async getEpisodes(
    showId: string,
    fgCode = DEFAULT_FG,
    language: 'ar' | 'en' = 'ar',
    forceRefresh = false
  ): Promise<VodEpisode[]> {
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG;
    const key = `${cleanCode}:${showId}`;
    const cached = this.episodesCache.get(key);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < VOD_EPISODES_TTL_MS) {
      return cached.value;
    }

    const base = await this.getSearchBaseUrl(forceRefresh);
    let res: { result?: number; data?: Array<{ id?: string; name?: string; parent_id?: string }> };
    try {
      res = await postEncryptedPayload(`${base}/getShowEpisodes`, {
        ...dramaLiveService.createPayload(cleanCode, language),
        id: showId,
      });
    } catch {
      const stored = vodRegistryService.getShow(showId);
      if (stored) return stored.episodes;
      return cached?.value || [];
    }

    const episodes: VodEpisode[] = (res.data || [])
      .filter((e) => Boolean(e.id && e.name))
      .map((e) => {
        const parsed = parseEpisodeOrder(String(e.name));
        return {
          id: String(e.id),
          name: String(e.name),
          parentId: String(e.parent_id || showId),
          displayTitle: parsed.displayTitle,
          seasonNumber: parsed.seasonNumber,
          episodeNumber: parsed.episodeNumber,
        };
      })
      .sort((a, b) => {
        if ((a.seasonNumber ?? 0) !== (b.seasonNumber ?? 0)) {
          return (a.seasonNumber ?? 0) - (b.seasonNumber ?? 0);
        }
        return (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0);
      });

    this.episodesCache.set(key, { value: episodes, fetchedAt: Date.now() });
    vodRegistryService.upsertShow({
      id: showId,
      name: showId,
      isSeries: true,
      topicId: 'vod',
      episodes,
    });
    return episodes;
  }

  private async resolveVodCandidate(rawJson: string, index: number): Promise<StreamSource | null> {
    try {
      const parsed = JSON.parse(rawJson.trim()) as {
        iframe?: string;
        url?: string;
        agent?: string;
        headers?: Record<string, string>;
        acceptSSL?: string | boolean;
      };

      const targetUrl = String(parsed.url || parsed.iframe || '').trim();
      const iframeUrl = String(parsed.iframe || parsed.url || '').trim();
      if (!targetUrl.startsWith('http') && !iframeUrl.startsWith('http')) {
        return null;
      }

      const headers: Record<string, string> = {
        'User-Agent': REAL_CHROME_UA,
      };
      if (parsed.headers && typeof parsed.headers === 'object') {
        for (const [k, v] of Object.entries(parsed.headers)) {
          if (typeof v === 'string' && v.trim() && k.toLowerCase() !== 'user-agent') {
            headers[k] = v.trim();
          }
        }
      }
      const acceptSSL = parsed.acceptSSL === '1' || parsed.acceptSSL === true;
      const hostTag = deriveHostTag(targetUrl || iframeUrl);
      const hideUrls = controlPanelStore.getConfig().hideStreamUrls;

      // Attempt fast direct media extraction (HLS/MP4) when embed page exposes direct streams
      if (
        targetUrl.startsWith('http') &&
        !targetUrl.includes('/api/stream') &&
        !targetUrl.includes('ok.ru')
      ) {
        try {
          const t0 = Date.now();
          const res = await safeFetchStreamSnippet(targetUrl, headers, true, 3200, 320 * 1024);
          const latencyMs = Date.now() - t0;
          if (res.statusCode >= 200 && res.statusCode < 300) {
            const mediaList = extractDirectVideoMedia(res.text);
            if (mediaList.length > 0) {
              const best = mediaList[0];
              const mediaHeaders = {
                'User-Agent': REAL_CHROME_UA,
                Referer: `${new URL(targetUrl).origin}/`,
                Origin: new URL(targetUrl).origin,
              };
              const opaqueHref = streamVault.buildOpaquePath({
                url: best.url,
                headers: mediaHeaders,
                acceptSSL: true,
                format: best.format,
                extHint: best.format === 'hls' ? 'playlist.m3u8' : 'video.mp4',
              });
              return {
                id: `vod_${index}_${crypto.createHash('md5').update(best.url).digest('hex').slice(0, 8)}`,
                label: `سيرفر ${index + 1} · ${hostTag}`,
                tag: hostTag,
                format: best.format,
                url: hideUrls ? `stream://${hostTag.toLowerCase()}_${index + 1}` : best.url,
                proxiedUrl: opaqueHref,
                headers: hideUrls ? {} : mediaHeaders,
                acceptSSL: true,
                status: 'verified',
                latencyMs,
                streamHidden: hideUrls,
              };
            }
          }
        } catch {
          // Fall back cleanly to iframe embed below
        }
      }

      const embedSrc = iframeUrl.startsWith('http') ? iframeUrl : targetUrl;
      const stableVodId = crypto
        .createHash('sha1')
        .update(`${embedSrc}|iframe`)
        .digest('hex')
        .slice(0, 10);
      return {
        id: `vod_${stableVodId}`,
        label: `سيرفر ${index + 1} · ${hostTag}`,
        tag: hostTag,
        format: 'iframe',
        url: embedSrc,
        proxiedUrl: embedSrc,
        headers: {},
        acceptSSL,
        status: 'embed',
        streamHidden: hideUrls,
      };
    } catch {
      return null;
    }
  }

  async getVodStreams(
    itemId: string,
    fgCode = DEFAULT_FG,
    language: 'ar' | 'en' = 'ar',
    forceRefresh = false
  ): Promise<{ sources: StreamSource[]; updatedAt: string }> {
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG;
    const hideUrls = controlPanelStore.getConfig().hideStreamUrls;
    const key = `${cleanCode}:${itemId}`;
    const cached = this.streamsCache.get(key);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < VOD_STREAMS_TTL_MS) {
      return {
        sources: contentOverridesStore.applyServerOverrides(itemId, cached.value, hideUrls),
        updatedAt: new Date(cached.fetchedAt).toISOString(),
      };
    }

    const base = await this.getSearchBaseUrl(forceRefresh);
    let res: { result?: number; data?: Array<{ id?: string; agent?: string; backup?: string }> };
    try {
      res = await postEncryptedPayload(`${base}/analyzeSearchObject`, {
        ...dramaLiveService.createPayload(cleanCode, language),
        id: itemId,
      });
    } catch {
      const stored = vodRegistryService.getStreams(itemId);
      const fallback = stored?.sources || cached?.value || [];
      return {
        sources: contentOverridesStore.applyServerOverrides(itemId, fallback, hideUrls),
        updatedAt: stored?.updatedAt || new Date().toISOString(),
      };
    }

    const row = res.data?.[0];
    if (!row) {
      return {
        sources: contentOverridesStore.applyServerOverrides(itemId, [], hideUrls),
        updatedAt: new Date().toISOString(),
      };
    }

    const rawCandidates: string[] = [];
    if (row.id) rawCandidates.push(String(row.id));
    if (row.backup) {
      for (const seg of String(row.backup).split(' -;- ')) {
        const sep = seg.lastIndexOf(' -- ');
        const payload = sep !== -1 ? seg.slice(0, sep).trim() : seg.trim();
        if (payload && payload.startsWith('{')) {
          rawCandidates.push(payload);
        }
      }
    }

    const resolvedNested = await Promise.all(
      rawCandidates.slice(0, 20).map((raw, idx) => this.resolveVodCandidate(raw, idx))
    );

    const verifiedFirst = resolvedNested
      .filter((s): s is StreamSource => Boolean(s))
      .filter(
        (s) =>
          !contentOverridesStore.isUrlBlocked(s.url) &&
          !contentOverridesStore.isUrlBlocked(s.proxiedUrl)
      )
      .sort((a, b) => {
        if (a.status === 'verified' && b.status !== 'verified') return -1;
        if (b.status === 'verified' && a.status !== 'verified') return 1;
        return (a.latencyMs ?? 9999) - (b.latencyMs ?? 9999);
      })
      .map((s, idx) => ({
        ...s,
        label: `سيرفر ${idx + 1} · ${s.tag || 'VOD'}`,
      }));

    const { entry: registryEntry } = streamRegistryService.recordSnapshot(
      itemId,
      'vod',
      itemId,
      verifiedFirst
    );
    const rankedSources = registryEntry.sources;

    this.streamsCache.set(key, { value: rankedSources, fetchedAt: Date.now() });
    vodRegistryService.upsertStreams(itemId, rankedSources);
    return {
      sources: contentOverridesStore.applyServerOverrides(itemId, rankedSources, hideUrls),
      updatedAt: new Date().toISOString(),
    };
  }

  async getSportMatches(
    fgCode = DEFAULT_FG,
    language: 'ar' | 'en' = 'ar',
    forceRefresh = false
  ): Promise<SportMatch[]> {
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG;
    const key = `${cleanCode}:${language}`;
    const cached = this.matchesCache.get(key);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < SPORT_MATCHES_TTL_MS) {
      return cached.value;
    }

    try {
      const base = await this.getSportBaseUrl(forceRefresh);
      const res = await postEncryptedPayload<{
        result?: number;
        data?: Array<Record<string, unknown>>;
      }>(`${base}/getMatches`, {
        ...dramaLiveService.createPayload(cleanCode, language),
      });

      const matches: SportMatch[] = (res.data || []).map((m, idx) => ({
        id: String(m.id || idx),
        title: String(m.title || m.league || 'مباراة مباشرة'),
        league: String(m.league || m.champ || ''),
        time: String(m.time || m.match_time || ''),
        status: String(m.status || ''),
        homeTeam: String(m.home_team || m.team1 || ''),
        awayTeam: String(m.away_team || m.team2 || ''),
        homeLogo: normalizeImageUrl(m.home_logo || m.team1_img),
        awayLogo: normalizeImageUrl(m.away_logo || m.team2_img),
        channelId: m.channel_id ? String(m.channel_id) : undefined,
      }));
      this.matchesCache.set(key, { value: matches, fetchedAt: Date.now() });
      return matches;
    } catch {
      return cached?.value || [];
    }
  }

  getCachedTopicsCount(fgCode = DEFAULT_FG): number {
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG;
    return this.topicsCache.get(`${cleanCode}:ar`)?.value.length ?? 0;
  }

  clearCaches(): void {
    this.topicsCache.clear();
    this.pagesCache.clear();
    this.episodesCache.clear();
    this.streamsCache.clear();
    this.matchesCache.clear();
  }
}

export const vodService = new VodService();
