import type { BroadcastChannel, QualityPreset, StreamSource } from '../../types/broadcast';

export type QualityTier = 'all' | '4k' | 'fhd' | 'hd' | 'sd' | 'low';

export interface AdaptiveManifestLevel {
  /** Index inside hls.levels or Shaka track id */
  id: number;
  height: number;
  width?: number;
  bitrateKbps?: number;
  fps?: number;
  label: string;
  tier: Exclude<QualityTier, 'all'>;
}

export interface RankedServerEntry {
  source: StreamSource;
  originalIndex: number;
  displayNumber: number;
  tier: Exclude<QualityTier, 'all'> | 'auto';
  isVerified: boolean;
  isEmbed: boolean;
  isFailed: boolean;
  rankScore: number;
}

export interface QualityTierSummary {
  tier: QualityTier;
  label: string;
  subLabel: string;
  serverCount: number;
  verifiedCount: number;
  inActiveManifest: boolean;
  available: boolean;
}

export interface LiveTelemetry {
  bandwidthMbps: number;
  bitrateKbps: number;
  resolutionWidth: number;
  resolutionHeight: number;
  fps: number;
  bufferAheadSec: number;
  latencyMs: number;
  stalled: boolean;
  engineLabel: 'HLS ABR' | 'DASH ABR' | 'MP4' | 'Audio' | 'Embed' | '—';
}

export interface AdaptivePlayerProps {
  channel: BroadcastChannel | null;
  customTitle?: string;
  customSubtitle?: string;
  isLiveStream?: boolean;
  sources: StreamSource[];
  activeSourceIndex: number;
  loadingStreams: boolean;
  isFavorite?: boolean;
  defaultQuality?: QualityPreset;
  antiFreezeEnabled?: boolean;
  dockChannels?: BroadcastChannel[];
  hasPrevChannel?: boolean;
  hasNextChannel?: boolean;
  onPrevChannel?: () => void;
  onNextChannel?: () => void;
  onSelectChannel?: (channel: BroadcastChannel) => void;
  onSelectSource: (index: number) => void;
  onRefreshStreams: () => void;
  onSilentRefreshStreams?: () => Promise<boolean> | void;
  onToggleFavorite?: (channelId: string) => void;
}
