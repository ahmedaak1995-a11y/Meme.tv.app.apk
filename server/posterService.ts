import fs from 'node:fs';
import path from 'node:path';
import type { VodItem } from '../src/types/broadcast.ts';

const POSTER_CACHE_DIR = path.resolve(process.cwd(), 'data');
const POSTER_CACHE_PATH = path.join(POSTER_CACHE_DIR, 'posters-cache.json');

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const TRUSTED_POSTER_HOSTS = [
  'm.media-amazon.com',
  'image.tmdb.org',
  'media.elcinema.com',
  'elcinema.com',
  'static.hiamag.com',
  'etbilarabi.com',
  'images.akhbarelyom.com',
  'arcdn.scoopempire.com',
  'media.gemini.media',
  'upload.wikimedia.org',
  'thumb.wikimedia.org',
];

const BLOCKED_POSTER_SUBSTRINGS = [
  'youtube.com',
  'ytimg.com',
  'facebook.com',
  'fbsbx.com',
  'instagram.com',
  'tiktok.com',
  'shutterstock',
  'istockphoto',
  'gettyimages',
  'alamy.com',
  'pinimg.com',
  'logo',
  'icon',
  'avatar',
  'sprite',
  '.svg',
];

export function cleanVodTitle(rawTitle: string): string {
  let title = rawTitle.trim();
  if (!title) return '';

  // Remove common streaming-site Arabic/English wrapper noise
  title = title
    .replace(/^(?:مشاهدة|تحميل|شاهد|مشاهده)\s+(?:و\s*تحميل\s+)?/i, '')
    .replace(/^(?:فيلم|فلم|مسلسل|انمي|أنمي|كرتون|برنامج|مسرحية|عرض)\s+/i, '')
    .replace(
      /\s*(?:كامل(?:ة)?\s*)?(?:مترجم(?:ة)?|مدبلج(?:ة)?|اون\s*لاين|أون\s*لاين|on\s*line|online|بجودة\s*عالية|عالية\s*الجودة|فائق(?:ة)?\s*الجودة|شاهد\s*فور\s*يو|عرب\s*سيد|لاروزا|ايجي\s*بست|ماي\s*سيما|wecima|egybest|arabseed|laroza|akwam|hd|fhd|4k|uhd|1080p|720p|480p|bluray|web-dl|webrip|dvdrip|cam).*$/i,
      ''
    )
    .replace(/\s*[-–|•]+\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // If stripping wiped everything, fall back to a shortened original
  if (title.length < 2) {
    return rawTitle.trim().replace(/\s{2,}/g, ' ');
  }
  return title;
}

function extractYear(rawTitle: string): string | null {
  const m = rawTitle.match(/\b(19[6-9]\d|20[0-3]\d)\b/);
  return m ? m[1] : null;
}

function toProxiedImage(url: string): string {
  const trimmed = url.trim();
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    return '';
  }
  return `/api/logo?url=${encodeURIComponent(trimmed)}`;
}

function scoreImageCandidate(url: string, width = 0, height = 0): number {
  const lower = url.toLowerCase();
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) return -999;
  if (BLOCKED_POSTER_SUBSTRINGS.some((bad) => lower.includes(bad))) return -500;

  let score = 0;

  // Strongly prefer portrait cinema posters (ratio ~0.55 - 0.85)
  if (width > 0 && height > 0) {
    const ratio = width / height;
    if (height >= width) {
      if (ratio >= 0.56 && ratio <= 0.82) score += 90;
      else if (ratio >= 0.45 && ratio <= 0.95) score += 55;
      else score += 15;
    } else {
      // Landscape images are less ideal for 2:3 poster cards
      score -= 25;
    }
    if (height >= 600) score += 25;
    if (height >= 1000) score += 15;
    if (width < 220 || height < 280) score -= 80;
  }

  // Prefer trusted official cinema & entertainment CDNs
  for (let i = 0; i < TRUSTED_POSTER_HOSTS.length; i++) {
    if (lower.includes(TRUSTED_POSTER_HOSTS[i])) {
      score += 65 - Math.min(35, i * 4);
      break;
    }
  }

  if (/\.(jpg|jpeg|webp)(\?|$)/i.test(lower)) score += 10;
  if (lower.startsWith('https://')) score += 5;

  return score;
}

async function fetchDdgPosterUrl(title: string, isSeries: boolean, year: string | null): Promise<string | null> {
  const kindWord = isSeries ? 'مسلسل' : 'فيلم';
  const query = `بوستر ${kindWord} ${title}${year && !title.includes(year) ? ` ${year}` : ''}`;

  try {
    const r1 = await fetch(`https://duckduckgo.com/?q=${encodeURIComponent(query)}`, {
      headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'ar,en;q=0.9' },
      signal: AbortSignal.timeout(4500),
    });
    if (!r1.ok) return null;
    const html = await r1.text();
    const vqd = html.match(/vqd=(["']?)([^"'&]+)\1/)?.[2];
    if (!vqd) return null;

    const r2 = await fetch(
      `https://duckduckgo.com/i.js?l=wt-wt&o=json&q=${encodeURIComponent(query)}&vqd=${encodeURIComponent(vqd)}&f=,,,&p=1`,
      {
        headers: {
          'User-Agent': BROWSER_UA,
          'Accept-Language': 'ar,en;q=0.9',
          Referer: 'https://duckduckgo.com/',
        },
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!r2.ok) return null;
    const data = (await r2.json()) as {
      results?: Array<{ image?: string; width?: number; height?: number }>;
    };

    let bestUrl: string | null = null;
    let bestScore = -1;
    for (const row of (data.results || []).slice(0, 18)) {
      const candidate = typeof row.image === 'string' ? row.image.trim() : '';
      if (!candidate) continue;
      const sc = scoreImageCandidate(candidate, Number(row.width || 0), Number(row.height || 0));
      if (sc > bestScore) {
        bestScore = sc;
        bestUrl = candidate;
      }
    }
    return bestScore >= 10 ? bestUrl : null;
  } catch {
    return null;
  }
}

async function fetchImdbPosterUrl(title: string): Promise<string | null> {
  const cleaned = title.replace(/\b(19|20)\d{2}\b/g, '').trim();
  if (!cleaned) return null;
  try {
    const res = await fetch(
      `https://v3.sg.media-imdb.com/suggestion/x/${encodeURIComponent(cleaned)}.json`,
      {
        headers: { 'User-Agent': BROWSER_UA },
        signal: AbortSignal.timeout(4000),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      d?: Array<{ i?: { imageUrl?: string; width?: number; height?: number }; q?: string }>;
    };
    const match = (data.d || []).find(
      (entry) =>
        entry.i?.imageUrl &&
        (!entry.q || /feature|tv|series|movie|mini-series|special/i.test(entry.q))
    );
    return match?.i?.imageUrl || null;
  } catch {
    return null;
  }
}

async function fetchArabicWikiPosterUrl(title: string, isSeries: boolean): Promise<string | null> {
  const search = `${title} ${isSeries ? 'مسلسل' : 'فيلم'}`;
  try {
    const res = await fetch(
      `https://ar.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(search)}&gsrlimit=3&prop=pageimages&pithumbsize=600&format=json`,
      {
        headers: { 'User-Agent': 'MemeStreamingPlatform/1.0' },
        signal: AbortSignal.timeout(4000),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      query?: { pages?: Record<string, { thumbnail?: { source?: string } }> };
    };
    const pages = Object.values(data.query?.pages || {});
    for (const p of pages) {
      const src = p.thumbnail?.source;
      if (src && !src.toLowerCase().includes('.svg')) {
        return src;
      }
    }
    return null;
  } catch {
    return null;
  }
}

interface CacheRecord {
  url: string;
  source: string;
  updatedAt: string;
}

class PosterService {
  private cache = new Map<string, CacheRecord>();
  private inFlight = new Map<string, Promise<string>>();
  private dirty = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.loadFromDisk();
  }

  private makeKey(title: string, isSeries: boolean): string {
    return `${isSeries ? 's' : 'm'}:${cleanVodTitle(title).toLowerCase()}`;
  }

  loadFromDisk(): void {
    try {
      if (!fs.existsSync(POSTER_CACHE_PATH)) return;
      const raw = fs.readFileSync(POSTER_CACHE_PATH, 'utf8');
      const obj = JSON.parse(raw) as Record<string, CacheRecord>;
      if (!obj || typeof obj !== 'object') return;
      for (const [k, v] of Object.entries(obj)) {
        if (v && typeof v.url === 'string') {
          this.cache.set(k, v);
        }
      }
    } catch {
      // Ignore corrupt cache file
    }
  }

  private scheduleSave(): void {
    if (!this.dirty || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveToDisk();
    }, 800);
  }

  saveToDisk(): void {
    try {
      if (!fs.existsSync(POSTER_CACHE_DIR)) {
        fs.mkdirSync(POSTER_CACHE_DIR, { recursive: true });
      }
      const out: Record<string, CacheRecord> = {};
      for (const [k, v] of this.cache.entries()) {
        out[k] = v;
      }
      fs.writeFileSync(POSTER_CACHE_PATH, JSON.stringify(out, null, 2), 'utf8');
      this.dirty = false;
    } catch {
      // Non-fatal
    }
  }

  getCachedPoster(title: string, isSeries: boolean): string | null {
    const key = this.makeKey(title, isSeries);
    const entry = this.cache.get(key);
    if (!entry) return null;
    // Retry negative cache after 6 hours
    if (!entry.url) {
      const ageMs = Date.now() - Date.parse(entry.updatedAt || '');
      if (Number.isFinite(ageMs) && ageMs < 6 * 60 * 60 * 1000) {
        return '';
      }
      return null;
    }
    return toProxiedImage(entry.url);
  }

  async resolveOfficialPoster(title: string, isSeries: boolean): Promise<string> {
    const cleaned = cleanVodTitle(title);
    if (!cleaned || cleaned.length < 2) return '';

    const key = this.makeKey(title, isSeries);
    const cached = this.getCachedPoster(title, isSeries);
    if (cached !== null) return cached;

    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const year = extractYear(title);
    const promise = (async () => {
      let foundUrl: string | null = null;
      let source = 'none';

      // 1) Try IMDb official poster first for fast Latin/international titles or exact matches
      const hasLatin = /[a-z]{3,}/i.test(cleaned);
      if (hasLatin) {
        foundUrl = await fetchImdbPosterUrl(cleaned);
        if (foundUrl) source = 'imdb';
      }

      // 2) Try DuckDuckGo Image Search (best for Arabic movies & series 2025/2026 posters)
      if (!foundUrl) {
        foundUrl = await fetchDdgPosterUrl(cleaned, isSeries, year);
        if (foundUrl) source = 'ddg';
      }

      // 3) Fallback to IMDb even for Arabic titles (supports transliterated matches like برشامة -> Bershama)
      if (!foundUrl && !hasLatin) {
        foundUrl = await fetchImdbPosterUrl(cleaned);
        if (foundUrl) source = 'imdb';
      }

      // 4) Final fallback to Arabic Wikipedia page images
      if (!foundUrl) {
        foundUrl = await fetchArabicWikiPosterUrl(cleaned, isSeries);
        if (foundUrl) source = 'ar_wiki';
      }

      this.cache.set(key, {
        url: foundUrl || '',
        source,
        updatedAt: new Date().toISOString(),
      });
      this.dirty = true;
      this.scheduleSave();

      return foundUrl ? toProxiedImage(foundUrl) : '';
    })();

    this.inFlight.set(key, promise);
    try {
      return await promise;
    } finally {
      if (this.inFlight.get(key) === promise) {
        this.inFlight.delete(key);
      }
    }
  }

  async enrichVodItems(items: VodItem[], maxLookups = 14, concurrency = 5): Promise<VodItem[]> {
    const out = items.map((item) => ({
      ...item,
      name: cleanVodTitle(item.name),
    }));

    const needsLookup: number[] = [];
    for (let i = 0; i < out.length; i++) {
      if (out[i].imageUrl) continue;
      const cached = this.getCachedPoster(out[i].name, out[i].isSeries);
      if (cached !== null) {
        if (cached) out[i].imageUrl = cached;
      } else if (needsLookup.length < maxLookups) {
        needsLookup.push(i);
      }
    }

    if (needsLookup.length === 0) return out;

    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, needsLookup.length) }, async () => {
      while (cursor < needsLookup.length) {
        const myIdx = needsLookup[cursor++];
        const item = out[myIdx];
        const rawOriginal = items[myIdx]?.name || item.name;
        const resolved = await this.resolveOfficialPoster(rawOriginal, item.isSeries);
        if (resolved) {
          item.imageUrl = resolved;
        }
      }
    });

    await Promise.all(workers);
    return out;
  }

  getStats(): { totalCached: number; withPoster: number } {
    let withPoster = 0;
    for (const v of this.cache.values()) {
      if (v.url) withPoster++;
    }
    return { totalCached: this.cache.size, withPoster };
  }
}

export const posterService = new PosterService();
