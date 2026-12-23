export type BroadcastKind = 'tv' | 'radio';

export type QualityPreset = 'auto' | 'high' | 'medium' | 'low';

export interface BroadcastTopic {
  id: string;
  name: string;
  iconUrl: string;
}

export interface StreamClearKey {
  kidHex: string;
  keyHex: string;
}

export interface StreamSource {
  id: string;
  label: string;
  tag?: string;
  format: 'hls' | 'dash' | 'audio' | 'iframe' | 'direct';
  url: string;
  proxiedUrl: string;
  headers: Record<string, string>;
  acceptSSL: boolean;
  clearKey?: StreamClearKey;
  isPrimary?: boolean;
  status?: 'verified' | 'embed' | 'backup';
  latencyMs?: number;
  officialPlayerUrl?: string;
  streamHidden?: boolean;
  engine?: 'official' | 'native' | 'shaka' | 'iframe' | 'audio';
  qualityTier?: '4k' | 'fhd' | 'hd' | 'sd' | 'low' | 'auto';
  healthScore?: number;
  speedScore?: number;
  resolution?: string;
  bitrateKbps?: number;
  variantCount?: number;
  verifiedAt?: string;
}

export interface BroadcastChannel {
  id: string;
  name: string;
  topicId: string;
  type: BroadcastKind;
  logoUrl: string;
  rawUrl: string;
  agent: string;
  backupRaw: string;
  sources: StreamSource[];
}

export interface ChannelStreamsPayload {
  channel: BroadcastChannel;
  sources: StreamSource[];
  updatedAt: string;
}

export interface SyncStatus {
  fgCode: string;
  activated: boolean;
  termsBypassed: boolean;
  liveServerUrl: string;
  tvTopicsCount: number;
  radioTopicsCount: number;
  vodTopicsCount: number;
  lastSyncedAt: string;
  syncIntervalSeconds: number;
  settingsAgeSeconds: number;
}

export interface VodTopic {
  id: string;
  name: string;
  iconUrl: string;
  categoryKind: 'series' | 'movies' | 'special';
}

export interface VodItem {
  id: string;
  name: string;
  imageUrl: string;
  isSeries: boolean;
  topicId: string;
}

export interface VodEpisode {
  id: string;
  name: string;
  parentId: string;
  displayTitle: string;
  seasonNumber?: number;
  episodeNumber?: number;
}

export interface VodStreamsPayload {
  itemId: string;
  sources: StreamSource[];
  updatedAt: string;
}

export interface SportMatch {
  id: string;
  title: string;
  league: string;
  time: string;
  status: string;
  homeTeam: string;
  awayTeam: string;
  homeLogo: string;
  awayLogo: string;
  channelId?: string;
}

export interface AndroidAppConfig {
  appName: string;
  packageId: string;
  serverBaseUrl: string;
  autoSyncOnLaunch: boolean;
  tvRemoteDpad: boolean;
  wakeLockOnPlay: boolean;
  autoFullscreenLandscape: boolean;
  syncVersion: number;
}

export interface ControlPanelConfig {
  fgCode: string;
  autoSyncEnabled: boolean;
  syncIntervalSeconds: number;
  defaultQuality: QualityPreset;
  hideStreamUrls: boolean;
  antiFreezeEnabled: boolean;
  vodEnabled: boolean;
  androidApp: AndroidAppConfig;
  updatedAt: string;
}

export interface AndroidRemoteManifest {
  version: number;
  updatedAt: string;
  fgCode: string;
  termsBypassed: boolean;
  autoSyncEnabled: boolean;
  syncIntervalSeconds: number;
  defaultQuality: QualityPreset;
  hideStreamUrls: boolean;
  antiFreezeEnabled: boolean;
  vodEnabled: boolean;
  androidApp: AndroidAppConfig;
  endpoints: {
    topics: string;
    channels: string;
    channelStreams: string;
    vodTopics: string;
    vodPage: string;
    vodEpisodes: string;
    vodStreams: string;
    sync: string;
  };
}

export interface HeroSlide {
  id: string;
  title: string;
  subtitle: string;
  imageUrl: string;
  targetType: 'channel' | 'series' | 'movie';
  topicId?: string;
  channel?: BroadcastChannel;
  vodItem?: VodItem;
}

export interface HomeFeedPayload {
  heroSlides: HeroSlide[];
  featuredChannels: BroadcastChannel[];
  latestSeries: VodItem[];
  latestMovies: VodItem[];
  seriesTopics: VodTopic[];
  movieTopics: VodTopic[];
  sportMatches: SportMatch[];
  tvTopicsCount: number;
  updatedAt: string;
}

export interface UnifiedSearchPayload {
  query: string;
  channels: BroadcastChannel[];
  series: VodItem[];
  movies: VodItem[];
  updatedAt: string;
}

export interface CatalogSyncSnapshot {
  updatedAt: string;
  fgCode: string;
  channelsCount: number;
  featuredChannelsCount: number;
  seriesCount: number;
  moviesCount: number;
  tvTopicsCount: number;
  vodTopicsCount: number;
  isSyncing: boolean;
  lastError?: string;
}

