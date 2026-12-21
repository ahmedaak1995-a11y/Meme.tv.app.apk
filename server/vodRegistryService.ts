import fs from 'node:fs';
import path from 'node:path';
import type { StreamSource, VodEpisode } from '../src/types/broadcast.ts';

const REGISTRY_DIR = path.resolve(process.cwd(), 'data');
const VOD_REGISTRY_PATH = path.join(REGISTRY_DIR, 'vod-episodes-registry.json');

export interface StoredShowEntry {
  id: string;
  name: string;
  isSeries: boolean;
  topicId: string;
  episodesCount: number;
  episodes: VodEpisode[];
  updatedAt: string;
}

export interface StoredVodStreamsEntry {
  id: string;
  parentShowId?: string;
  hostTags: string[];
  serversCount: number;
  workingCount: number;
  sources: StreamSource[];
  updatedAt: string;
}

interface StoredVodRegistryFile {
  version: number;
  updatedAt: string;
  shows: Record<string, StoredShowEntry>;
  streams: Record<string, StoredVodStreamsEntry>;
}

class VodRegistryService {
  private shows = new Map<string, StoredShowEntry>();
  private streams = new Map<string, StoredVodStreamsEntry>();
  private updatedAt = '';
  private dirty = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.loadFromDisk();
  }

  loadFromDisk(): void {
    try {
      if (!fs.existsSync(VOD_REGISTRY_PATH)) return;
      const raw = fs.readFileSync(VOD_REGISTRY_PATH, 'utf8');
      const parsed = JSON.parse(raw) as StoredVodRegistryFile;
      if (!parsed || typeof parsed !== 'object') return;
      this.shows.clear();
      this.streams.clear();
      if (parsed.shows && typeof parsed.shows === 'object') {
        for (const [k, v] of Object.entries(parsed.shows)) {
          if (v && Array.isArray(v.episodes)) {
            this.shows.set(k, v);
          }
        }
      }
      if (parsed.streams && typeof parsed.streams === 'object') {
        for (const [k, v] of Object.entries(parsed.streams)) {
          if (v && Array.isArray(v.sources)) {
            this.streams.set(k, v);
          }
        }
      }
      this.updatedAt = parsed.updatedAt || '';
    } catch {
      // Ignore corrupt file and rebuild automatically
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
      if (!fs.existsSync(REGISTRY_DIR)) {
        fs.mkdirSync(REGISTRY_DIR, { recursive: true });
      }
      const showsObj: Record<string, StoredShowEntry> = {};
      for (const [k, v] of this.shows.entries()) {
        showsObj[k] = v;
      }
      const streamsObj: Record<string, StoredVodStreamsEntry> = {};
      for (const [k, v] of this.streams.entries()) {
        streamsObj[k] = v;
      }
      const payload: StoredVodRegistryFile = {
        version: 1,
        updatedAt: this.updatedAt || new Date().toISOString(),
        shows: showsObj,
        streams: streamsObj,
      };
      const tmpPath = `${VOD_REGISTRY_PATH}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmpPath, VOD_REGISTRY_PATH);
      this.dirty = false;
    } catch {
      // Non-fatal on read-only fs
    }
  }

  upsertShow(show: Omit<StoredShowEntry, 'updatedAt' | 'episodesCount'>): void {
    const nowIso = new Date().toISOString();
    this.shows.set(show.id, {
      ...show,
      episodesCount: show.episodes.length,
      updatedAt: nowIso,
    });
    this.updatedAt = nowIso;
    this.dirty = true;
    this.scheduleSave();
  }

  upsertStreams(id: string, sources: StreamSource[], parentShowId?: string): void {
    const nowIso = new Date().toISOString();
    const hostTags = Array.from(
      new Set(sources.map((s) => (s.tag || s.format).toUpperCase()).filter(Boolean))
    );
    const workingCount = sources.filter(
      (s) => s.status === 'verified' || s.status === 'embed'
    ).length;

    this.streams.set(id, {
      id,
      parentShowId,
      hostTags,
      serversCount: sources.length,
      workingCount,
      sources,
      updatedAt: nowIso,
    });
    this.updatedAt = nowIso;
    this.dirty = true;
    this.scheduleSave();
  }

  getShow(showId: string): StoredShowEntry | null {
    return this.shows.get(showId) || null;
  }

  getStreams(id: string): StoredVodStreamsEntry | null {
    return this.streams.get(id) || null;
  }

  getStats(): {
    totalShows: number;
    totalEpisodes: number;
    totalStreamEntries: number;
    totalServers: number;
    workingServers: number;
    hostBreakdown: Record<string, number>;
    updatedAt: string;
  } {
    let totalEpisodes = 0;
    for (const s of this.shows.values()) {
      totalEpisodes += s.episodes.length;
    }

    let totalServers = 0;
    let workingServers = 0;
    const hostBreakdown: Record<string, number> = {};
    for (const st of this.streams.values()) {
      totalServers += st.sources.length;
      workingServers += st.workingCount;
      for (const src of st.sources) {
        const key = (src.tag || src.format || 'VOD').toUpperCase();
        hostBreakdown[key] = (hostBreakdown[key] || 0) + 1;
      }
    }

    return {
      totalShows: this.shows.size,
      totalEpisodes,
      totalStreamEntries: this.streams.size,
      totalServers,
      workingServers,
      hostBreakdown,
      updatedAt: this.updatedAt,
    };
  }

  getAllShowsSummary(): Array<{
    id: string;
    name: string;
    isSeries: boolean;
    topicId: string;
    episodesCount: number;
    updatedAt: string;
  }> {
    return Array.from(this.shows.values())
      .map((s) => ({
        id: s.id,
        name: s.name,
        isSeries: s.isSeries,
        topicId: s.topicId,
        episodesCount: s.episodesCount,
        updatedAt: s.updatedAt,
      }))
      .sort((a, b) => b.episodesCount - a.episodesCount);
  }

  reloadFromDisk(): ReturnType<VodRegistryService['getStats']> {
    this.loadFromDisk();
    return this.getStats();
  }
}

export const vodRegistryService = new VodRegistryService();
