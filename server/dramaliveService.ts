import crypto from 'node:crypto';
import { safeFetchStreamSnippet } from './proxy.ts';
import { streamVault } from './streamVault.ts';
import { controlPanelStore } from './controlPanelStore.ts';
import { streamRegistryService } from './streamRegistryService.ts';
import { contentOverridesStore } from './contentOverridesStore.ts';
import type {
  BroadcastChannel,
  BroadcastKind,
  BroadcastTopic,
  StreamClearKey,
  StreamSource,
  SyncStatus,
} from '../src/types/broadcast.ts';

const AES_KEY = Buffer.from('0123456789abcdef', 'utf8');
const MAIN_BOOTSTRAP_URL = 'https://main.fastconnections.online/api/live/livedrama/v13.0.0/';
const DEFAULT_LIVE_URL = 'https://li.highperformanceconnect.shop/api/live/livedrama/v13.0.0/';
const DEFAULT_REDIRECT_URL = 'https://re.highperformanceconnect.shop/redirect/';
const DEFAULT_SEARCH_URL = 'https://sh.highperformanceconnect.shop/search/v3/';
const DEFAULT_SPORT_URL = 'https://sp.highperformanceconnect.shop/sport/';
const DEFAULT_FG_CODE = (process.env.DEFAULT_FG_CODE || '232425').trim() || '232425';

const SETTINGS_TTL_MS = 5 * 60 * 1000;
const TOPICS_TTL_MS = 60 * 1000;
const CHANNELS_TTL_MS = 45 * 1000;
const STREAMS_TTL_MS = 30 * 1000;

export const PRIORITY_LIVE_TOPICS = [
  'bein_sport',
  'arabic_sport',
  'shahid',
  '974',
  '20',
  '966',
  'hot_now',
  'live_matches',
  'alwan',
  'mbc',
  'osn',
  'bein_entir',
  'ar_1',
  'ar_2',
  'ar_7',
];

const NUMBER_WORD_MAP: Record<string, string> = {
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
  ten: '10',
  eleven: '11',
  twelve: '12',
};

function normalizeArabicDigits(input: string): string {
  return input.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

export function canonicalChannelKey(rawName: string): string {
  if (!rawName) return '';
  let s = normalizeArabicDigits(rawName)
    .toLowerCase()
    .split('|')[0]
    .replace(/[_.\-:/()[\]+]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Replace standalone English number words with digits
  s = s.replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/g, (m) => {
    return NUMBER_WORD_MAP[m] || m;
  });

  // Strip noise quality/region tags from matching key
  s = s
    .replace(/\b(hd|fhd|uhd|sd|4k|1080p|720p|low|hevc|raw|vip|live|tv|channel|sports?|sport|shoof|plus|premium|news|extra|xtra)\b/g, ' ')
    .replace(/(قناة|بث مباشر|مباشر|الرياضية|رياضية|سبورت|شوف)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Canonicalize flagship networks
  if (/alkass|alkaas|al kass|al kaas|الكاس|الكأس|كاس|كأس/.test(rawName.toLowerCase())) {
    const numMatch = normalizeArabicDigits(rawName)
      .toLowerCase()
      .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\b/g, (m) => NUMBER_WORD_MAP[m] || m)
      .match(/\b(1[0-2]|[1-9])\b/);
    return numMatch ? `alkass_${numMatch[1]}` : 'alkass_1';
  }
  if (/bein|بي\s*ان|بي\s*إن/.test(rawName.toLowerCase())) {
    const lower = normalizeArabicDigits(rawName)
      .toLowerCase()
      .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\b/g, (m) => NUMBER_WORD_MAP[m] || m);
    if (/\bnews\b|اخبار|إخبار/.test(lower)) return 'bein_news';
    const isEn = /\ben\b|english|انجليزي/.test(lower);
    const isFr = /\bfr\b|france|french|فرنسي/.test(lower);
    const isTr = /\btr\b|turk|turkey|تركي/.test(lower);
    const isXtra = /xtra|extra|اكسترا/.test(lower);
    const isMax = /\bmax\b|ماكس/.test(lower);
    const numMatch = lower.match(/\b(1[0-5]|[1-9])\b/);
    const num = numMatch ? numMatch[1] : '';
    if (isXtra) return `bein_xtra_${num}`;
    if (isEn) return `bein_en_${num || '1'}`;
    if (isFr) return isMax ? `bein_fr_max_${num}` : `bein_fr_${num || '1'}`;
    if (isTr) return `bein_tr_${num || '1'}`;
    if (isMax) return `bein_max_${num || '1'}`;
    if (/open|مفتوح/.test(lower)) return 'bein_open';
    return num ? `bein_${num}` : 'bein_open';
  }
  if (/on\s*time|on\s*sport|اون\s*سبورت|أون\s*سبورت|اون\s*تايم|أون\s*تايم/.test(rawName.toLowerCase())) {
    const lower = normalizeArabicDigits(rawName)
      .toLowerCase()
      .replace(/\b(one|two|three|four|five)\b/g, (m) => NUMBER_WORD_MAP[m] || m);
    const numMatch = lower.match(/\b([1-5])\b/);
    return `onsport_${numMatch ? numMatch[1] : '1'}`;
  }
  if (/shahid|شاهد/.test(rawName.toLowerCase()) && /sport|رياض/.test(rawName.toLowerCase())) {
    const lower = normalizeArabicDigits(rawName)
      .toLowerCase()
      .replace(/\b(one|two|three|four|five)\b/g, (m) => NUMBER_WORD_MAP[m] || m);
    const numMatch = lower.match(/\b([1-5])\b/);
    return `shahid_sport_${numMatch ? numMatch[1] : '1'}`;
  }
  if (/\bssc\b|اس اس سي|إس إس سي/.test(rawName.toLowerCase())) {
    const lower = normalizeArabicDigits(rawName).toLowerCase();
    const numMatch = lower.match(/\b([1-5])\b/);
    if (numMatch) return `ssc_${numMatch[1]}`;
    if (/extra|اكسترا/.test(lower)) return 'ssc_extra';
    if (/news|اخبار/.test(lower)) return 'ssc_news';
    return 'ssc_1';
  }

  return s.replace(/[^a-z0-9\u0600-\u06ff]+/g, '_').replace(/^_+|_+$/g, '');
}

function buildSiblingSearchQueries(rawName: string): string[] {
  const key = canonicalChannelKey(rawName);
  const queries: string[] = [];
  if (key.startsWith('alkass_')) {
    const n = key.split('_')[1];
    const word = Object.entries(NUMBER_WORD_MAP).find(([, v]) => v === n)?.[0];
    queries.push(`Alkass ${n}`);
    if (word) queries.push(`Alkass ${word}`);
    queries.push(n === '1' ? 'Alkass SHOOF' : `Alkass SHOOF ${n}`);
  } else if (key.startsWith('bein_en_')) {
    const n = key.split('_')[2];
    queries.push(`beIN Sports English ${n}`);
  } else if (key.startsWith('bein_fr_')) {
    const n = key.split('_').pop() || '1';
    queries.push(`beIN Sports France ${n}`);
  } else if (key.startsWith('bein_max_')) {
    const n = key.split('_')[2] || '1';
    queries.push(`beIN Max ${n}`);
  } else if (key.startsWith('bein_')) {
    const n = key.split('_')[1];
    if (n && /^\d+$/.test(n)) queries.push(`beIN Sports ${n}`);
    else if (n === 'news') queries.push('beIN Sports News');
    else if (n === 'open') queries.push('beIN Sports');
  } else if (key.startsWith('onsport_')) {
    const n = key.split('_')[1];
    queries.push(n === '1' ? 'ON Sports' : `ON Sport ${n}`);
  } else if (key.startsWith('shahid_sport_')) {
    const n = key.split('_')[2];
    queries.push(`Shahid Sports ${n}`);
  } else if (key.startsWith('ssc_')) {
    const n = key.split('_')[1];
    queries.push(n && /^\d+$/.test(n) ? `SSC ${n}` : 'SSC');
  } else {
    const cleanBase = rawName.split('|')[0].trim().slice(0, 32);
    if (cleanBase.length >= 3) queries.push(cleanBase);
  }
  return Array.from(new Set(queries)).slice(0, 3);
}

function beinChannelSortWeight(name: string): number {
  const key = canonicalChannelKey(name);
  if (/^bein_(\d+)$/.test(key)) {
    return 100 + Number.parseInt(key.split('_')[1], 10);
  }
  if (key === 'bein_news') return 140;
  if (key === 'bein_open') return 150;
  if (/^bein_max_(\d+)$/.test(key)) {
    return 200 + Number.parseInt(key.split('_')[2], 10);
  }
  if (/^bein_xtra_(\d+)$/.test(key)) {
    return 300 + Number.parseInt(key.split('_')[2], 10);
  }
  if (/^bein_en_(\d+)$/.test(key)) {
    return 400 + Number.parseInt(key.split('_')[2], 10);
  }
  if (/^bein_fr_(\d+)$/.test(key)) {
    return 500 + Number.parseInt(key.split('_')[2], 10);
  }
  if (/^bein_tr_(\d+)$/.test(key)) {
    return 600 + Number.parseInt(key.split('_')[2], 10);
  }
  if (/^fajer_(\d+)$/.test(key)) {
    return 800 + Number.parseInt(key.split('_')[1], 10);
  }
  return 900;
}

export const REAL_CHROME_UA =
  'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

export interface ServerEndpoints {
  mainUrl: string;
  liveUrl: string;
  redirectUrl: string;
  smartSearchUrl: string;
  sportServerUrl: string;
  fgcodeUrl: string;
  webPlayerUrl: string;
  webPlayerSecret: string;
  fetchedAt: number;
}

interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
}

function encryptPayload(plainText: string): string {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-128-cbc', AES_KEY, iv);
  let encrypted = cipher.update(plainText, 'utf8', 'base64');
  encrypted += cipher.final('base64');
  return `${encrypted}:${iv.toString('base64')}`;
}

function decryptPayload(cipherBundle: string): string {
  const trimmed = cipherBundle.trim();
  const sepIndex = trimmed.lastIndexOf(':');
  if (sepIndex === -1) {
    throw new Error('Invalid encrypted response format');
  }
  const ct = trimmed.slice(0, sepIndex);
  const ivB64 = trimmed.slice(sepIndex + 1);
  const iv = Buffer.from(ivB64, 'base64');
  if (iv.length !== 16) {
    throw new Error('Invalid IV length in encrypted response');
  }
  const decipher = crypto.createDecipheriv('aes-128-cbc', AES_KEY, iv);
  let decrypted = decipher.update(ct, 'base64', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

export async function postEncryptedPayload<T = Record<string, unknown>>(
  url: string,
  payload: Record<string, unknown>,
  timeoutMs = 12000
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Origin: 'https://web.dramalive.cc',
        Referer: 'https://web.dramalive.cc/',
        'User-Agent': REAL_CHROME_UA,
      },
      body: encryptPayload(JSON.stringify(payload)),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Upstream HTTP ${res.status}`);
    }
    const text = await res.text();
    const trimmed = text.trim();
    if (
      !trimmed ||
      trimmed.startsWith('<') ||
      trimmed.includes('Fatal error') ||
      !trimmed.includes(':')
    ) {
      throw new Error('Upstream returned empty or unencrypted body');
    }
    const decrypted = decryptPayload(trimmed);
    return JSON.parse(decrypted) as T;
  } finally {
    clearTimeout(timeout);
  }
}

function base64UrlToHex(input: string): string | null {
  try {
    const normalized = input.trim().replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + '='.repeat(padLen);
    const buf = Buffer.from(padded, 'base64');
    if (buf.length === 0) return null;
    return buf.toString('hex');
  } catch {
    return null;
  }
}

function parseClearKey(raw?: { uuid?: string; clearkey?: string }): StreamClearKey | undefined {
  if (!raw?.clearkey) return undefined;
  const parts = raw.clearkey.split(':');
  if (parts.length !== 2) return undefined;
  const kidHex = base64UrlToHex(parts[0]);
  const keyHex = base64UrlToHex(parts[1]);
  if (!kidHex || !keyHex) return undefined;
  return { kidHex, keyHex };
}

function buildOpaqueStreamUrl(
  targetUrl: string,
  headers: Record<string, string>,
  acceptSSL: boolean,
  clearKey: StreamClearKey | undefined,
  format: StreamSource['format']
): string {
  return streamVault.buildOpaquePath({
    url: targetUrl,
    headers,
    acceptSSL,
    hasClearKey: Boolean(clearKey),
    clearKey,
    format,
  });
}

function isBogusBrowserUa(ua: string): boolean {
  if (!ua) return false;
  const chromeMatch = ua.match(/Chrome\/(\d+)/i);
  if (chromeMatch) {
    const major = Number.parseInt(chromeMatch[1], 10);
    if (major >= 140 || major < 80) return true;
  }
  return false;
}

function normalizeUpstreamHeaders(
  headers: Record<string, string>,
  targetUrl: string
): Record<string, string> {
  const out: Record<string, string> = { ...headers };
  const isEmbedHost =
    targetUrl.includes('quotarevival.net') ||
    targetUrl.includes('ordernap.net') ||
    targetUrl.includes('shoof.alkass.net');

  if (!out['User-Agent'] || isBogusBrowserUa(out['User-Agent']) || (isEmbedHost && out['User-Agent'].length < 25)) {
    out['User-Agent'] = REAL_CHROME_UA;
  }
  return out;
}

function decodeEmbedEconfig(econfig: string): { stream_url?: string; stream_url_nop2p?: string } | null {
  try {
    const order = [2, 0, 3, 1];
    const raw = Buffer.from(econfig.trim(), 'base64').toString('utf8');
    if (!raw || raw.length < 16) return null;
    const chunkLen = Math.ceil(raw.length / 4);
    const chunks = [0, 1, 2, 3].map((i) => raw.slice(i * chunkLen, (i + 1) * chunkLen));
    const reordered: string[] = [];
    for (let i = 0; i < 4; i++) {
      const cleaned = chunks[i].slice(0, 3) + chunks[i].slice(4);
      reordered[order[i]] = Buffer.from(cleaned, 'base64').toString('utf8');
    }
    const decodedJson = Buffer.from(reordered.join(''), 'base64').toString('utf8');
    return JSON.parse(decodedJson) as { stream_url?: string; stream_url_nop2p?: string };
  } catch {
    return null;
  }
}

function extractEconfigUrls(html: string): string[] {
  const urls: string[] = [];
  const econfigMatch = html.match(/_econfig\s*=\s*['"]([A-Za-z0-9+/=_-]+)['"]/);
  if (econfigMatch?.[1]) {
    const cfg = decodeEmbedEconfig(econfigMatch[1]);
    if (cfg?.stream_url_nop2p && cfg.stream_url_nop2p.startsWith('http')) {
      urls.push(cfg.stream_url_nop2p);
    }
    if (cfg?.stream_url && cfg.stream_url.startsWith('http') && !urls.includes(cfg.stream_url)) {
      urls.push(cfg.stream_url);
    }
  }
  const m3u8Matches = html.match(/https?:\/\/[^\s"'<>\\]+?\.m3u8(?:\?[^\s"'<>\\]*)?/gi) || [];
  for (const m of m3u8Matches) {
    if (!urls.includes(m)) urls.push(m);
  }
  return urls;
}

function normalizeLogoUrl(rawLogo: unknown): string {
  if (typeof rawLogo !== 'string') return '';
  const trimmed = rawLogo.trim();
  if (!trimmed || (!trimmed.startsWith('http://') && !trimmed.startsWith('https://'))) {
    return '';
  }
  return `/api/logo?url=${encodeURIComponent(trimmed)}`;
}

function detectFormat(url: string, mediatype?: string, agent?: string): StreamSource['format'] {
  const lowerUrl = url.toLowerCase();
  const lowerMedia = (mediatype || '').toLowerCase();
  const lowerAgent = (agent || '').toLowerCase();

  if (lowerMedia === 'dash' || lowerUrl.includes('.mpd')) {
    return 'dash';
  }
  if (
    lowerUrl.includes('.m3u8') ||
    lowerUrl.includes('.m3u') ||
    lowerUrl.includes('type=m3u_plus') ||
    lowerUrl.includes('iptv') ||
    lowerUrl.includes('livestream') ||
    lowerUrl.includes('/get.php') ||
    lowerUrl.includes('/live/') ||
    lowerUrl.includes('/hls/') ||
    lowerUrl.includes('playlist')
  ) {
    return 'hls';
  }
  if (
    lowerUrl.includes('.mp4') ||
    lowerUrl.includes('.mp5') ||
    lowerUrl.includes('.webm')
  ) {
    return 'direct';
  }
  if (
    lowerUrl.includes('youtube.com/') ||
    lowerUrl.includes('youtu.be/') ||
    lowerAgent === 'web-player' ||
    lowerAgent === 'double_redirect'
  ) {
    return 'iframe';
  }
  if (
    lowerUrl.endsWith('.mp3') ||
    lowerUrl.endsWith('.aac') ||
    lowerUrl.endsWith('.ogg') ||
    lowerUrl.includes(':8000') ||
    lowerUrl.includes('icecast') ||
    lowerUrl.includes('shoutcast')
  ) {
    return 'audio';
  }
  return 'hls';
}

function normalizeYouTubeEmbed(url: string): string | null {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host.includes('youtube.com')) {
      if (parsed.pathname === '/watch') {
        const v = parsed.searchParams.get('v');
        if (v) return `https://www.youtube.com/embed/${encodeURIComponent(v)}?autoplay=1&rel=0`;
      }
      if (parsed.pathname.startsWith('/live/')) {
        const id = parsed.pathname.split('/')[2];
        if (id) return `https://www.youtube.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0`;
      }
      if (parsed.pathname.startsWith('/embed/')) {
        return url;
      }
    }
    if (host === 'youtu.be') {
      const id = parsed.pathname.slice(1);
      if (id) return `https://www.youtube.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0`;
    }
  } catch {
    return null;
  }
  return null;
}

function deriveSourceTag(
  description: string,
  format: StreamSource['format'],
  targetUrl: string,
  clearKey?: StreamClearKey
): string {
  const combined = `${description} ${targetUrl}`.toLowerCase();
  if (description) {
    const clean = description.trim();
    if (/\b4k\b|uhd|2160p?/i.test(clean)) return '4K';
    if (/\bfhd\b|1080p?/i.test(clean)) return 'FHD';
    if (/\bhd\b|720p?/i.test(clean)) return 'HD';
    if (/\bsd\b|480p?/i.test(clean)) return 'SD';
    if (/\blow\b|360p?|240p?|ضعيف|منخفض/i.test(clean)) return 'LOW';
    if (/m\+|(\+m\b)/i.test(clean)) return 'M+';
    if (/\bdlw\b/i.test(clean)) return 'DLW';
    if (/\bdl\b/i.test(clean)) return 'DL';
    if (/iptv/i.test(clean)) return 'IPTV';
    if (/livestream/i.test(clean)) return 'LIVE';
    if (/m3u8/i.test(clean)) return 'M3U8';
    if (/\bm3u\b/i.test(clean)) return 'M3U';
    if (clean.length <= 8) return clean.toUpperCase();
    return clean.slice(0, 10);
  }
  if (combined.includes('4k') || combined.includes('2160')) return '4K';
  if (combined.includes('fhd') || combined.includes('1080')) return 'FHD';
  if (combined.includes('low') || combined.includes('360p') || combined.includes('240p')) return 'LOW';
  if (combined.includes('m+') || combined.includes('+m')) return 'M+';
  if (targetUrl.includes('youtube.com') || targetUrl.includes('youtu.be')) return 'YT';
  if (targetUrl.includes('quotarevival.net')) return 'SD';
  if (targetUrl.includes('ordernap.net')) return 'DLW';
  if (targetUrl.includes('alkass.net')) return 'HD';
  if (combined.includes('iptv') || combined.includes('type=m3u_plus')) return 'IPTV';
  if (combined.includes('livestream')) return 'LIVE';
  if (format === 'dash') return clearKey ? 'M+' : 'DASH';
  if (format === 'direct') return combined.includes('.mp5') ? 'MP5' : 'MP4';
  if (format === 'audio') return 'FM';
  if (format === 'iframe') return 'WEB';
  return combined.includes('.m3u8') ? 'M3U8' : combined.includes('.m3u') ? 'M3U' : 'HLS';
}

function parseSingleSourceCandidate(
  rawItem: string,
  agentHint: string,
  index: number,
  isPrimary: boolean,
  channelType: BroadcastKind
): StreamSource | null {
  const trimmed = rawItem.trim();
  if (!trimmed) return null;

  let targetUrl = '';
  let headers: Record<string, string> = {};
  let acceptSSL = false;
  let mediatype = '';
  let clearKey: StreamClearKey | undefined;
  let description = '';

  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as {
        url?: string;
        iframe?: string;
        agent?: string;
        acceptSSL?: string | boolean;
        mediatype?: string;
        description?: string;
        headers?: Record<string, string>;
        drm?: { uuid?: string; clearkey?: string };
      };
      targetUrl = (obj.url || obj.iframe || '').trim();
      if (obj.headers && typeof obj.headers === 'object') {
        for (const [k, v] of Object.entries(obj.headers)) {
          if (typeof v === 'string' && v.trim()) {
            headers[k] = v.trim();
          }
        }
      }
      if (obj.agent && !headers['User-Agent']) {
        headers['User-Agent'] = obj.agent;
      }
      acceptSSL = obj.acceptSSL === '1' || obj.acceptSSL === true;
      mediatype = obj.mediatype || '';
      description = (obj.description || '').replace(/^description_|_$/g, '');
      clearKey = parseClearKey(obj.drm);
    } catch {
      return null;
    }
  } else {
    targetUrl = trimmed;
    if (agentHint && agentHint !== 'redirect' && agentHint !== 'double_redirect' && agentHint !== 'advanced') {
      headers['User-Agent'] = agentHint;
    }
  }

  targetUrl = targetUrl.replace(/^["'\s\\]+|["'\s\\]+$/g, '').trim();

  if (!targetUrl || targetUrl === '1' || targetUrl.includes('.LS.V2')) {
    return null;
  }
  if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
    return null;
  }

  headers = normalizeUpstreamHeaders(headers, targetUrl);

  let format = detectFormat(targetUrl, mediatype, agentHint);
  if (channelType === 'radio' && format === 'hls' && !targetUrl.toLowerCase().includes('.m3u8')) {
    format = 'audio';
  }

  if (format === 'iframe') {
    const embedUrl = normalizeYouTubeEmbed(targetUrl);
    if (embedUrl) {
      targetUrl = embedUrl;
    }
  }

  const isYoutube = targetUrl.includes('youtube.com') || targetUrl.includes('youtu.be');
  const labelParts: string[] = [];
  if (description) {
    labelParts.push(description);
  } else if (isYoutube) {
    labelParts.push('YouTube مباشر');
  } else if (format === 'dash') {
    labelParts.push(clearKey ? 'DASH HD' : 'DASH');
  } else if (format === 'hls') {
    labelParts.push('HLS مباشر');
  } else if (format === 'audio') {
    labelParts.push('بث إذاعي');
  } else {
    labelParts.push('مشغل ويب');
  }

  const tag = deriveSourceTag(description, format, targetUrl, clearKey);
  const proxiedUrl =
    format === 'iframe'
      ? targetUrl
      : buildOpaqueStreamUrl(targetUrl, headers, acceptSSL, clearKey, format);

  const stableIdHash = crypto
    .createHash('sha1')
    .update(`${targetUrl}|${format}|${headers['Referer'] || ''}|${acceptSSL ? '1' : '0'}`)
    .digest('hex')
    .slice(0, 10);

  return {
    id: `srv_${stableIdHash}`,
    label: labelParts.join(' '),
    tag,
    format,
    url: targetUrl,
    proxiedUrl,
    headers,
    acceptSSL,
    clearKey,
    isPrimary,
    status: format === 'iframe' ? 'embed' : undefined,
  };
}

function buildSourceDedupeKey(src: StreamSource): string {
  const sortedHeaders = Object.keys(src.headers)
    .sort()
    .map((k) => `${k}:${src.headers[k]}`)
    .join('|');
  return `${src.url}::${sortedHeaders}::${src.acceptSSL ? '1' : '0'}`;
}

export function parseChannelSources(
  rawUrl: string,
  agent: string,
  backupRaw: string,
  channelType: BroadcastKind
): StreamSource[] {
  const candidates: StreamSource[] = [];
  const seenKeys = new Set<string>();

  const primary = parseSingleSourceCandidate(rawUrl, agent, 0, true, channelType);
  if (primary) {
    seenKeys.add(buildSourceDedupeKey(primary));
    candidates.push(primary);
  }

  if (backupRaw) {
    const segments = backupRaw.split(' -;- ');
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i].trim();
      if (!seg) continue;
      const agentSepIdx = seg.lastIndexOf(' -- ');
      const payload = agentSepIdx !== -1 ? seg.slice(0, agentSepIdx).trim() : seg;
      const segAgent = agentSepIdx !== -1 ? seg.slice(agentSepIdx + 4).trim() : agent;
      const parsed = parseSingleSourceCandidate(
        payload,
        segAgent,
        candidates.length,
        candidates.length === 0,
        channelType
      );
      if (parsed) {
        const key = buildSourceDedupeKey(parsed);
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          candidates.push(parsed);
        }
      }
    }
  }

  const scoreSource = (s: StreamSource): number => {
    let score = 0;
    if (s.status === 'verified') score += 500;
    else if (s.status === 'embed') {
      score += s.url.includes('quotarevival.net') ? 190 : s.url.includes('ordernap.net') ? 170 : 150;
    } else if (s.status === 'backup') score -= 200;

    if (s.format === 'hls') score += 100;
    else if (s.format === 'audio') score += 90;
    else if (s.format === 'dash') score += 60;
    else if (s.format === 'iframe') score += 40;
    if (!s.acceptSSL) score += 15;
    if (s.url.startsWith('https://')) score += 5;
    if (s.isPrimary) score += 2;
    return score;
  };

  return candidates.sort((a, b) => scoreSource(b) - scoreSource(a));
}

async function resolveAndProbeSource(source: StreamSource): Promise<StreamSource[]> {
  if (
    source.format === 'iframe' &&
    (source.url.includes('youtube.com/@') || source.url.includes('youtube.com/c/'))
  ) {
    try {
      const t0 = Date.now();
      const res = await safeFetchStreamSnippet(source.url, source.headers, false, 4500, 900 * 1024);
      const vidMatch = res.text.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
      if (vidMatch?.[1]) {
        const embedUrl = `https://www.youtube.com/embed/${encodeURIComponent(vidMatch[1])}?autoplay=1&rel=0`;
        return [
          {
            ...source,
            url: embedUrl,
            proxiedUrl: embedUrl,
            label: 'YouTube مباشر',
            tag: 'YT',
            status: 'embed',
            latencyMs: Date.now() - t0,
          },
        ];
      }
    } catch {
      // Keep original if extraction fails
    }
    return [{ ...source, status: 'backup' }];
  }

  if (source.format === 'iframe') {
    const isEconfigHost =
      source.url.includes('quotarevival.net') ||
      source.url.includes('ordernap.net') ||
      source.url.includes('shoof.alkass.net');

    if (isEconfigHost) {
      try {
        const embedOrigin = new URL(source.url).origin;
        const pageHeaders: Record<string, string> = {
          ...source.headers,
          'User-Agent': REAL_CHROME_UA,
          Referer: source.headers.Referer || `${embedOrigin}/`,
        };
        const pageRes = await safeFetchStreamSnippet(source.url, pageHeaders, true, 5000, 400 * 1024);
        if (pageRes.statusCode >= 200 && pageRes.statusCode < 300) {
          const candidates = extractEconfigUrls(pageRes.text);
          const streamHeaders: Record<string, string> = {
            'User-Agent': REAL_CHROME_UA,
            Referer: `${embedOrigin}/`,
            Origin: embedOrigin,
          };

          const probedEdges = await Promise.all(
            candidates.map(async (hlsUrl): Promise<StreamSource | null> => {
              const t0 = Date.now();
              try {
                const probe = await safeFetchStreamSnippet(hlsUrl, streamHeaders, true, 3800, 16384);
                const latencyMs = Date.now() - t0;
                if (
                  probe.statusCode >= 200 &&
                  probe.statusCode < 300 &&
                  probe.text.trimStart().toUpperCase().includes('#EXTM3U')
                ) {
                  return {
                    ...source,
                    id: `${source.id}_${crypto.createHash('md5').update(hlsUrl).digest('hex').slice(0, 6)}`,
                    format: 'hls',
                    url: hlsUrl,
                    headers: streamHeaders,
                    acceptSSL: true,
                    proxiedUrl: buildOpaqueStreamUrl(hlsUrl, streamHeaders, true, undefined, 'hls'),
                    status: 'verified',
                    latencyMs,
                  };
                }
              } catch {
                // ignore failing edge
              }
              return null;
            })
          );

          const workingEdges: StreamSource[] = [];
          const seenHosts = new Set<string>();
          for (const edge of probedEdges) {
            if (!edge) continue;
            let host = edge.url;
            try {
              host = new URL(edge.url).hostname;
            } catch {
              // keep full url
            }
            if (seenHosts.has(host)) continue;
            seenHosts.add(host);
            workingEdges.push({
              ...edge,
              tag: workingEdges.length === 0 ? source.tag : `${source.tag || 'HLS'}+`,
            });
          }

          if (workingEdges.length > 0) {
            return workingEdges;
          }
          return [{ ...source, status: 'backup' }];
        }
      } catch {
        return [{ ...source, status: 'backup' }];
      }
      return [{ ...source, status: 'backup' }];
    }

    return [{ ...source, status: 'embed' }];
  }

  let candidate = source;
  if (source.url.includes('token.easybroadcast.io/')) {
    try {
      const parsedTok = new URL(source.url);
      const innerUrl = parsedTok.searchParams.get('url');
      if (innerUrl && (innerUrl.startsWith('http://') || innerUrl.startsWith('https://'))) {
        const tokRes = await safeFetchStreamSnippet(source.url, source.headers, source.acceptSSL, 3000, 8192);
        const tokenQuery = tokRes.text.trim();
        if (tokRes.statusCode >= 200 && tokRes.statusCode < 300 && tokenQuery.includes('token=')) {
          const joinChar = innerUrl.includes('?') ? '&' : '?';
          const finalUrl = `${innerUrl}${joinChar}${tokenQuery}`;
          candidate = {
            ...source,
            url: finalUrl,
            proxiedUrl: buildOpaqueStreamUrl(
              finalUrl,
              source.headers,
              source.acceptSSL,
              source.clearKey,
              source.format
            ),
          };
        }
      }
    } catch {
      // Fall through to probe
    }
  }

  const parseHlsManifestStats = (
    text: string,
    baseUrl: string
  ): {
    isMaster: boolean;
    variantCount: number;
    maxWidth: number;
    maxHeight: number;
    maxBitrateKbps: number;
    hasSegments: boolean;
    bestVariantUrl: string | null;
  } => {
    const lines = text.split(/\r?\n/);
    let isMaster = false;
    let variantCount = 0;
    let maxWidth = 0;
    let maxHeight = 0;
    let maxBitrateKbps = 0;
    let bestVariantUrl: string | null = null;
    let bestVariantScore = -1;
    let hasSegments = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (line.startsWith('#EXTINF:') || line.startsWith('#EXT-X-TARGETDURATION:')) {
        hasSegments = true;
      }
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        isMaster = true;
        variantCount += 1;
        let w = 0;
        let h = 0;
        let bwKbps = 0;
        const resMatch = line.match(/RESOLUTION\s*=\s*(\d+)x(\d+)/i);
        if (resMatch) {
          w = Number.parseInt(resMatch[1], 10) || 0;
          h = Number.parseInt(resMatch[2], 10) || 0;
          if (h > maxHeight || (h === maxHeight && w > maxWidth)) {
            maxWidth = w;
            maxHeight = h;
          }
        }
        const bwMatch = line.match(/(?:AVERAGE-)?BANDWIDTH\s*=\s*(\d+)/i);
        if (bwMatch) {
          bwKbps = Math.round((Number.parseInt(bwMatch[1], 10) || 0) / 1000);
          if (bwKbps > maxBitrateKbps) maxBitrateKbps = bwKbps;
        }
        for (let j = i + 1; j < Math.min(i + 4, lines.length); j++) {
          const next = lines[j].trim();
          if (!next || next.startsWith('#')) continue;
          try {
            const absUrl = new URL(next, baseUrl).toString();
            const vScore = h * 10 + bwKbps / 1000;
            if (vScore > bestVariantScore) {
              bestVariantScore = vScore;
              bestVariantUrl = absUrl;
            }
          } catch {
            // ignore invalid variant URI
          }
          break;
        }
      }
    }

    return { isMaster, variantCount, maxWidth, maxHeight, maxBitrateKbps, hasSegments, bestVariantUrl };
  };

  const t0 = Date.now();
  try {
    const probe = await safeFetchStreamSnippet(
      candidate.url,
      candidate.headers,
      candidate.acceptSSL,
      3800,
      32768
    );
    let latencyMs = Date.now() - t0;
    const bodyUpper = probe.text.trimStart().slice(0, 400).toUpperCase();
    const okStatus = probe.statusCode >= 200 && probe.statusCode < 300;
    const isHlsContent = bodyUpper.includes('#EXTM3U');
    const isDashContent = bodyUpper.includes('<MPD') || probe.contentType.includes('dash');
    let validContent =
      candidate.format === 'hls'
        ? isHlsContent
        : candidate.format === 'dash'
          ? isDashContent
          : okStatus;

    let resolution: string | undefined;
    let bitrateKbps: number | undefined;
    let variantCount: number | undefined;
    let enrichedTag = candidate.tag;

    if (okStatus && isHlsContent) {
      const stats = parseHlsManifestStats(probe.text, probe.finalUrl || candidate.url);
      if (
        stats.maxWidth >= 160 &&
        stats.maxWidth <= 4320 &&
        stats.maxHeight >= 120 &&
        stats.maxHeight <= 2400
      ) {
        resolution = `${stats.maxWidth}x${stats.maxHeight}`;
      } else if (stats.maxHeight >= 120 && stats.maxHeight <= 2400) {
        const estW = Math.round((stats.maxHeight * 16) / 9);
        resolution = `${estW}x${stats.maxHeight}`;
      }
      if (stats.maxBitrateKbps > 0) {
        bitrateKbps = stats.maxBitrateKbps;
      }
      if (stats.variantCount > 0) {
        variantCount = stats.variantCount;
      }
      // Verify the actual child playlist for master HLS streams so dead playlists aren't marked verified
      if (stats.isMaster && stats.bestVariantUrl) {
        try {
          const childStart = Date.now();
          const childProbe = await safeFetchStreamSnippet(
            stats.bestVariantUrl,
            candidate.headers,
            candidate.acceptSSL,
            2600,
            16384
          );
          const childLatency = Date.now() - childStart;
          const childOk =
            childProbe.statusCode >= 200 &&
            childProbe.statusCode < 300 &&
            (childProbe.text.includes('#EXTM3U') || childProbe.text.includes('#EXTINF'));
          if (!childOk) {
            validContent = false;
          } else {
            latencyMs = Math.round((latencyMs + childLatency) / 2);
          }
        } catch {
          validContent = false;
        }
      } else if (!stats.isMaster && !stats.hasSegments && !/\.ts|\.m4s|\.aac/i.test(probe.text)) {
        // Reject empty #EXTM3U shells with no playable segments
        validContent = false;
      }
    } else if (okStatus && isDashContent) {
      const heights = Array.from(probe.text.matchAll(/height=["']?(\d{3,4})/gi))
        .map((m) => Number.parseInt(m[1], 10) || 0)
        .filter((h) => h >= 120 && h <= 2400);
      const maxH = heights.length > 0 ? Math.max(...heights) : 0;
      const widths = Array.from(probe.text.matchAll(/width=["']?(\d{3,4})/gi))
        .map((m) => Number.parseInt(m[1], 10) || 0)
        .filter((w) => w >= 160 && w <= 4320);
      const maxW = widths.length > 0 ? Math.max(...widths) : 0;
      if (maxH > 0) {
        const cleanW = maxW > 0 && maxW / maxH <= 2.6 ? maxW : Math.round((maxH * 16) / 9);
        resolution = `${cleanW}x${maxH}`;
      }
      const bws = Array.from(probe.text.matchAll(/bandwidth=["']?(\d+)/gi)).map(
        (m) => Math.round((Number.parseInt(m[1], 10) || 0) / 1000)
      );
      if (bws.length > 0) {
        bitrateKbps = Math.max(...bws);
        variantCount = bws.length;
      }
    }

    const genericTags = new Set(['', 'HLS', 'DASH', 'M3U', 'M3U8', 'DL', 'DLW', 'LIVE', 'IPTV', 'SD', 'FHD', 'HD', '4K', 'LOW']);
    if (okStatus && (isHlsContent || isDashContent)) {
      const heightNum = resolution ? Number.parseInt(resolution.split('x')[1] || '0', 10) : 0;
      if (heightNum > 0) {
        // Trust real manifest resolution strictly over bitrate so 720p/1080p tags are 100% accurate
        if (heightNum >= 2000) enrichedTag = '4K';
        else if (heightNum >= 1000) enrichedTag = 'FHD';
        else if (heightNum >= 680) enrichedTag = 'HD';
        else if (heightNum >= 440) enrichedTag = 'SD';
        else enrichedTag = 'LOW';
      } else if (bitrateKbps && genericTags.has((enrichedTag || '').toUpperCase())) {
        if (bitrateKbps >= 9000) enrichedTag = '4K';
        else if (bitrateKbps >= 3800) enrichedTag = 'FHD';
        else if (bitrateKbps >= 1800) enrichedTag = 'HD';
        else if (bitrateKbps >= 800) enrichedTag = 'SD';
      }
    }

    const enriched: StreamSource = {
      ...candidate,
      tag: enrichedTag,
      latencyMs,
      ...(resolution ? { resolution } : {}),
      ...(bitrateKbps ? { bitrateKbps } : {}),
      ...(variantCount ? { variantCount } : {}),
    };

    if (okStatus && validContent) {
      return [{ ...enriched, status: 'verified' }];
    }
    return [{ ...enriched, status: 'backup' }];
  } catch {
    return [{ ...candidate, status: 'backup' }];
  }
}

function maskSourceForClient(src: StreamSource, hideUrls: boolean): StreamSource {
  if (!hideUrls || src.format === 'iframe') {
    return src;
  }
  return {
    ...src,
    url: `stream://${src.id}`,
    headers: {},
    streamHidden: true,
  };
}

function maskChannelForClient(ch: BroadcastChannel, hideUrls: boolean): BroadcastChannel {
  if (!hideUrls) {
    return ch;
  }
  return {
    ...ch,
    rawUrl: '',
    agent: '',
    backupRaw: '',
    sources: ch.sources.map((s) => maskSourceForClient(s, true)),
  };
}

export class DramaLiveService {
  private endpoints: ServerEndpoints = {
    mainUrl: MAIN_BOOTSTRAP_URL,
    liveUrl: DEFAULT_LIVE_URL,
    redirectUrl: DEFAULT_REDIRECT_URL,
    smartSearchUrl: DEFAULT_SEARCH_URL,
    sportServerUrl: DEFAULT_SPORT_URL,
    fgcodeUrl: 'fgcode.org',
    webPlayerUrl: 'https://li.highperformanceconnect.shop/player/v3/player.html#',
    webPlayerSecret: 'REPLACE_WITH_YOUR_SECRET',
    fetchedAt: 0,
  };

  private deviceId = crypto.randomUUID();
  private redirectServiceDownUntil = 0;
  private activatedCodes = new Set<string>();
  private topicsCache = new Map<string, CacheEntry<BroadcastTopic[]>>();
  private channelsCache = new Map<string, CacheEntry<BroadcastChannel[]>>();
  private streamsCache = new Map<string, CacheEntry<StreamSource[]>>();
  private siblingIndex = new Map<string, Set<string>>();
  private channelNamesById = new Map<string, string>();
  private lastSyncedAt = new Date().toISOString();

  private indexChannelForSiblings(channelId: string, name: string): void {
    if (!channelId || !name) return;
    this.channelNamesById.set(channelId, name);
    const key = canonicalChannelKey(name);
    if (!key) return;
    let bucket = this.siblingIndex.get(key);
    if (!bucket) {
      bucket = new Set<string>();
      this.siblingIndex.set(key, bucket);
    }
    bucket.add(channelId);
  }

  private async fetchRawChannelById(
    channelId: string,
    fgCode: string,
    language: 'ar' | 'en',
    forceRefresh = false
  ): Promise<{
    type?: string;
    id_live?: string;
    name?: string;
    url?: string;
    agent?: string;
    backup?: string;
    img_url?: string;
    id_topic?: string;
  } | null> {
    try {
      const res = await this.postLiveWithRetry<{
        result: number;
        live?: {
          type?: string;
          id_live?: string;
          name?: string;
          url?: string;
          agent?: string;
          backup?: string;
          img_url?: string;
          id_topic?: string;
        } | null;
      }>(
        'getLiveAllStreamsById',
        () => ({
          ...this.createPayload(fgCode, language),
          id: channelId,
        }),
        forceRefresh
      );
      return res.live || null;
    } catch {
      return null;
    }
  }

  private async discoverSiblingChannelIds(
    channelId: string,
    channelName: string,
    fgCode: string,
    language: 'ar' | 'en',
    deepSearch: boolean
  ): Promise<string[]> {
    const key = canonicalChannelKey(channelName);
    const siblingSet = new Set<string>();
    if (key) {
      const known = this.siblingIndex.get(key);
      if (known) {
        for (const id of known) {
          if (id !== channelId) siblingSet.add(id);
        }
      }
      // Also match Alkass SHOOF variants into the same Alkass N sibling pool
      if (key.startsWith('alkass_')) {
        for (const [k, ids] of this.siblingIndex.entries()) {
          if (k === key || (k === 'alkass_1' && key === 'alkass_1')) {
            for (const id of ids) if (id !== channelId) siblingSet.add(id);
          }
        }
      }
    }

    if (deepSearch || siblingSet.size === 0) {
      const queries = buildSiblingSearchQueries(channelName);
      const searchSettled = await Promise.allSettled(
        queries.map((q) => this.searchChannels(q, fgCode, language))
      );
      for (const r of searchSettled) {
        if (r.status !== 'fulfilled') continue;
        for (const ch of r.value) {
          if (!ch.id || ch.id === channelId || ch.type === 'radio') continue;
          const candKey = canonicalChannelKey(ch.name);
          if (key && candKey && candKey === key) {
            siblingSet.add(ch.id);
          }
        }
      }
    }

    return Array.from(siblingSet).slice(0, 5);
  }

  createPayload(fgCode: string, language: 'ar' | 'en' = 'ar'): Record<string, unknown> {
    return {
      user_id: 'empty',
      device_id: this.deviceId,
      device_api: '241',
      version_name: 'web_13.0.3',
      language,
      timezone: 'Etc/GMT',
      device_type: 'phone',
      os_platform: 'web',
      os: 'Chrome/130.0.0.0',
      KEY_ACTIVATED_TYPE: fgCode,
      store: 'web',
      isStoreVersion: true,
      isPremium: false,
      isCoupon_active: false,
      hideAds: false,
      appCount: JSON.stringify({ runCount: 1, adsLoaded: 0, adsShowed: 0, adsFailed: 0 }),
      mainServer: this.endpoints.mainUrl,
    };
  }

  async ensureSettings(force = false): Promise<ServerEndpoints> {
    const now = Date.now();
    if (!force && this.endpoints.fetchedAt > 0 && now - this.endpoints.fetchedAt < SETTINGS_TTL_MS) {
      return this.endpoints;
    }

    try {
      const data = await postEncryptedPayload<{
        result: number;
        settings?: {
          serverSettingsModel?: {
            server_url?: string;
            live_url?: string;
            redirect_url?: string;
            smart_search_url?: string;
            sport_server_url?: string;
            fgcode_url?: string;
            webPlayerUrl?: string;
            webPlayerSecret?: string;
          };
        };
      }>(`${MAIN_BOOTSTRAP_URL}getSettings`, this.createPayload('KEY_ACTIVATED', 'en'));

      const model = data.settings?.serverSettingsModel;
      if (data.result === 0 && model) {
        this.endpoints = {
          mainUrl: model.server_url || MAIN_BOOTSTRAP_URL,
          liveUrl: model.live_url || DEFAULT_LIVE_URL,
          redirectUrl: model.redirect_url || DEFAULT_REDIRECT_URL,
          smartSearchUrl: model.smart_search_url || DEFAULT_SEARCH_URL,
          sportServerUrl: model.sport_server_url || DEFAULT_SPORT_URL,
          fgcodeUrl: model.fgcode_url || 'fgcode.org',
          webPlayerUrl: model.webPlayerUrl || 'https://li.highperformanceconnect.shop/player/v3/player.html#',
          webPlayerSecret: model.webPlayerSecret || 'REPLACE_WITH_YOUR_SECRET',
          fetchedAt: now,
        };
      }
    } catch {
      if (this.endpoints.fetchedAt === 0) {
        this.endpoints.fetchedAt = now - SETTINGS_TTL_MS + 30_000;
      }
    }

    return this.endpoints;
  }

  private async tryResolveRedirectEntries(
    channelId: string,
    rawUrl: string,
    agent: string,
    backupRaw: string,
    channelType: BroadcastKind,
    fgCode: string,
    language: 'ar' | 'en'
  ): Promise<StreamSource[]> {
    if (Date.now() < this.redirectServiceDownUntil) {
      return [];
    }

    const redirectTokens: Array<{ url: string; agent: string }> = [];
    if (rawUrl.includes('.LS.V2')) {
      redirectTokens.push({ url: rawUrl.trim(), agent: agent || 'redirect' });
    }
    if (backupRaw) {
      for (const seg of backupRaw.split(' -;- ')) {
        const trimmed = seg.trim();
        if (!trimmed || !trimmed.includes('.LS.V2')) continue;
        const sepIdx = trimmed.lastIndexOf(' -- ');
        const urlPart = sepIdx !== -1 ? trimmed.slice(0, sepIdx).trim() : trimmed;
        const agentPart = sepIdx !== -1 ? trimmed.slice(sepIdx + 4).trim() : agent || 'redirect';
        if (urlPart.includes('.LS.V2')) {
          redirectTokens.push({ url: urlPart, agent: agentPart });
        }
      }
    }

    if (redirectTokens.length === 0) return [];

    const endpoints = await this.ensureSettings();
    const baseRedirect = endpoints.redirectUrl.replace(/\/+$/, '');
    const resolvedSources: StreamSource[] = [];

    const resolveOne = async (tokenItem: { url: string; agent: string }): Promise<StreamSource[]> => {
      const res = await postEncryptedPayload<{
        result?: number;
        data?: {
          url?: string;
          agent?: string;
          backup?: string;
        };
      }>(
        `${baseRedirect}/glbr`,
        {
          ...this.createPayload(fgCode, language),
          id: channelId,
          url: tokenItem.url,
          agent: tokenItem.agent,
        },
        3200
      );

      if (res.result === 0 && res.data?.url) {
        return parseChannelSources(
          String(res.data.url || ''),
          String(res.data.agent || ''),
          String(res.data.backup || ''),
          channelType
        );
      }
      return [];
    };

    const targets = redirectTokens.slice(0, 8);
    const settled = await Promise.allSettled(targets.map((item) => resolveOne(item)));
    let fulfilledCount = 0;
    for (const r of settled) {
      if (r.status === 'fulfilled') {
        fulfilledCount += 1;
        resolvedSources.push(...r.value);
      }
    }
    // Only open a brief circuit breaker if every single redirect token failed
    if (fulfilledCount === 0 && targets.length > 0) {
      this.redirectServiceDownUntil = Date.now() + 8_000;
    }

    return resolvedSources;
  }

  private async postLiveWithRetry<T = Record<string, unknown>>(
    pathSegment: string,
    payloadBuilder: () => Record<string, unknown>,
    forceRefresh = false
  ): Promise<T> {
    let endpoints = await this.ensureSettings(forceRefresh);
    let baseLive = endpoints.liveUrl.replace(/\/+$/, '');
    try {
      return await postEncryptedPayload<T>(`${baseLive}/${pathSegment}`, payloadBuilder());
    } catch (firstErr) {
      endpoints = await this.ensureSettings(true);
      const nextLive = endpoints.liveUrl.replace(/\/+$/, '');
      if (nextLive !== baseLive) {
        baseLive = nextLive;
        return await postEncryptedPayload<T>(`${baseLive}/${pathSegment}`, payloadBuilder());
      }
      throw firstErr;
    }
  }

  async ensureActivated(fgCode = DEFAULT_FG_CODE): Promise<boolean> {
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG_CODE;
    if (this.activatedCodes.has(cleanCode)) {
      return true;
    }
    try {
      const res = await this.postLiveWithRetry<{ result: number; data?: string }>(
        'activate',
        () => ({
          ...this.createPayload('KEY_ACTIVATED', 'en'),
          code: cleanCode,
        })
      );
      if (res.result === 0) {
        this.activatedCodes.add(cleanCode);
        return true;
      }
    } catch {
      // Allow fallback usage even if activate endpoint is rate-limited
    }
    this.activatedCodes.add(cleanCode);
    return true;
  }

  async getTopics(
    type: BroadcastKind,
    fgCode = DEFAULT_FG_CODE,
    language: 'ar' | 'en' = 'ar',
    forceRefresh = false
  ): Promise<BroadcastTopic[]> {
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG_CODE;
    const cacheKey = `${cleanCode}:${type}:${language}`;
    const cached = this.topicsCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < TOPICS_TTL_MS) {
      return cached.value.filter((t) => !contentOverridesStore.isTopicHidden(t.id));
    }

    await this.ensureActivated(cleanCode);

    const res = await this.postLiveWithRetry<{
      result: number;
      live_topics?: Array<{ id_topic?: string; name_topic?: string; img_url_topic?: string }>;
    }>(
      'getliveTopics',
      () => ({
        ...this.createPayload(cleanCode, language),
        type,
      }),
      forceRefresh
    );

    const topics: BroadcastTopic[] = (res.live_topics || [])
      .filter((t) => Boolean(t.id_topic && t.name_topic))
      .map((t) => ({
        id: String(t.id_topic),
        name: String(t.name_topic),
        iconUrl: normalizeLogoUrl(t.img_url_topic),
      }));

    this.topicsCache.set(cacheKey, { value: topics, fetchedAt: Date.now() });
    this.lastSyncedAt = new Date().toISOString();
    return topics.filter((t) => !contentOverridesStore.isTopicHidden(t.id));
  }

  private mapRawChannel(
    raw: {
      type?: string;
      id_live?: string;
      name?: string;
      url?: string;
      agent?: string;
      backup?: string;
      img_url?: string;
      id_topic?: string;
    },
    fallbackTopicId: string,
    fallbackType: BroadcastKind
  ): BroadcastChannel {
    const chType: BroadcastKind = raw.type === 'radio' ? 'radio' : fallbackType;
    const rawUrl = String(raw.url || '');
    const agent = String(raw.agent || '');
    const backupRaw = String(raw.backup || '');
    return {
      id: String(raw.id_live || ''),
      name: String(raw.name || 'قناة غير مسماة'),
      topicId: String(raw.id_topic || fallbackTopicId),
      type: chType,
      logoUrl: normalizeLogoUrl(raw.img_url),
      rawUrl,
      agent,
      backupRaw,
      sources: parseChannelSources(rawUrl, agent, backupRaw, chType),
    };
  }

  async getChannelsByTopic(
    topicId: string,
    type: BroadcastKind,
    fgCode = DEFAULT_FG_CODE,
    language: 'ar' | 'en' = 'ar',
    forceRefresh = false
  ): Promise<BroadcastChannel[]> {
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG_CODE;
    const hideUrls = controlPanelStore.getConfig().hideStreamUrls;
    const cacheKey = `${cleanCode}:${type}:${topicId}:${language}`;
    const cached = this.channelsCache.get(cacheKey);
    const applyChannelOverrides = (list: BroadcastChannel[]): BroadcastChannel[] => {
      const customOnes = contentOverridesStore.getCustomChannelsForTopic(topicId, type);
      const filtered = list
        .filter((ch) => !contentOverridesStore.isChannelExcluded(ch.id))
        .map((ch) => ({
          ...ch,
          name: contentOverridesStore.getChannelName(ch.id, ch.name),
        }));
      return [...customOnes, ...filtered].map((ch) => maskChannelForClient(ch, hideUrls));
    };

    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CHANNELS_TTL_MS) {
      return applyChannelOverrides(cached.value);
    }

    await this.ensureActivated(cleanCode);

    const res = await this.postLiveWithRetry<{
      result: number;
      live?: Array<{
        type?: string;
        id_live?: string;
        name?: string;
        url?: string;
        agent?: string;
        backup?: string;
        img_url?: string;
        id_topic?: string;
      }> | null;
    }>(
      'getLiveByTopic',
      () => ({
        ...this.createPayload(cleanCode, language),
        type,
        topic: topicId,
      }),
      forceRefresh
    );

    const rawChannels = (res.live || [])
      .filter((c) => Boolean(c.id_live && c.name))
      .map((c) => {
        const mapped = this.mapRawChannel(c, topicId, type);
        this.indexChannelForSiblings(mapped.id, mapped.name);
        return mapped;
      });

    const channels =
      topicId === 'bein_sport'
        ? [...rawChannels].sort((a, b) => beinChannelSortWeight(a.name) - beinChannelSortWeight(b.name))
        : rawChannels;

    this.channelsCache.set(cacheKey, { value: channels, fetchedAt: Date.now() });
    this.lastSyncedAt = new Date().toISOString();
    return applyChannelOverrides(channels);
  }

  async searchChannels(
    query: string,
    fgCode = DEFAULT_FG_CODE,
    language: 'ar' | 'en' = 'ar'
  ): Promise<BroadcastChannel[]> {
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG_CODE;
    const hideUrls = controlPanelStore.getConfig().hideStreamUrls;

    await this.ensureActivated(cleanCode);

    const res = await this.postLiveWithRetry<{
      result: number;
      live?: Array<{
        type?: string;
        id_live?: string;
        name?: string;
        url?: string;
        agent?: string;
        backup?: string;
        img_url?: string;
        id_topic?: string;
      }> | null;
    }>('searchLive', () => ({
      ...this.createPayload(cleanCode, language),
      word: cleanQuery,
    }));

    const qLower = cleanQuery.toLowerCase();
    const matchingCustom = contentOverridesStore
      .getOverrides()
      .customChannels.filter(
        (c) => !contentOverridesStore.isChannelExcluded(c.id) && c.name.toLowerCase().includes(qLower)
      )
      .map((c) => ({
        id: c.id,
        name: contentOverridesStore.getChannelName(c.id, c.name),
        topicId: c.topicId,
        type: c.type,
        logoUrl: c.logoUrl,
        rawUrl: '',
        agent: '',
        backupRaw: '',
        sources: [],
      }));

    const upstream = (res.live || [])
      .filter((c) => Boolean(c.id_live && c.name))
      .filter((c) => !contentOverridesStore.isChannelExcluded(String(c.id_live)))
      .map((c) => {
        const mapped = this.mapRawChannel(c, 'search', c.type === 'radio' ? 'radio' : 'tv');
        this.indexChannelForSiblings(mapped.id, mapped.name);
        mapped.name = contentOverridesStore.getChannelName(mapped.id, mapped.name);
        return maskChannelForClient(mapped, hideUrls);
      });

    return [...matchingCustom, ...upstream];
  }

  async getChannelStreams(
    channelId: string,
    type: BroadcastKind = 'tv',
    fgCode = DEFAULT_FG_CODE,
    language: 'ar' | 'en' = 'ar',
    forceRefresh = false
  ): Promise<{ channel: BroadcastChannel; sources: StreamSource[]; updatedAt: string }> {
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG_CODE;
    const hideUrls = controlPanelStore.getConfig().hideStreamUrls;
    const cacheKey = `${cleanCode}:${channelId}`;
    const cached = this.streamsCache.get(cacheKey);

    if (channelId.startsWith('custom_')) {
      const customCh = contentOverridesStore
        .getOverrides()
        .customChannels.find((c) => c.id === channelId);
      const customSources = contentOverridesStore.applyServerOverrides(channelId, [], hideUrls);
      const channelObj: BroadcastChannel = {
        id: channelId,
        name: customCh ? contentOverridesStore.getChannelName(channelId, customCh.name) : channelId,
        topicId: customCh?.topicId || 'hot_now',
        type: customCh?.type || type,
        logoUrl: customCh?.logoUrl || '',
        rawUrl: '',
        agent: '',
        backupRaw: '',
        sources: customSources,
      };
      return {
        channel: channelObj,
        sources: customSources,
        updatedAt: new Date().toISOString(),
      };
    }

    // Return fresh cached verified servers immediately for instant channel switching
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < STREAMS_TTL_MS) {
      const hasWorking = cached.value.some(
        (s) => s.status === 'verified' || s.status === 'embed'
      );
      if (hasWorking) {
        const cachedUnblocked = cached.value.filter(
          (s) => !contentOverridesStore.isUrlBlocked(s.url) && !contentOverridesStore.isUrlBlocked(s.proxiedUrl)
        );
        const maskedCached = cachedUnblocked.map((s) => maskSourceForClient(s, hideUrls));
        const regEntry = streamRegistryService.getEntry(channelId);
        const mergedForClient = regEntry && regEntry.sources.length >= maskedCached.length
          ? regEntry.sources
          : maskedCached;
        const finalCached = contentOverridesStore.applyServerOverrides(
          channelId,
          mergedForClient,
          hideUrls
        );
        if (finalCached.length > 0) {
          const cachedMeta = this.findCachedChannelById(channelId);
          const channelObj: BroadcastChannel = {
            id: channelId,
            name: contentOverridesStore.getChannelName(channelId, cachedMeta?.name || channelId),
            topicId: cachedMeta?.topicId || '',
            type: cachedMeta?.type || type,
            logoUrl: cachedMeta?.logoUrl || '',
            rawUrl: '',
            agent: '',
            backupRaw: '',
            sources: finalCached,
          };
          return {
            channel: channelObj,
            sources: finalCached,
            updatedAt: new Date(cached.fetchedAt).toISOString(),
          };
        }
      }
    }

    await this.ensureActivated(cleanCode);

    let res: {
      result: number;
      live?: {
        type?: string;
        id_live?: string;
        name?: string;
        url?: string;
        agent?: string;
        backup?: string;
        img_url?: string;
        id_topic?: string;
      } | null;
    } = { result: -1, live: null };

    try {
      res = await this.postLiveWithRetry(
        'getLiveAllStreamsById',
        () => ({
          ...this.createPayload(cleanCode, language),
          id: channelId,
        }),
        forceRefresh
      );
    } catch {
      res = { result: -1, live: null };
    }

    if (!res.live) {
      const fallbackRaw = cached?.value || streamRegistryService.getEntry(channelId)?.sources || [];
      if (fallbackRaw.length > 0 || (contentOverridesStore.getOverrides().customServers[channelId] || []).length > 0) {
        const unblocked = fallbackRaw.filter(
          (s) => !contentOverridesStore.isUrlBlocked(s.url) && !contentOverridesStore.isUrlBlocked(s.proxiedUrl)
        );
        const maskedFallback = unblocked.map((s) => maskSourceForClient(s, hideUrls));
        const finalFallback = contentOverridesStore.applyServerOverrides(channelId, maskedFallback, hideUrls);
        return {
          channel: {
            id: channelId,
            name: contentOverridesStore.getChannelName(channelId, channelId),
            topicId: '',
            type,
            logoUrl: '',
            rawUrl: '',
            agent: '',
            backupRaw: '',
            sources: finalFallback,
          },
          sources: finalFallback,
          updatedAt: cached ? new Date(cached.fetchedAt).toISOString() : new Date().toISOString(),
        };
      }
      throw new Error('لم يتم العثور على روابط بث لهذه القناة');
    }

    const mapped = res.live
      ? this.mapRawChannel(res.live, res.live.id_topic || '', type)
      : this.findCachedChannelById(channelId) || {
          id: channelId,
          name: this.channelNamesById.get(channelId) || channelId,
          topicId: '',
          type,
          logoUrl: '',
          rawUrl: '',
          agent: '',
          backupRaw: '',
          sources: [] as StreamSource[],
        };
    if (mapped.name) {
      this.indexChannelForSiblings(mapped.id, mapped.name);
    }
    const rawDisplayName = mapped.name;
    mapped.name = contentOverridesStore.getChannelName(mapped.id, mapped.name);

    const redirectExtras = await this.tryResolveRedirectEntries(
      channelId,
      mapped.rawUrl,
      mapped.agent,
      mapped.backupRaw,
      mapped.type,
      cleanCode,
      language
    );

    const cachedTopicChannel = this.findCachedChannelById(channelId);
    const topicExtraSources = cachedTopicChannel ? cachedTopicChannel.sources : [];

    // Collect primary channel candidates first
    const allCandidates: StreamSource[] = [];
    const seenKeys = new Set<string>();
    const addCandidate = (s: StreamSource) => {
      if (contentOverridesStore.isUrlBlocked(s.url)) return;
      const key = buildSourceDedupeKey(s);
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        allCandidates.push(s);
      }
    };
    for (const s of [...redirectExtras, ...mapped.sources, ...topicExtraSources]) {
      addCandidate(s);
    }

    // Automatically discover & merge sibling/alias mirror channels (e.g. Alkass 1 <-> Alkass One / SHOOF,
    // Bein S. 9 <-> beIN Sports 9, Bein S. En 1 <-> beIN Sports English 1, ON Sport, Shahid Sports, SSC)
    if (mapped.type !== 'radio' && rawDisplayName) {
      const siblingIds = await this.discoverSiblingChannelIds(
        channelId,
        rawDisplayName,
        cleanCode,
        language,
        allCandidates.length < 2 || forceRefresh
      );
      if (siblingIds.length > 0) {
        const siblingRawResults = await Promise.allSettled(
          siblingIds.map((sibId) => this.fetchRawChannelById(sibId, cleanCode, language, false))
        );
        for (const sr of siblingRawResults) {
          if (sr.status !== 'fulfilled' || !sr.value) continue;
          const sibMapped = this.mapRawChannel(sr.value, sr.value.id_topic || '', type);
          this.indexChannelForSiblings(sibMapped.id, sibMapped.name);
          for (const s of sibMapped.sources) {
            addCandidate(s);
          }
        }
      }
    }

    const headToProbe = allCandidates.slice(0, 40);
    const tailRest = allCandidates.slice(40).map((s) => ({
      ...s,
      status: s.format === 'iframe' ? ('embed' as const) : ('backup' as const),
    }));
    const probedHeadNested = await Promise.all(
      headToProbe.map((src) => resolveAndProbeSource(src))
    );
    const probedRaw = [...probedHeadNested.flat(), ...tailRest];

    const probed: StreamSource[] = [];
    const seenProbedUrls = new Set<string>();
    for (const item of probedRaw) {
      if (contentOverridesStore.isUrlBlocked(item.url)) continue;
      const k = `${item.url}::${item.format}`;
      if (!seenProbedUrls.has(k)) {
        seenProbedUrls.add(k);
        probed.push(item);
      }
    }

    // Second-chance deep mirror rescue: if STILL 0 verified sources after probing, force a fresh searchLife mirror lookup
    const initialVerifiedCount = probed.filter((s) => s.status === 'verified').length;
    if (initialVerifiedCount === 0 && mapped.type !== 'radio' && rawDisplayName) {
      const rescueIds = await this.discoverSiblingChannelIds(
        channelId,
        rawDisplayName,
        cleanCode,
        language,
        true
      );
      const rescueRaw = await Promise.allSettled(
        rescueIds.map((sibId) => this.fetchRawChannelById(sibId, cleanCode, language, true))
      );
      const rescueCandidates: StreamSource[] = [];
      for (const sr of rescueRaw) {
        if (sr.status !== 'fulfilled' || !sr.value) continue;
        const sibMapped = this.mapRawChannel(sr.value, sr.value.id_topic || '', type);
        for (const s of sibMapped.sources) {
          const k = `${s.url}::${s.format}`;
          if (!contentOverridesStore.isUrlBlocked(s.url) && !seenProbedUrls.has(k)) {
            seenProbedUrls.add(k);
            rescueCandidates.push(s);
          }
        }
      }
      if (rescueCandidates.length > 0) {
        const rescueProbed = (
          await Promise.all(rescueCandidates.slice(0, 12).map((src) => resolveAndProbeSource(src)))
        ).flat();
        for (const item of rescueProbed) {
          probed.push(item);
        }
      }
    }

    const rankScore = (s: StreamSource): number => {
      let score = 0;
      if (s.status === 'verified') {
        const latencyPenalty = Math.min(420, Math.round((s.latencyMs ?? 500) / 5));
        score += 1400 - latencyPenalty;
        const heightNum = s.resolution
          ? Number.parseInt(s.resolution.split('x')[1] || '0', 10)
          : 0;
        if (heightNum >= 2000 || s.tag === '4K') score += 90;
        else if (heightNum >= 1000 || s.tag === 'FHD') score += 72;
        else if (heightNum >= 680 || s.tag === 'HD') score += 50;
        else if (heightNum >= 440 || s.tag === 'SD') score += 20;
        if (s.variantCount && s.variantCount >= 2) score += Math.min(45, s.variantCount * 15);
        if (s.bitrateKbps && s.bitrateKbps >= 3500) score += 28;
        else if (s.bitrateKbps && s.bitrateKbps >= 1800) score += 16;
      } else if (s.status === 'embed') {
        score += 360;
      } else if (s.status === 'backup') {
        score += s.format === 'hls' ? 140 : s.format === 'dash' ? 120 : 40;
      }

      if (s.format === 'hls') score += 35;
      else if (s.format === 'audio') score += 30;
      else if (s.format === 'dash') score += 24;
      else if (s.format === 'iframe') score += 10;
      if (!s.acceptSSL) score += 8;
      if (s.url.startsWith('https://')) score += 4;
      return score;
    };

    const sorted = probed
      .sort((a, b) => rankScore(b) - rankScore(a))
      .map((s, idx) => ({
        ...s,
        label: `سيرفر ${idx + 1} · ${s.tag || s.label}`,
      }));

    this.streamsCache.set(cacheKey, { value: sorted, fetchedAt: Date.now() });
    this.lastSyncedAt = new Date().toISOString();

    const maskedSourcesRaw = sorted.map((s) => maskSourceForClient(s, hideUrls));
    const { entry: registryEntry } = streamRegistryService.recordSnapshot(
      channelId,
      'channel',
      mapped.name || channelId,
      maskedSourcesRaw
    );
    const finalSources = contentOverridesStore.applyServerOverrides(
      channelId,
      registryEntry.sources,
      hideUrls
    );
    const maskedChannel = maskChannelForClient({ ...mapped, sources: sorted }, hideUrls);
    maskedChannel.sources = finalSources;

    return {
      channel: maskedChannel,
      sources: finalSources,
      updatedAt: this.lastSyncedAt,
    };
  }

  private findCachedChannelById(channelId: string): BroadcastChannel | null {
    for (const entry of this.channelsCache.values()) {
      const hit = entry.value.find((ch) => ch.id === channelId);
      if (hit) return hit;
    }
    return null;
  }

  getCachedTopicIds(fgCode?: string): string[] {
    const targetFg = (fgCode || controlPanelStore.getConfig().fgCode || DEFAULT_FG_CODE).trim();
    const cached = this.topicsCache.get(`${targetFg}:tv:ar`)?.value || [];
    if (cached.length > 0) return cached.map((t) => t.id);
    return [...PRIORITY_LIVE_TOPICS];
  }

  getPriorityTopicIds(fgCode?: string): string[] {
    const allIds = this.getCachedTopicIds(fgCode);
    const presentPriority = PRIORITY_LIVE_TOPICS.filter((id) => allIds.includes(id));
    return presentPriority.length > 0 ? presentPriority : [...PRIORITY_LIVE_TOPICS];
  }

  getCachedStreamsForAdmin(channelId: string): StreamSource[] {
    const cleanId = channelId.trim();
    const cfgFg = controlPanelStore.getConfig().fgCode;
    const cached = this.streamsCache.get(`${cfgFg}:${cleanId}`)?.value;
    if (cached && cached.length > 0) return cached;
    return streamRegistryService.getEntry(cleanId)?.sources || [];
  }

  getCachedChannelsSummary(): BroadcastChannel[] {
    const seen = new Set<string>();
    const out: BroadcastChannel[] = [];
    const hideUrls = controlPanelStore.getConfig().hideStreamUrls;
    for (const c of contentOverridesStore.getOverrides().customChannels) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      out.push({
        id: c.id,
        name: contentOverridesStore.getChannelName(c.id, c.name),
        topicId: c.topicId,
        type: c.type,
        logoUrl: c.logoUrl,
        rawUrl: '',
        agent: '',
        backupRaw: '',
        sources: [],
      });
    }
    for (const entry of this.channelsCache.values()) {
      for (const ch of entry.value) {
        if (seen.has(ch.id)) continue;
        seen.add(ch.id);
        out.push(
          maskChannelForClient(
            { ...ch, name: contentOverridesStore.getChannelName(ch.id, ch.name) },
            hideUrls
          )
        );
      }
    }
    return out;
  }

  async getStatus(fgCode = DEFAULT_FG_CODE, vodTopicsCount = 0): Promise<SyncStatus> {
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG_CODE;
    const endpoints = await this.ensureSettings();
    const tvTopics = this.topicsCache.get(`${cleanCode}:tv:ar`)?.value.length ?? 0;
    const radioTopics = this.topicsCache.get(`${cleanCode}:radio:ar`)?.value.length ?? 0;
    const cfg = controlPanelStore.getConfig();
    return {
      fgCode: cleanCode,
      activated: this.activatedCodes.has(cleanCode),
      termsBypassed: true,
      liveServerUrl: endpoints.liveUrl,
      tvTopicsCount: tvTopics,
      radioTopicsCount: radioTopics,
      vodTopicsCount,
      lastSyncedAt: this.lastSyncedAt,
      syncIntervalSeconds: cfg.syncIntervalSeconds,
      settingsAgeSeconds: endpoints.fetchedAt
        ? Math.max(0, Math.floor((Date.now() - endpoints.fetchedAt) / 1000))
        : 0,
    };
  }

  clearCaches(): void {
    this.topicsCache.clear();
    this.channelsCache.clear();
    this.streamsCache.clear();
    this.endpoints.fetchedAt = 0;
    this.redirectServiceDownUntil = 0;
  }
}

export const dramaLiveService = new DramaLiveService();
export const DEFAULT_FG = DEFAULT_FG_CODE;
