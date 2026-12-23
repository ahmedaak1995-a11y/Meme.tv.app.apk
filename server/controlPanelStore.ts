import fs from 'node:fs';
import path from 'node:path';
import type {
  AndroidRemoteManifest,
  ControlPanelConfig,
  QualityPreset,
} from '../src/types/broadcast.ts';

const DEFAULT_FG = (process.env.DEFAULT_FG_CODE || '232425').trim() || '232425';
const DATA_DIR = path.resolve(process.cwd(), 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'control-panel.json');

function createDefaultConfig(): ControlPanelConfig {
  return {
    fgCode: DEFAULT_FG,
    autoSyncEnabled: true,
    syncIntervalSeconds: 60,
    defaultQuality: 'auto',
    hideStreamUrls: true,
    antiFreezeEnabled: true,
    vodEnabled: true,
    androidApp: {
      appName: 'ايلين EILEEN',
      packageId: 'com.dramalive.tv',
      serverBaseUrl: '',
      autoSyncOnLaunch: true,
      tvRemoteDpad: true,
      wakeLockOnPlay: true,
      autoFullscreenLandscape: true,
      syncVersion: 1,
    },
    updatedAt: new Date().toISOString(),
  };
}

function sanitizeQuality(value: unknown): QualityPreset {
  if (value === 'high' || value === 'medium' || value === 'low' || value === 'auto') {
    return value;
  }
  return 'auto';
}

function sanitizeFgCode(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  return cleaned || fallback;
}

class ControlPanelStore {
  private config: ControlPanelConfig;

  constructor() {
    this.config = this.loadFromDisk();
  }

  private loadFromDisk(): ControlPanelConfig {
    const defaults = createDefaultConfig();
    try {
      if (!fs.existsSync(CONFIG_FILE)) {
        return defaults;
      }
      const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<ControlPanelConfig>;
      return {
        ...defaults,
        ...parsed,
        fgCode: sanitizeFgCode(parsed.fgCode, defaults.fgCode),
        defaultQuality: sanitizeQuality(parsed.defaultQuality),
        syncIntervalSeconds:
          typeof parsed.syncIntervalSeconds === 'number'
            ? Math.min(600, Math.max(20, Math.round(parsed.syncIntervalSeconds)))
            : defaults.syncIntervalSeconds,
        androidApp: {
          ...defaults.androidApp,
          ...(parsed.androidApp || {}),
        },
      };
    } catch {
      return defaults;
    }
  }

  private saveToDisk(): void {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(this.config, null, 2), 'utf8');
    } catch {
      // Keep running seamlessly in memory if filesystem is read-only
    }
  }

  getConfig(): ControlPanelConfig {
    return this.config;
  }

  updateConfig(patch: Partial<ControlPanelConfig>): ControlPanelConfig {
    const nextAndroid = {
      ...this.config.androidApp,
      ...(patch.androidApp || {}),
    };

    if (typeof nextAndroid.appName === 'string') {
      nextAndroid.appName = nextAndroid.appName.trim().slice(0, 64) || 'ايلين EILEEN';
    }
    if (typeof nextAndroid.packageId === 'string') {
      nextAndroid.packageId =
        nextAndroid.packageId.replace(/[^a-zA-Z0-9_.]/g, '').slice(0, 80) || 'com.dramalive.tv';
    }
    if (typeof nextAndroid.serverBaseUrl === 'string') {
      nextAndroid.serverBaseUrl = nextAndroid.serverBaseUrl.trim().slice(0, 240);
    }

    nextAndroid.syncVersion = (this.config.androidApp.syncVersion || 1) + 1;

    this.config = {
      ...this.config,
      fgCode:
        patch.fgCode !== undefined
          ? sanitizeFgCode(patch.fgCode, this.config.fgCode)
          : this.config.fgCode,
      autoSyncEnabled:
        typeof patch.autoSyncEnabled === 'boolean'
          ? patch.autoSyncEnabled
          : this.config.autoSyncEnabled,
      syncIntervalSeconds:
        typeof patch.syncIntervalSeconds === 'number'
          ? Math.min(600, Math.max(20, Math.round(patch.syncIntervalSeconds)))
          : this.config.syncIntervalSeconds,
      defaultQuality:
        patch.defaultQuality !== undefined
          ? sanitizeQuality(patch.defaultQuality)
          : this.config.defaultQuality,
      hideStreamUrls:
        typeof patch.hideStreamUrls === 'boolean'
          ? patch.hideStreamUrls
          : this.config.hideStreamUrls,
      antiFreezeEnabled:
        typeof patch.antiFreezeEnabled === 'boolean'
          ? patch.antiFreezeEnabled
          : this.config.antiFreezeEnabled,
      vodEnabled:
        typeof patch.vodEnabled === 'boolean' ? patch.vodEnabled : this.config.vodEnabled,
      androidApp: nextAndroid,
      updatedAt: new Date().toISOString(),
    };

    this.saveToDisk();
    return this.config;
  }

  buildAndroidManifest(baseOrigin: string): AndroidRemoteManifest {
    const cfg = this.config;
    const effectiveBase = (cfg.androidApp.serverBaseUrl || baseOrigin).replace(/\/+$/, '');
    return {
      version: cfg.androidApp.syncVersion,
      updatedAt: cfg.updatedAt,
      fgCode: cfg.fgCode,
      termsBypassed: true,
      autoSyncEnabled: cfg.autoSyncEnabled,
      syncIntervalSeconds: cfg.syncIntervalSeconds,
      defaultQuality: cfg.defaultQuality,
      hideStreamUrls: cfg.hideStreamUrls,
      antiFreezeEnabled: cfg.antiFreezeEnabled,
      vodEnabled: cfg.vodEnabled,
      androidApp: {
        ...cfg.androidApp,
        serverBaseUrl: effectiveBase,
      },
      endpoints: {
        topics: `${effectiveBase}/api/topics`,
        channels: `${effectiveBase}/api/channels`,
        channelStreams: `${effectiveBase}/api/channel/{id}/streams`,
        vodTopics: `${effectiveBase}/api/vod/topics`,
        vodPage: `${effectiveBase}/api/vod/items`,
        vodEpisodes: `${effectiveBase}/api/vod/episodes`,
        vodStreams: `${effectiveBase}/api/vod/streams`,
        sync: `${effectiveBase}/api/sync`,
      },
    };
  }
}

export const controlPanelStore = new ControlPanelStore();
