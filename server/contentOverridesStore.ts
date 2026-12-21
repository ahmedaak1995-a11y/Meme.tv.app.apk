import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertSafePublicUrl } from './proxy.ts';
import { streamVault } from './streamVault.ts';
import type { BroadcastChannel, BroadcastKind, StreamSource } from '../src/types/broadcast.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const OVERRIDES_FILE = path.join(DATA_DIR, 'content-overrides.json');

export interface CustomServerOverride {
  id: string;
  label: string;
  tag: string;
  format: StreamSource['format'];
  url: string;
  enabled: boolean;
  replaceOriginalId?: string;
  updatedAt: string;
}

export interface CustomChannelEntry {
  id: string;
  name: string;
  topicId: string;
  type: BroadcastKind;
  logoUrl: string;
  createdAt: string;
}

export interface ContentOverridesState {
  onlyWorkingServers: boolean;
  hiddenChannels: string[];
  deletedChannels: string[];
  hiddenTopics: string[];
  hiddenVodItems: string[];
  deletedVodItems: string[];
  hiddenServerIds: Record<string, string[]>;
  customServers: Record<string, CustomServerOverride[]>;
  channelNameOverrides: Record<string, string>;
  vodTitleOverrides: Record<string, string>;
  customChannels: CustomChannelEntry[];
  blockedHosts: string[];
  updatedAt: string;
}

function createDefaultState(): ContentOverridesState {
  return {
    onlyWorkingServers: true,
    hiddenChannels: [],
    deletedChannels: [],
    hiddenTopics: [],
    hiddenVodItems: [],
    deletedVodItems: [],
    hiddenServerIds: {},
    customServers: {},
    channelNameOverrides: {},
    vodTitleOverrides: {},
    customChannels: [],
    blockedHosts: [],
    updatedAt: new Date().toISOString(),
  };
}

function uniqueStrings(arr: unknown): string[] {
  if (!Array.isArray(arr)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function sanitizeHost(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split(':')[0]
    .replace(/^www\./, '');
  if (!cleaned || cleaned.length > 180 || !/^[a-z0-9.-]+$/.test(cleaned)) {
    return '';
  }
  return cleaned;
}

function normalizeTag(rawTag: unknown, format: StreamSource['format']): string {
  if (typeof rawTag === 'string' && rawTag.trim()) {
    return rawTag.trim().toUpperCase().slice(0, 8);
  }
  switch (format) {
    case 'dash':
      return 'M+';
    case 'iframe':
      return 'WEB';
    case 'audio':
      return 'FM';
    case 'direct':
      return 'MP4';
    default:
      return 'HD';
  }
}

function normalizeFormat(raw: unknown): StreamSource['format'] {
  if (raw === 'hls' || raw === 'dash' || raw === 'audio' || raw === 'iframe' || raw === 'direct') {
    return raw;
  }
  return 'hls';
}

class ContentOverridesStore {
  private state: ContentOverridesState;

  constructor() {
    this.state = this.loadFromDisk();
  }

  private loadFromDisk(): ContentOverridesState {
    const defaults = createDefaultState();
    try {
      if (!fs.existsSync(OVERRIDES_FILE)) return defaults;
      const raw = fs.readFileSync(OVERRIDES_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<ContentOverridesState>;
      if (!parsed || typeof parsed !== 'object') return defaults;

      const hiddenServerIds: Record<string, string[]> = {};
      if (parsed.hiddenServerIds && typeof parsed.hiddenServerIds === 'object') {
        for (const [k, v] of Object.entries(parsed.hiddenServerIds)) {
          const list = uniqueStrings(v);
          if (list.length > 0) hiddenServerIds[k] = list;
        }
      }

      const customServers: Record<string, CustomServerOverride[]> = {};
      if (parsed.customServers && typeof parsed.customServers === 'object') {
        for (const [k, list] of Object.entries(parsed.customServers)) {
          if (!Array.isArray(list)) continue;
          const valid = list.filter(
            (s): s is CustomServerOverride =>
              Boolean(s && typeof s.id === 'string' && typeof s.url === 'string' && s.url.startsWith('http'))
          );
          if (valid.length > 0) customServers[k] = valid;
        }
      }

      const channelNameOverrides: Record<string, string> = {};
      if (parsed.channelNameOverrides && typeof parsed.channelNameOverrides === 'object') {
        for (const [k, v] of Object.entries(parsed.channelNameOverrides)) {
          if (typeof v === 'string' && v.trim()) channelNameOverrides[k] = v.trim().slice(0, 120);
        }
      }

      const vodTitleOverrides: Record<string, string> = {};
      if (parsed.vodTitleOverrides && typeof parsed.vodTitleOverrides === 'object') {
        for (const [k, v] of Object.entries(parsed.vodTitleOverrides)) {
          if (typeof v === 'string' && v.trim()) vodTitleOverrides[k] = v.trim().slice(0, 160);
        }
      }

      const customChannels: CustomChannelEntry[] = Array.isArray(parsed.customChannels)
        ? parsed.customChannels.filter(
            (c): c is CustomChannelEntry =>
              Boolean(c && typeof c.id === 'string' && typeof c.name === 'string' && c.name.trim())
          )
        : [];

      return {
        onlyWorkingServers:
          typeof parsed.onlyWorkingServers === 'boolean' ? parsed.onlyWorkingServers : true,
        hiddenChannels: uniqueStrings(parsed.hiddenChannels),
        deletedChannels: uniqueStrings(parsed.deletedChannels),
        hiddenTopics: uniqueStrings(parsed.hiddenTopics),
        hiddenVodItems: uniqueStrings(parsed.hiddenVodItems),
        deletedVodItems: uniqueStrings(parsed.deletedVodItems),
        hiddenServerIds,
        customServers,
        channelNameOverrides,
        vodTitleOverrides,
        customChannels,
        blockedHosts: uniqueStrings(parsed.blockedHosts).map(sanitizeHost).filter(Boolean),
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : defaults.updatedAt,
      };
    } catch {
      return defaults;
    }
  }

  private saveToDisk(): void {
    try {
      this.state.updatedAt = new Date().toISOString();
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmpPath = `${OVERRIDES_FILE}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmpPath, OVERRIDES_FILE);
    } catch {
      // Keep working in memory if filesystem is read-only
    }
  }

  getOverrides(): ContentOverridesState {
    return this.state;
  }

  getSanitizedOverridesForAdmin(): ContentOverridesState {
    return {
      ...this.state,
      hiddenServerIds: { ...this.state.hiddenServerIds },
      customServers: { ...this.state.customServers },
      channelNameOverrides: { ...this.state.channelNameOverrides },
      vodTitleOverrides: { ...this.state.vodTitleOverrides },
      customChannels: [...this.state.customChannels],
      blockedHosts: [...this.state.blockedHosts],
    };
  }

  isOnlyWorkingServers(): boolean {
    return this.state.onlyWorkingServers;
  }

  setOnlyWorkingServers(enabled: boolean): ContentOverridesState {
    this.state.onlyWorkingServers = Boolean(enabled);
    this.saveToDisk();
    return this.state;
  }

  isTopicHidden(topicId: string): boolean {
    return this.state.hiddenTopics.includes(topicId);
  }

  hideTopic(topicId: string): ContentOverridesState {
    const clean = topicId.trim();
    if (clean && !this.state.hiddenTopics.includes(clean)) {
      this.state.hiddenTopics.push(clean);
      this.saveToDisk();
    }
    return this.state;
  }

  restoreTopic(topicId: string): ContentOverridesState {
    const clean = topicId.trim();
    this.state.hiddenTopics = this.state.hiddenTopics.filter((id) => id !== clean);
    this.saveToDisk();
    return this.state;
  }

  isChannelExcluded(channelId: string): boolean {
    return (
      this.state.hiddenChannels.includes(channelId) ||
      this.state.deletedChannels.includes(channelId)
    );
  }

  getChannelName(channelId: string, originalName: string): string {
    return this.state.channelNameOverrides[channelId] || originalName;
  }

  hideChannel(channelId: string): ContentOverridesState {
    const clean = channelId.trim();
    if (clean && !this.state.hiddenChannels.includes(clean)) {
      this.state.hiddenChannels.push(clean);
      this.saveToDisk();
    }
    return this.state;
  }

  deleteChannel(channelId: string): ContentOverridesState {
    const clean = channelId.trim();
    if (!clean) return this.state;
    // If it was a custom channel, remove it permanently
    const beforeCustom = this.state.customChannels.length;
    this.state.customChannels = this.state.customChannels.filter((c) => c.id !== clean);
    if (this.state.customChannels.length === beforeCustom) {
      if (!this.state.deletedChannels.includes(clean)) {
        this.state.deletedChannels.push(clean);
      }
      this.state.hiddenChannels = this.state.hiddenChannels.filter((id) => id !== clean);
    }
    this.saveToDisk();
    return this.state;
  }

  restoreChannel(channelId: string): ContentOverridesState {
    const clean = channelId.trim();
    this.state.hiddenChannels = this.state.hiddenChannels.filter((id) => id !== clean);
    this.state.deletedChannels = this.state.deletedChannels.filter((id) => id !== clean);
    this.saveToDisk();
    return this.state;
  }

  renameChannel(channelId: string, newName: string): ContentOverridesState {
    const cleanId = channelId.trim();
    const cleanName = newName.trim().slice(0, 120);
    if (!cleanId) return this.state;
    if (!cleanName) {
      delete this.state.channelNameOverrides[cleanId];
    } else {
      this.state.channelNameOverrides[cleanId] = cleanName;
      const custom = this.state.customChannels.find((c) => c.id === cleanId);
      if (custom) custom.name = cleanName;
    }
    this.saveToDisk();
    return this.state;
  }

  async addCustomChannel(params: {
    name: string;
    topicId: string;
    type: BroadcastKind;
    logoUrl?: string;
    initialServerUrl?: string;
    initialServerFormat?: StreamSource['format'];
    initialServerTag?: string;
  }): Promise<CustomChannelEntry> {
    const cleanName = params.name.trim().slice(0, 120);
    const cleanTopic = params.topicId.trim().slice(0, 80) || 'hot_now';
    if (!cleanName) {
      throw new Error('اسم القناة مطلوب');
    }

    let safeLogo = '';
    if (params.logoUrl && params.logoUrl.trim()) {
      const trimmedLogo = params.logoUrl.trim();
      if (trimmedLogo.startsWith('/')) {
        safeLogo = trimmedLogo;
      } else {
        await assertSafePublicUrl(trimmedLogo);
        safeLogo = `/api/logo?url=${encodeURIComponent(trimmedLogo)}`;
      }
    }

    const id = `custom_${crypto.randomBytes(5).toString('hex')}`;
    const entry: CustomChannelEntry = {
      id,
      name: cleanName,
      topicId: cleanTopic,
      type: params.type === 'radio' ? 'radio' : 'tv',
      logoUrl: safeLogo,
      createdAt: new Date().toISOString(),
    };
    this.state.customChannels.push(entry);

    if (params.initialServerUrl && params.initialServerUrl.trim()) {
      await this.addOrReplaceCustomServer({
        itemId: id,
        url: params.initialServerUrl.trim(),
        label: 'سيرفر 1',
        tag: params.initialServerTag,
        format: params.initialServerFormat || (entry.type === 'radio' ? 'audio' : 'hls'),
      });
    } else {
      this.saveToDisk();
    }

    return entry;
  }

  removeCustomChannel(channelId: string): ContentOverridesState {
    const clean = channelId.trim();
    this.state.customChannels = this.state.customChannels.filter((c) => c.id !== clean);
    delete this.state.customServers[clean];
    delete this.state.channelNameOverrides[clean];
    this.saveToDisk();
    return this.state;
  }

  getCustomChannelsForTopic(topicId: string, type: BroadcastKind): BroadcastChannel[] {
    return this.state.customChannels
      .filter((c) => c.type === type && (c.topicId === topicId || topicId === 'all'))
      .filter((c) => !this.isChannelExcluded(c.id))
      .map((c) => ({
        id: c.id,
        name: this.getChannelName(c.id, c.name),
        topicId: c.topicId,
        type: c.type,
        logoUrl: c.logoUrl,
        rawUrl: '',
        agent: '',
        backupRaw: '',
        sources: [],
      }));
  }

  isVodExcluded(itemId: string): boolean {
    return (
      this.state.hiddenVodItems.includes(itemId) ||
      this.state.deletedVodItems.includes(itemId)
    );
  }

  getVodTitle(itemId: string, originalTitle: string): string {
    return this.state.vodTitleOverrides[itemId] || originalTitle;
  }

  hideVod(itemId: string): ContentOverridesState {
    const clean = itemId.trim();
    if (clean && !this.state.hiddenVodItems.includes(clean)) {
      this.state.hiddenVodItems.push(clean);
      this.saveToDisk();
    }
    return this.state;
  }

  deleteVod(itemId: string): ContentOverridesState {
    const clean = itemId.trim();
    if (clean && !this.state.deletedVodItems.includes(clean)) {
      this.state.deletedVodItems.push(clean);
      this.state.hiddenVodItems = this.state.hiddenVodItems.filter((id) => id !== clean);
      this.saveToDisk();
    }
    return this.state;
  }

  restoreVod(itemId: string): ContentOverridesState {
    const clean = itemId.trim();
    this.state.hiddenVodItems = this.state.hiddenVodItems.filter((id) => id !== clean);
    this.state.deletedVodItems = this.state.deletedVodItems.filter((id) => id !== clean);
    this.saveToDisk();
    return this.state;
  }

  renameVod(itemId: string, newTitle: string): ContentOverridesState {
    const cleanId = itemId.trim();
    const cleanTitle = newTitle.trim().slice(0, 160);
    if (!cleanId) return this.state;
    if (!cleanTitle) {
      delete this.state.vodTitleOverrides[cleanId];
    } else {
      this.state.vodTitleOverrides[cleanId] = cleanTitle;
    }
    this.saveToDisk();
    return this.state;
  }

  hideServer(itemId: string, serverId: string): ContentOverridesState {
    const cleanItem = itemId.trim();
    const cleanSrv = serverId.trim();
    if (!cleanItem || !cleanSrv) return this.state;
    const list = this.state.hiddenServerIds[cleanItem] || [];
    if (!list.includes(cleanSrv)) {
      list.push(cleanSrv);
      this.state.hiddenServerIds[cleanItem] = list;
      this.saveToDisk();
    }
    return this.state;
  }

  restoreServer(itemId: string, serverId: string): ContentOverridesState {
    const cleanItem = itemId.trim();
    const cleanSrv = serverId.trim();
    if (!cleanItem || !cleanSrv) return this.state;
    const next = (this.state.hiddenServerIds[cleanItem] || []).filter((id) => id !== cleanSrv);
    if (next.length > 0) {
      this.state.hiddenServerIds[cleanItem] = next;
    } else {
      delete this.state.hiddenServerIds[cleanItem];
    }
    this.saveToDisk();
    return this.state;
  }

  clearHiddenServersForItem(itemId: string): ContentOverridesState {
    delete this.state.hiddenServerIds[itemId.trim()];
    this.saveToDisk();
    return this.state;
  }

  async addOrReplaceCustomServer(params: {
    itemId: string;
    url: string;
    label?: string;
    tag?: string;
    format?: StreamSource['format'];
    replaceOriginalId?: string;
  }): Promise<CustomServerOverride> {
    const cleanItem = params.itemId.trim();
    const rawUrl = params.url.trim();
    if (!cleanItem) throw new Error('معرف القناة أو العمل مطلوب');
    if (!rawUrl) throw new Error('رابط السيرفر مطلوب');

    const safeUrl = await assertSafePublicUrl(rawUrl);
    const format = normalizeFormat(
      params.format ||
        (safeUrl.pathname.toLowerCase().includes('.mpd')
          ? 'dash'
          : safeUrl.pathname.toLowerCase().includes('.m3u8')
            ? 'hls'
            : safeUrl.pathname.toLowerCase().includes('.mp4')
              ? 'direct'
              : 'hls')
    );
    const tag = normalizeTag(params.tag, format);
    const label = (params.label || '').trim().slice(0, 60) || `سيرفر مخصص · ${tag}`;
    const replaceOriginalId = params.replaceOriginalId?.trim() || undefined;

    const list = this.state.customServers[cleanItem] || [];
    const existingIdx = replaceOriginalId
      ? list.findIndex((s) => s.replaceOriginalId === replaceOriginalId || s.id === replaceOriginalId)
      : -1;

    const entry: CustomServerOverride = {
      id: existingIdx >= 0 ? list[existingIdx].id : `custom_srv_${crypto.randomBytes(4).toString('hex')}`,
      label,
      tag,
      format,
      url: safeUrl.toString(),
      enabled: true,
      replaceOriginalId,
      updatedAt: new Date().toISOString(),
    };

    if (existingIdx >= 0) {
      list[existingIdx] = entry;
    } else {
      list.unshift(entry);
    }
    this.state.customServers[cleanItem] = list;

    if (replaceOriginalId && !replaceOriginalId.startsWith('custom_srv_')) {
      const hidden = this.state.hiddenServerIds[cleanItem] || [];
      if (!hidden.includes(replaceOriginalId)) {
        hidden.push(replaceOriginalId);
        this.state.hiddenServerIds[cleanItem] = hidden;
      }
    }

    this.saveToDisk();
    return entry;
  }

  removeCustomServer(itemId: string, serverId: string): ContentOverridesState {
    const cleanItem = itemId.trim();
    const cleanSrv = serverId.trim();
    const list = this.state.customServers[cleanItem] || [];
    const removed = list.find((s) => s.id === cleanSrv);
    const next = list.filter((s) => s.id !== cleanSrv);
    if (next.length > 0) {
      this.state.customServers[cleanItem] = next;
    } else {
      delete this.state.customServers[cleanItem];
    }
    if (removed?.replaceOriginalId) {
      this.restoreServer(cleanItem, removed.replaceOriginalId);
    } else {
      this.saveToDisk();
    }
    return this.state;
  }

  toggleBlockedHost(host: string, block?: boolean): ContentOverridesState {
    const clean = sanitizeHost(host);
    if (!clean) return this.state;
    const exists = this.state.blockedHosts.includes(clean);
    const shouldBlock = typeof block === 'boolean' ? block : !exists;
    if (shouldBlock && !exists) {
      this.state.blockedHosts.push(clean);
    } else if (!shouldBlock && exists) {
      this.state.blockedHosts = this.state.blockedHosts.filter((h) => h !== clean);
    }
    this.saveToDisk();
    return this.state;
  }

  isUrlBlocked(rawUrl: string): boolean {
    if (!rawUrl || this.state.blockedHosts.length === 0) return false;
    try {
      if (!rawUrl.startsWith('http://') && !rawUrl.startsWith('https://')) return false;
      const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
      return this.state.blockedHosts.some((blocked) => host === blocked || host.endsWith(`.${blocked}`));
    } catch {
      return false;
    }
  }

  applyServerOverrides(
    itemId: string,
    rawSources: StreamSource[],
    hideUrls: boolean
  ): StreamSource[] {
    const hiddenSet = new Set(this.state.hiddenServerIds[itemId] || []);
    const customList = (this.state.customServers[itemId] || []).filter((s) => s.enabled);

    const mappedCustom: StreamSource[] = customList.map((s) => {
      const proxiedUrl =
        s.format === 'iframe'
          ? s.url
          : streamVault.buildOpaquePath({
              url: s.url,
              headers: {},
              acceptSSL: true,
              format: s.format,
              extHint:
                s.format === 'dash'
                  ? 'manifest.mpd'
                  : s.format === 'direct'
                    ? 'video.mp4'
                    : s.format === 'audio'
                      ? 'radio.aac'
                      : 'playlist.m3u8',
            });
      return {
        id: s.id,
        label: s.label,
        tag: s.tag,
        format: s.format,
        url: hideUrls && s.format !== 'iframe' ? `stream://${s.id}` : s.url,
        proxiedUrl,
        headers: {},
        acceptSSL: true,
        isPrimary: true,
        status: 'verified',
        latencyMs: 45,
        streamHidden: hideUrls,
        healthScore: 98,
        verifiedAt: s.updatedAt,
      };
    });

    const filteredUpstream = rawSources.filter((src) => {
      if (hiddenSet.has(src.id)) return false;
      if (this.isUrlBlocked(src.url) || this.isUrlBlocked(src.proxiedUrl)) return false;
      return true;
    });

    const merged = [...mappedCustom, ...filteredUpstream];

    if (this.state.onlyWorkingServers && merged.length > 0) {
      const workingOnly = merged.filter((src) => {
        if (src.id.startsWith('custom_srv_')) return true;
        if (src.status === 'verified' || src.status === 'embed') {
          // Keep even if score is slightly degraded, drop only clearly broken ones (< 30)
          return src.healthScore === undefined || src.healthScore >= 30;
        }
        return false;
      });

      if (workingOnly.length > 0) {
        return workingOnly.map((s, idx) => ({
          ...s,
          label: `سيرفر ${idx + 1} · ${s.tag || s.qualityTier?.toUpperCase() || s.format.toUpperCase()}`,
        }));
      }

      // Safety net: if ZERO verified/embed exist at all, keep up to 2 highest-scored backup servers
      // while background healing fetches fresh working links
      const emergencyBackup = [...merged]
        .sort((a, b) => (b.healthScore ?? 0) - (a.healthScore ?? 0))
        .slice(0, 2);
      return emergencyBackup.map((s, idx) => ({
        ...s,
        label: `سيرفر ${idx + 1} · ${s.tag || s.qualityTier?.toUpperCase() || s.format.toUpperCase()}`,
      }));
    }

    return merged.map((s, idx) => ({
      ...s,
      label: `سيرفر ${idx + 1} · ${s.tag || s.qualityTier?.toUpperCase() || s.format.toUpperCase()}`,
    }));
  }

  getSummary(): {
    onlyWorkingServers: boolean;
    hiddenChannelsCount: number;
    deletedChannelsCount: number;
    hiddenTopicsCount: number;
    hiddenVodCount: number;
    deletedVodCount: number;
    customChannelsCount: number;
    customServersCount: number;
    hiddenServersCount: number;
    blockedHostsCount: number;
  } {
    let customServersCount = 0;
    for (const list of Object.values(this.state.customServers)) {
      customServersCount += list.length;
    }
    let hiddenServersCount = 0;
    for (const list of Object.values(this.state.hiddenServerIds)) {
      hiddenServersCount += list.length;
    }
    return {
      onlyWorkingServers: this.state.onlyWorkingServers,
      hiddenChannelsCount: this.state.hiddenChannels.length,
      deletedChannelsCount: this.state.deletedChannels.length,
      hiddenTopicsCount: this.state.hiddenTopics.length,
      hiddenVodCount: this.state.hiddenVodItems.length,
      deletedVodCount: this.state.deletedVodItems.length,
      customChannelsCount: this.state.customChannels.length,
      customServersCount,
      hiddenServersCount,
      blockedHostsCount: this.state.blockedHosts.length,
    };
  }

  clearAllOverrides(): ContentOverridesState {
    this.state = createDefaultState();
    this.saveToDisk();
    return this.state;
  }
}

export const contentOverridesStore = new ContentOverridesStore();
