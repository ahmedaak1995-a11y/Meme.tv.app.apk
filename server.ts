import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { dramaLiveService } from './server/dramaliveService.ts';
import { vodService } from './server/vodService.ts';
import { catalogSyncService } from './server/catalogSyncService.ts';
import { controlPanelStore } from './server/controlPanelStore.ts';
import { streamVault } from './server/streamVault.ts';
import { posterService } from './server/posterService.ts';
import { streamRegistryService, type ClientPlaybackOutcome } from './server/streamRegistryService.ts';
import { vodRegistryService } from './server/vodRegistryService.ts';
import { contentOverridesStore } from './server/contentOverridesStore.ts';
import { appApiKeyStore, type PublicAppKeyMeta } from './server/appApiKeyStore.ts';
import { realtimeHub } from './server/realtimeHub.ts';
import {
  extractBearerToken,
  issueAdminToken,
  requireAdminAuth,
  verifyAdminCredentials,
  verifyAdminToken,
} from './server/adminAuth.ts';
import {
  handleLogoProxy,
  handleOpaqueStreamProxy,
  handleStreamProxy,
} from './server/proxy.ts';
import type { BroadcastKind, ControlPanelConfig } from './src/types/broadcast.ts';

const PORT = 3000;
const isProduction = process.env.NODE_ENV === 'production';

function parseKind(value: unknown): BroadcastKind {
  return value === 'radio' ? 'radio' : 'tv';
}

function parseLang(value: unknown): 'ar' | 'en' {
  return value === 'en' ? 'en' : 'ar';
}

function parseFgCode(value: unknown): string {
  const configured = controlPanelStore.getConfig().fgCode;
  if (typeof value !== 'string') return configured;
  const cleaned = value.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  return cleaned || configured;
}

function resolveRequestOrigin(req: express.Request): string {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000')
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

async function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use(express.json({ limit: '256kb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  app.use('/api', (req, res, next) => {
    if (!req.path.startsWith('/logo')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    next();
  });

  app.post('/api/auth/login', (req, res) => {
    const body = (req.body || {}) as { username?: unknown; password?: unknown };
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!verifyAdminCredentials(username, password)) {
      res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
      return;
    }

    const { token, expiresAt } = issueAdminToken(username);
    res.json({ ok: true, token, expiresAt, username });
  });

  app.get('/api/auth/session', (req, res) => {
    const token = extractBearerToken(req);
    const session = token ? verifyAdminToken(token) : null;
    if (!session) {
      res.status(401).json({ authenticated: false });
      return;
    }
    res.json({ authenticated: true, username: session.sub });
  });

  app.post('/api/auth/logout', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/public-config', (_req, res) => {
    const cfg = controlPanelStore.getConfig();
    res.json({
      config: {
        fgCode: cfg.fgCode,
        autoSyncEnabled: cfg.autoSyncEnabled,
        syncIntervalSeconds: cfg.syncIntervalSeconds,
        defaultQuality: cfg.defaultQuality,
        hideStreamUrls: cfg.hideStreamUrls,
        antiFreezeEnabled: cfg.antiFreezeEnabled,
        vodEnabled: cfg.vodEnabled,
        androidApp: {
          appName: cfg.androidApp.appName,
          packageId: cfg.androidApp.packageId,
          serverBaseUrl: '',
          autoSyncOnLaunch: cfg.androidApp.autoSyncOnLaunch,
          tvRemoteDpad: cfg.androidApp.tvRemoteDpad,
          wakeLockOnPlay: cfg.androidApp.wakeLockOnPlay,
          autoFullscreenLandscape: cfg.androidApp.autoFullscreenLandscape,
          syncVersion: cfg.androidApp.syncVersion,
        },
        updatedAt: cfg.updatedAt,
      },
    });
  });

  app.get('/api/health', (_req, res) => {
    const cfg = controlPanelStore.getConfig();
    res.json({ ok: true, fgCode: cfg.fgCode, termsBypassed: true });
  });

  app.get('/api/status', async (req, res) => {
    try {
      const fgCode = parseFgCode(req.query.fgCode);
      const status = await dramaLiveService.getStatus(
        fgCode,
        vodService.getCachedTopicsCount(fgCode)
      );
      res.json(status);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر الاتصال بخدمة التحديث المباشر',
      });
    }
  });

  app.post('/api/sync', async (req, res) => {
    try {
      const body = (req.body || {}) as { fgCode?: string; force?: boolean; lang?: string };
      const fgCode = parseFgCode(body.fgCode);
      const lang = parseLang(body.lang);
      const force = Boolean(body.force);

      if (force) {
        dramaLiveService.clearCaches();
        vodService.clearCaches();
        catalogSyncService.clearCaches();
      }
      await dramaLiveService.ensureSettings(force);
      await dramaLiveService.ensureActivated(fgCode);
      const [tvTopics, radioTopics, vodTopics] = await Promise.all([
        dramaLiveService.getTopics('tv', fgCode, lang, force),
        dramaLiveService.getTopics('radio', fgCode, lang, force),
        vodService.getTopics(fgCode, lang, force).catch(() => []),
        catalogSyncService.syncCatalog(fgCode, lang, force).catch(() => undefined),
      ]);
      const status = await dramaLiveService.getStatus(fgCode, vodTopics.length);

      res.json({ status, tvTopics, radioTopics, vodTopics });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'فشل مزامنة القنوات المباشرة',
      });
    }
  });

  // Live TV & Radio endpoints
  app.get('/api/topics', async (req, res) => {
    try {
      const type = parseKind(req.query.type);
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';

      const topics = await dramaLiveService.getTopics(type, fgCode, lang, refresh);
      res.json({ topics, fgCode, type, updatedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر جلب باقات القنوات',
      });
    }
  });

  app.get('/api/channels', async (req, res) => {
    try {
      const topic = typeof req.query.topic === 'string' ? req.query.topic.trim() : 'hot_now';
      if (!topic || topic.length > 100) {
        res.status(400).json({ error: 'معرف الباقة غير صالح' });
        return;
      }
      const type = parseKind(req.query.type);
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';

      const channels = await dramaLiveService.getChannelsByTopic(topic, type, fgCode, lang, refresh);
      res.json({ channels, topic, type, updatedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر جلب القنوات المباشرة',
      });
    }
  });

  app.get('/api/search', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (!q) {
        res.json({ channels: [] });
        return;
      }
      if (q.length > 80) {
        res.status(400).json({ error: 'عبارة البحث طويلة جداً' });
        return;
      }
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const channels = await dramaLiveService.searchChannels(q, fgCode, lang);
      res.json({ channels, query: q, updatedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'فشل البحث في القنوات',
      });
    }
  });

  app.get('/api/home', async (req, res) => {
    try {
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';
      const feed = await catalogSyncService.getHomeFeed(fgCode, lang, refresh);
      res.json(feed);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر تحميل الصفحة الرئيسية',
      });
    }
  });

  app.get('/api/search/all', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (q.length > 80) {
        res.status(400).json({ error: 'عبارة البحث طويلة جداً' });
        return;
      }
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const payload = await catalogSyncService.searchAll(q, fgCode, lang);
      res.json(payload);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'فشل البحث الموحّد',
      });
    }
  });

  app.get('/api/catalog/snapshot', (_req, res) => {
    res.json(catalogSyncService.getSnapshot());
  });

  app.get('/api/posters/stats', (_req, res) => {
    res.json(posterService.getStats());
  });

  app.get('/api/vod/poster', async (req, res) => {
    try {
      const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
      if (!title || title.length > 160) {
        res.status(400).json({ error: 'عنوان العمل غير صالح' });
        return;
      }
      const isSeries = req.query.type === 'series';
      const url = await posterService.resolveOfficialPoster(title, isSeries);
      res.json({ title, type: isSeries ? 'series' : 'movie', url });
    } catch {
      res.json({ title: '', type: 'movie', url: '' });
    }
  });

  app.post('/api/catalog/reload', (req, res) => {
    const token = extractBearerToken(req);
    const hasAdmin = Boolean(token && verifyAdminToken(token));
    const remoteIp = req.socket.remoteAddress || '';
    const isDirectLoopback =
      !req.headers['x-forwarded-for'] &&
      (remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1');

    if (!hasAdmin && !isDirectLoopback) {
      res.status(401).json({ error: 'غير مصرح بإعادة تحميل الكتالوج' });
      return;
    }

    posterService.loadFromDisk();
    const snapshot = catalogSyncService.reloadSnapshotFromDisk();
    const registry = streamRegistryService.reloadFromDisk();
    const vodRegistry = vodRegistryService.reloadFromDisk();
    res.json({ ok: true, snapshot, posters: posterService.getStats(), registry, vodRegistry });
  });

  app.get('/api/episodes/registry/stats', (_req, res) => {
    res.json(vodRegistryService.getStats());
  });

  app.get('/api/episodes/registry/item', (req, res) => {
    const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';
    if (!id || id.length > 320) {
      res.status(400).json({ error: 'معرف الحلقة أو العمل غير صالح' });
      return;
    }
    const show = vodRegistryService.getShow(id);
    const streams = vodRegistryService.getStreams(id);
    if (!show && !streams) {
      res.status(404).json({ error: 'غير موجود في سجل الحلقات بعد' });
      return;
    }
    res.json({ show, streams });
  });

  app.post('/api/episodes/registry/reload', (req, res) => {
    const token = extractBearerToken(req);
    const hasAdmin = Boolean(token && verifyAdminToken(token));
    const remoteIp = req.socket.remoteAddress || '';
    const isDirectLoopback =
      !req.headers['x-forwarded-for'] &&
      (remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1');

    if (!hasAdmin && !isDirectLoopback) {
      res.status(401).json({ error: 'غير مصرح بإعادة تحميل سجل الحلقات' });
      return;
    }
    const vodRegistry = vodRegistryService.reloadFromDisk();
    res.json({ ok: true, vodRegistry });
  });

  app.get('/api/scanner/report', (_req, res) => {
    res.json({
      live: streamRegistryService.getStats(),
      vod: vodRegistryService.getStats(),
      supportedLiveProtocols: [
        'HLS',
        'M+',
        'DL',
        'DLW',
        '4K',
        'FHD',
        'HD',
        'SD',
        'LOW',
        'M3U',
        'M3U8',
        'IPTV',
        'LIVESTREAM',
        'DASH',
      ],
      supportedVodHosts: [
        'MP4',
        'MP5',
        'RTY',
        'VO',
        'VS',
        'VOE',
        'MIXDR',
        'UQ',
        'VM',
        'AF',
        'VR',
        'OK',
        'DD',
        'ST',
        'SB',
      ],
      updatedAt: new Date().toISOString(),
    });
  });

  const readWatchdogReportSafe = () => {
    const dataDir = path.resolve(process.cwd(), 'data');
    const reportPath = path.resolve(dataDir, 'channel-health-report.json');
    if (!reportPath.startsWith(dataDir + path.sep) || !fs.existsSync(reportPath)) {
      return {
        updatedAt: null as string | null,
        cycle: 0,
        api: { healthy: true },
        summary: {
          totalChannels: 0,
          totalServers: 0,
          healthyServers: 0,
          degradedServers: 0,
          downServers: 0,
          unknownServers: 0,
          p50LatencyMs: 0,
          p95LatencyMs: 0,
        },
        channels: [],
      };
    }
    const raw = fs.readFileSync(reportPath, 'utf-8');
    return JSON.parse(raw) as Record<string, unknown>;
  };

  app.get('/api/watchdog/report', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      res.json(readWatchdogReportSafe());
    } catch {
      res.status(500).json({ error: 'تعذر قراءة تقرير المراقبة حالياً' });
    }
  });

  app.get('/api/realtime/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const dataDir = path.resolve(process.cwd(), 'data');
    const pyPath = path.resolve(dataDir, 'realtime-engine-status.json');
    let pythonEngine: Record<string, unknown> | null = null;
    if (pyPath.startsWith(dataDir + path.sep) && fs.existsSync(pyPath)) {
      try {
        pythonEngine = JSON.parse(fs.readFileSync(pyPath, 'utf-8')) as Record<string, unknown>;
      } catch {
        pythonEngine = null;
      }
    }
    res.json({
      ok: true,
      hub: realtimeHub.getStatus(),
      pythonEngine,
      registry: streamRegistryService.getStats(),
    });
  });

  app.post('/api/realtime/watch', (req, res) => {
    const body = (req.body || {}) as {
      entryKey?: unknown;
      kind?: unknown;
      mediaType?: unknown;
    };
    const entryKey = typeof body.entryKey === 'string' ? body.entryKey.trim() : '';
    if (!entryKey || entryKey.length > 320) {
      res.status(400).json({ ok: false, error: 'معرف المحتوى غير صالح' });
      return;
    }
    const kind = body.kind === 'vod' ? 'vod' : 'channel';
    const mediaType = body.mediaType === 'radio' ? 'radio' : 'tv';
    realtimeHub.registerWatch(entryKey, kind, mediaType);
    res.json({ ok: true, watched: entryKey, kind });
  });

  app.post('/api/realtime/python-heartbeat', (req, res) => {
    const remoteIp = req.socket.remoteAddress || '';
    const isDirectLoopback =
      !req.headers['x-forwarded-for'] &&
      (remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1');
    if (!isDirectLoopback) {
      res.status(403).json({ ok: false, error: 'loopback only' });
      return;
    }
    realtimeHub.recordPythonHeartbeat();
    const body = (req.body || {}) as Record<string, unknown>;
    realtimeHub.broadcast({
      type: 'engine:status',
      updatedAt: new Date().toISOString(),
      meta: {
        engine: 'python',
        cycle: typeof body.cycle === 'number' ? body.cycle : 0,
        verifiedServers: typeof body.verifiedServers === 'number' ? body.verifiedServers : 0,
      },
    });
    res.json({ ok: true });
  });

  app.get('/api/realtime/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(
      `event: engine:status\ndata: ${JSON.stringify({
        type: 'engine:status',
        updatedAt: new Date().toISOString(),
        meta: realtimeHub.getStatus(),
      })}\n\n`
    );
    realtimeHub.addClient(res);
    const keepAlive = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(keepAlive);
      }
    }, 15_000);
    req.on('close', () => clearInterval(keepAlive));
  });

  app.get('/api/registry/stats', (_req, res) => {
    res.json(streamRegistryService.getStats());
  });

  app.get('/api/registry/entry/:id', (req, res) => {
    const entryId = String(req.params.id || '').trim();
    if (!entryId || entryId.length > 320) {
      res.status(400).json({ error: 'معرف السجل غير صالح' });
      return;
    }
    const entry = streamRegistryService.getEntry(entryId);
    if (!entry) {
      res.status(404).json({ error: 'لا توجد بيانات مخزنة بعد' });
      return;
    }
    res.json(entry);
  });

  app.post('/api/registry/outcome', (req, res) => {
    const body = (req.body || {}) as {
      entryKey?: unknown;
      sourceId?: unknown;
      outcome?: unknown;
    };
    const entryKey = typeof body.entryKey === 'string' ? body.entryKey.trim() : '';
    const sourceId = typeof body.sourceId === 'string' ? body.sourceId.trim() : '';
    const outcome = typeof body.outcome === 'string' ? body.outcome : '';
    const validOutcomes = new Set<ClientPlaybackOutcome>(['ok', 'fail_video', 'fail_audio', 'stall']);

    if (
      !entryKey ||
      entryKey.length > 320 ||
      !sourceId ||
      sourceId.length > 160 ||
      !validOutcomes.has(outcome as ClientPlaybackOutcome)
    ) {
      res.status(400).json({ error: 'بيانات التقرير غير صالحة' });
      return;
    }

    const result = streamRegistryService.reportOutcome(
      entryKey,
      sourceId,
      outcome as ClientPlaybackOutcome
    );
    res.json(result);
  });

  app.post('/api/registry/reload', (req, res) => {
    const token = extractBearerToken(req);
    const hasAdmin = Boolean(token && verifyAdminToken(token));
    const remoteIp = req.socket.remoteAddress || '';
    const isDirectLoopback =
      !req.headers['x-forwarded-for'] &&
      (remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1');

    if (!hasAdmin && !isDirectLoopback) {
      res.status(401).json({ error: 'غير مصرح بإعادة تحميل سجل السيرفرات' });
      return;
    }
    const stats = streamRegistryService.reloadFromDisk();
    res.json({ ok: true, registry: stats });
  });

  app.post('/api/registry/refresh', async (req, res) => {
    const token = extractBearerToken(req);
    const hasAdmin = Boolean(token && verifyAdminToken(token));
    const remoteIp = req.socket.remoteAddress || '';
    const isDirectLoopback =
      !req.headers['x-forwarded-for'] &&
      (remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1');

    if (!hasAdmin && !isDirectLoopback) {
      res.status(401).json({ error: 'غير مصرح بتحديث سجل السيرفرات' });
      return;
    }
    const cfg = controlPanelStore.getConfig();
    const warm = await catalogSyncService.warmBeinSportsHidden(cfg.fgCode, true);
    streamRegistryService.saveToDisk();
    res.json({ ok: true, warm, registry: streamRegistryService.getStats() });
  });

  app.get('/api/bein/catalog', async (req, res) => {
    try {
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';
      const includeServers = req.query.servers === '1';

      const channels = await dramaLiveService.getChannelsByTopic(
        'bein_sport',
        'tv',
        fgCode,
        lang,
        refresh
      );

      if (!includeServers) {
        res.json({
          topic: 'bein_sport',
          total: channels.length,
          channels,
          updatedAt: new Date().toISOString(),
        });
        return;
      }

      const hideUrls = controlPanelStore.getConfig().hideStreamUrls;
      const results: Array<{
        id: string;
        name: string;
        logoUrl: string;
        serversCount: number;
        servers: Array<{
          label: string;
          tag?: string;
          format: string;
          status?: string;
          latencyMs?: number;
          streamHidden?: boolean;
          proxiedUrl: string;
        }>;
      }> = [];

      let cursor = 0;
      const workers = Array.from({ length: Math.min(4, channels.length) }, async () => {
        while (cursor < channels.length) {
          const ch = channels[cursor++];
          try {
            const payload = await dramaLiveService.getChannelStreams(
              ch.id,
              'tv',
              fgCode,
              lang,
              refresh
            );
            const sources = payload.sources || [];
            results.push({
              id: ch.id,
              name: ch.name,
              logoUrl: ch.logoUrl,
              serversCount: sources.length,
              servers: sources.map((s) => ({
                label: s.label,
                tag: s.tag,
                format: s.format,
                status: s.status,
                latencyMs: s.latencyMs,
                streamHidden: hideUrls ? true : s.streamHidden,
                proxiedUrl: s.proxiedUrl,
              })),
            });
          } catch {
            results.push({
              id: ch.id,
              name: ch.name,
              logoUrl: ch.logoUrl,
              serversCount: 0,
              servers: [],
            });
          }
        }
      });

      await Promise.all(workers);
      res.json({
        topic: 'bein_sport',
        total: channels.length,
        streamHidden: hideUrls,
        channels: results,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر جلب باقة بي إن سبورت',
      });
    }
  });

  app.get('/api/channel/:id/streams', async (req, res) => {
    try {
      const channelId = String(req.params.id || '').trim();
      if (!channelId || channelId.length > 120) {
        res.status(400).json({ error: 'معرف القناة غير صالح' });
        return;
      }
      const type = parseKind(req.query.type);
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';

      const payload = await dramaLiveService.getChannelStreams(channelId, type, fgCode, lang, refresh);
      res.json(payload);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر جلب سيرفرات القناة',
      });
    }
  });

  // Unified single connection point between platform & upstream source returning ALL servers at once with instant hot-cache
  app.get('/api/live-hub/:id', async (req, res) => {
    try {
      const channelId = String(req.params.id || '').trim();
      if (!channelId || channelId.length > 120) {
        res.status(400).json({ error: 'معرف القناة غير صالح' });
        return;
      }
      const type = parseKind(req.query.type);
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const force = req.query.refresh === '1';

      // Always register active watch for continuous 1-second sync from upstream
      realtimeHub.registerWatch(channelId, 'channel', type);

      // Hot-cache hit: return verified registry snapshot immediately in <10ms and trigger silent background refresh if needed
      const cachedEntry = streamRegistryService.getEntry(channelId);
      if (!force && cachedEntry && cachedEntry.sources.length > 0) {
        const hasHealthy = cachedEntry.sources.some(
          (s) => s.status === 'verified' || s.status === 'embed'
        );
        if (hasHealthy) {
          realtimeHub.recordHubCacheHit();
          const ageMs = Date.now() - (Date.parse(cachedEntry.updatedAt) || 0);
          if (ageMs > 2_000) {
            void dramaLiveService
              .getChannelStreams(channelId, type, fgCode, lang, true)
              .catch(() => undefined);
          }
          const verifiedCount = cachedEntry.sources.filter(
            (s) => s.status === 'verified' || s.status === 'embed'
          ).length;
          res.setHeader('Cache-Control', 'no-store');
          res.json({
            channel: {
              id: channelId,
              name: cachedEntry.name || channelId,
              topicId: '',
              type,
              logoUrl: '',
              rawUrl: '',
              agent: '',
              backupRaw: '',
              sources: cachedEntry.sources,
            },
            sources: cachedEntry.sources,
            verifiedCount,
            totalCount: cachedEntry.sources.length,
            cacheState: ageMs <= 2_000 ? 'hot' : 'stale-revalidating',
            activeWatchIntervalMs: 1000,
            updatedAt: cachedEntry.updatedAt,
          });
          return;
        }
      }

      realtimeHub.recordHubUpstreamFetch();
      const payload = await dramaLiveService.getChannelStreams(channelId, type, fgCode, lang, force);
      const verifiedCount = payload.sources.filter(
        (s) => s.status === 'verified' || s.status === 'embed'
      ).length;
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ...payload,
        verifiedCount,
        totalCount: payload.sources.length,
        cacheState: 'upstream',
        activeWatchIntervalMs: 1000,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر الاتصال بنقطة البث الموحدة',
      });
    }
  });

  // VOD Series & Movies endpoints
  app.get('/api/vod/topics', async (req, res) => {
    try {
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';
      const topics = await vodService.getTopics(fgCode, lang, refresh);
      res.json({ topics, updatedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر جلب أقسام المسلسلات والأفلام',
      });
    }
  });

  app.get('/api/vod/items', async (req, res) => {
    try {
      const topic = typeof req.query.topic === 'string' ? req.query.topic.trim() : '';
      if (!topic || topic.length > 120) {
        res.status(400).json({ error: 'معرف القسم غير صالح' });
        return;
      }
      const pageRaw = Number.parseInt(String(req.query.page || '1'), 10);
      const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.min(pageRaw, 100) : 1;
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';

      const items = await vodService.getItemsByTopic(topic, page, fgCode, lang, refresh);
      res.json({ items, topic, page, updatedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر جلب قائمة العروض',
      });
    }
  });

  app.get('/api/vod/search', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (!q) {
        res.json({ items: [] });
        return;
      }
      if (q.length > 80) {
        res.status(400).json({ error: 'عبارة البحث طويلة جداً' });
        return;
      }
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const items = await vodService.searchShows(q, fgCode, lang);
      res.json({ items, query: q, updatedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'فشل البحث في المسلسلات والأفلام',
      });
    }
  });

  app.get('/api/vod/episodes', async (req, res) => {
    try {
      const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';
      if (!id || id.length > 320) {
        res.status(400).json({ error: 'معرف المسلسل غير صالح' });
        return;
      }
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';
      const episodes = await vodService.getEpisodes(id, fgCode, lang, refresh);
      res.json({ episodes, showId: id, updatedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر جلب حلقات المسلسل',
      });
    }
  });

  app.get('/api/vod/streams', async (req, res) => {
    try {
      const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';
      if (!id || id.length > 320) {
        res.status(400).json({ error: 'معرف العرض غير صالح' });
        return;
      }
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';
      const payload = await vodService.getVodStreams(id, fgCode, lang, refresh);
      res.json({ itemId: id, ...payload });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر جلب سيرفرات التشغيل',
      });
    }
  });

  app.get('/api/sport/matches', async (req, res) => {
    try {
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';
      const matches = await vodService.getSportMatches(fgCode, lang, refresh);
      res.json({ matches, updatedAt: new Date().toISOString() });
    } catch {
      res.json({ matches: [], updatedAt: new Date().toISOString() });
    }
  });

  // Real Control Panel & Live Android Integration APIs
  let syncTimer: ReturnType<typeof setInterval> | null = null;
  let beinKeeperTimer: ReturnType<typeof setInterval> | null = null;
  let allChannelsKeeperTimer: ReturnType<typeof setInterval> | null = null;
  let vodKeeperTimer: ReturnType<typeof setInterval> | null = null;
  let registryRebalanceTimer: ReturnType<typeof setInterval> | null = null;
  let activeWatcherTimer: ReturnType<typeof setInterval> | null = null;
  let activeWatcherRunning = false;
  const runBackgroundSync = async (force = false) => {
    const cfg = controlPanelStore.getConfig();
    if (!cfg.autoSyncEnabled && !force) return;
    try {
      await dramaLiveService.ensureActivated(cfg.fgCode);
      await catalogSyncService.syncCatalog(cfg.fgCode, 'ar', force);
    } catch {
      // Retry automatically on next sync cycle
    }
  };

  const restartBackgroundScheduler = () => {
    if (syncTimer) {
      clearInterval(syncTimer);
      syncTimer = null;
    }
    if (beinKeeperTimer) {
      clearInterval(beinKeeperTimer);
      beinKeeperTimer = null;
    }
    if (allChannelsKeeperTimer) {
      clearInterval(allChannelsKeeperTimer);
      allChannelsKeeperTimer = null;
    }
    if (vodKeeperTimer) {
      clearInterval(vodKeeperTimer);
      vodKeeperTimer = null;
    }
    if (registryRebalanceTimer) {
      clearInterval(registryRebalanceTimer);
      registryRebalanceTimer = null;
    }
    if (activeWatcherTimer) {
      clearInterval(activeWatcherTimer);
      activeWatcherTimer = null;
    }
    // Continuously rebalance & persist stored multi-quality/multi-engine server rankings
    registryRebalanceTimer = setInterval(() => {
      streamRegistryService.rebalanceAll();
    }, 45_000);
    // High-frequency adaptive watcher (every 1s) for ONLY the actively watched channel/VOD items
    // Keeps live playback instantly matched to upstream without flooding the entire catalog and triggering bans
    activeWatcherTimer = setInterval(() => {
      if (activeWatcherRunning) return;
      const due = realtimeHub.getDueWatches(1);
      if (due.length === 0) return;
      activeWatcherRunning = true;
      const currentCfg = controlPanelStore.getConfig();
      void Promise.allSettled(
        due.map(async (item) => {
          try {
            realtimeHub.recordHubUpstreamFetch();
            if (item.kind === 'vod') {
              await vodService.getVodStreams(item.entryKey, currentCfg.fgCode, 'ar', true);
            } else {
              await dramaLiveService.getChannelStreams(
                item.entryKey,
                item.mediaType,
                currentCfg.fgCode,
                'ar',
                true
              );
            }
          } finally {
            realtimeHub.markWatchChecked(item.entryKey);
          }
        })
      ).finally(() => {
        activeWatcherRunning = false;
      });
    }, 1_000);
    const cfg = controlPanelStore.getConfig();
    if (!cfg.autoSyncEnabled) return;
    const ms = Math.max(20_000, cfg.syncIntervalSeconds * 1000);
    syncTimer = setInterval(() => {
      void runBackgroundSync(true);
    }, ms);
    // Dedicated silent 25-second beIN Sports live link & quality keeper
    beinKeeperTimer = setInterval(() => {
      const currentCfg = controlPanelStore.getConfig();
      if (!currentCfg.autoSyncEnabled) return;
      void catalogSyncService.warmBeinSportsHidden(currentCfg.fgCode, false).catch(() => undefined);
    }, 25_000);
    // Dedicated silent 35-second rotating keeper across ALL live TV topics for multi-server redundancy
    allChannelsKeeperTimer = setInterval(() => {
      const currentCfg = controlPanelStore.getConfig();
      if (!currentCfg.autoSyncEnabled) return;
      void catalogSyncService
        .warmAllLiveChannelsHidden(currentCfg.fgCode, false)
        .catch(() => undefined);
    }, 35_000);
    // Dedicated silent 90-second VOD featured series/movies link verifier & auto-replacer
    vodKeeperTimer = setInterval(() => {
      const currentCfg = controlPanelStore.getConfig();
      if (!currentCfg.autoSyncEnabled || !currentCfg.vodEnabled) return;
      void catalogSyncService.warmVodFeaturedHidden(currentCfg.fgCode, false).catch(() => undefined);
    }, 90_000);
  };

  app.get('/api/control-panel', requireAdminAuth, (_req, res) => {
    res.json({ config: controlPanelStore.getConfig() });
  });

  app.post('/api/control-panel', requireAdminAuth, async (req, res) => {
    try {
      const patch = (req.body || {}) as Partial<ControlPanelConfig>;
      const prev = controlPanelStore.getConfig();
      const updated = controlPanelStore.updateConfig(patch);

      if (prev.fgCode !== updated.fgCode || prev.hideStreamUrls !== updated.hideStreamUrls) {
        dramaLiveService.clearCaches();
        vodService.clearCaches();
      }
      if (prev.fgCode !== updated.fgCode) {
        await dramaLiveService.ensureActivated(updated.fgCode);
      }
      restartBackgroundScheduler();
      res.json({ config: updated, manifest: controlPanelStore.buildAndroidManifest(resolveRequestOrigin(req)) });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'تعذر حفظ إعدادات لوحة التحكم',
      });
    }
  });

  app.post('/api/cache/purge', requireAdminAuth, async (_req, res) => {
    try {
      const cfg = controlPanelStore.getConfig();
      dramaLiveService.clearCaches();
      vodService.clearCaches();
      catalogSyncService.clearCaches();
      streamVault.clear();

      await dramaLiveService.ensureSettings(true);
      await dramaLiveService.ensureActivated(cfg.fgCode);
      const [tvTopics, radioTopics, vodTopics] = await Promise.all([
        dramaLiveService.getTopics('tv', cfg.fgCode, 'ar', true),
        dramaLiveService.getTopics('radio', cfg.fgCode, 'ar', true),
        cfg.vodEnabled ? vodService.getTopics(cfg.fgCode, 'ar', true).catch(() => []) : Promise.resolve([]),
        catalogSyncService.syncCatalog(cfg.fgCode, 'ar', true).catch(() => undefined),
      ]);
      const status = await dramaLiveService.getStatus(cfg.fgCode, vodTopics.length);
      res.json({
        ok: true,
        status,
        tvTopicsCount: tvTopics.length,
        radioTopicsCount: radioTopics.length,
        vodTopicsCount: vodTopics.length,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر مسح الكاش وتحديث البيانات',
      });
    }
  });

  // Protected Full Control Panel CRUD & Auto-Healing Routes (/api/admin/*)
  app.get('/api/admin/overview', requireAdminAuth, async (_req, res) => {
    const cfg = controlPanelStore.getConfig();
    const home = catalogSyncService.getCachedHomeFeed();
    const cachedChannels = dramaLiveService.getCachedChannelsSummary();
    const registryEntries = streamRegistryService.getAllEntriesSummary();
    const vodShows = vodRegistryService.getAllShowsSummary();

    const channelMap = new Map<
      string,
      {
        id: string;
        name: string;
        topicId: string;
        type: BroadcastKind;
        logoUrl: string;
        serversCount: number;
        workingCount: number;
        isHidden: boolean;
        isDeleted: boolean;
        isCustom: boolean;
      }
    >();

    const overrides = contentOverridesStore.getOverrides();
    const hiddenChSet = new Set(overrides.hiddenChannels);
    const deletedChSet = new Set(overrides.deletedChannels);
    const customChSet = new Set(overrides.customChannels.map((c) => c.id));

    for (const c of cachedChannels) {
      const reg = registryEntries.find((r) => r.key === c.id);
      channelMap.set(c.id, {
        id: c.id,
        name: c.name,
        topicId: c.topicId,
        type: c.type,
        logoUrl: c.logoUrl,
        serversCount: reg?.serversCount ?? c.sources.length,
        workingCount: reg?.workingCount ?? 0,
        isHidden: hiddenChSet.has(c.id),
        isDeleted: deletedChSet.has(c.id),
        isCustom: customChSet.has(c.id),
      });
    }
    for (const reg of registryEntries) {
      if (reg.kind !== 'channel' || channelMap.has(reg.key)) continue;
      channelMap.set(reg.key, {
        id: reg.key,
        name: contentOverridesStore.getChannelName(reg.key, reg.name || reg.key),
        topicId: reg.key.includes('bein') ? 'bein_sport' : 'tv',
        type: 'tv',
        logoUrl: '',
        serversCount: reg.serversCount,
        workingCount: reg.workingCount,
        isHidden: hiddenChSet.has(reg.key),
        isDeleted: deletedChSet.has(reg.key),
        isCustom: customChSet.has(reg.key),
      });
    }

    const vodMap = new Map<
      string,
      {
        id: string;
        name: string;
        isSeries: boolean;
        topicId: string;
        episodesCount: number;
        imageUrl: string;
        isHidden: boolean;
        isDeleted: boolean;
      }
    >();
    const hiddenVodSet = new Set(overrides.hiddenVodItems);
    const deletedVodSet = new Set(overrides.deletedVodItems);

    for (const s of [...(home?.latestSeries || []), ...(home?.latestMovies || [])]) {
      if (vodMap.has(s.id)) continue;
      const stored = vodShows.find((vs) => vs.id === s.id);
      vodMap.set(s.id, {
        id: s.id,
        name: contentOverridesStore.getVodTitle(s.id, s.name),
        isSeries: s.isSeries,
        topicId: s.topicId,
        episodesCount: stored?.episodesCount ?? 0,
        imageUrl: s.imageUrl,
        isHidden: hiddenVodSet.has(s.id),
        isDeleted: deletedVodSet.has(s.id),
      });
    }
    for (const vs of vodShows) {
      if (vodMap.has(vs.id)) continue;
      vodMap.set(vs.id, {
        id: vs.id,
        name: contentOverridesStore.getVodTitle(vs.id, vs.name),
        isSeries: vs.isSeries,
        topicId: vs.topicId,
        episodesCount: vs.episodesCount,
        imageUrl: '',
        isHidden: hiddenVodSet.has(vs.id),
        isDeleted: deletedVodSet.has(vs.id),
      });
    }

    res.json({
      config: cfg,
      overrides: contentOverridesStore.getSanitizedOverridesForAdmin(),
      overridesSummary: contentOverridesStore.getSummary(),
      streamRegistry: streamRegistryService.getStats(),
      vodRegistry: vodRegistryService.getStats(),
      posters: posterService.getStats(),
      catalog: catalogSyncService.getSnapshot(),
      channels: Array.from(channelMap.values()),
      vodItems: Array.from(vodMap.values()),
      updatedAt: new Date().toISOString(),
    });
  });

  app.get('/api/admin/overrides', requireAdminAuth, (_req, res) => {
    res.json({
      overrides: contentOverridesStore.getSanitizedOverridesForAdmin(),
      summary: contentOverridesStore.getSummary(),
    });
  });

  app.post('/api/admin/overrides/settings', requireAdminAuth, (req, res) => {
    const body = (req.body || {}) as {
      onlyWorkingServers?: unknown;
      blockHost?: unknown;
      unblockHost?: unknown;
      resetAll?: unknown;
    };

    if (body.resetAll === true) {
      contentOverridesStore.clearAllOverrides();
      dramaLiveService.clearCaches();
      vodService.clearCaches();
      catalogSyncService.clearCaches();
    } else {
      if (typeof body.onlyWorkingServers === 'boolean') {
        contentOverridesStore.setOnlyWorkingServers(body.onlyWorkingServers);
      }
      if (typeof body.blockHost === 'string' && body.blockHost.trim()) {
        contentOverridesStore.toggleBlockedHost(body.blockHost, true);
      }
      if (typeof body.unblockHost === 'string' && body.unblockHost.trim()) {
        contentOverridesStore.toggleBlockedHost(body.unblockHost, false);
      }
    }

    res.json({
      ok: true,
      overrides: contentOverridesStore.getSanitizedOverridesForAdmin(),
      summary: contentOverridesStore.getSummary(),
    });
  });

  app.get('/api/admin/item-servers', requireAdminAuth, async (req, res) => {
    try {
      const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';
      const kind = req.query.kind === 'vod' ? 'vod' : 'channel';
      const refresh = req.query.refresh === '1';
      if (!id || id.length > 320) {
        res.status(400).json({ error: 'معرف غير صالح' });
        return;
      }

      const cfg = controlPanelStore.getConfig();
      const rawSources =
        kind === 'vod'
          ? (await vodService.getVodStreams(id, cfg.fgCode, 'ar', refresh)).sources
          : (await dramaLiveService.getChannelStreams(id, 'tv', cfg.fgCode, 'ar', refresh)).sources;

      const fullRegistry = streamRegistryService.getEntry(id)?.sources || [];
      const overrides = contentOverridesStore.getOverrides();
      const hiddenIds = overrides.hiddenServerIds[id] || [];
      const customServers = overrides.customServers[id] || [];

      res.json({
        ok: true,
        itemId: id,
        kind,
        activeServers: rawSources,
        allTrackedServers: fullRegistry,
        hiddenServerIds: hiddenIds,
        customServers,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر جلب سيرفرات العنصر',
      });
    }
  });

  app.post('/api/admin/channels/action', requireAdminAuth, async (req, res) => {
    try {
      const body = (req.body || {}) as {
        action?: unknown;
        channelId?: unknown;
        name?: unknown;
        topicId?: unknown;
        type?: unknown;
        logoUrl?: unknown;
        initialServerUrl?: unknown;
        initialServerFormat?: unknown;
        initialServerTag?: unknown;
      };
      const action = typeof body.action === 'string' ? body.action : '';
      const channelId = typeof body.channelId === 'string' ? body.channelId.trim() : '';

      if (action === 'add') {
        const added = await contentOverridesStore.addCustomChannel({
          name: typeof body.name === 'string' ? body.name : '',
          topicId: typeof body.topicId === 'string' ? body.topicId : 'hot_now',
          type: body.type === 'radio' ? 'radio' : 'tv',
          logoUrl: typeof body.logoUrl === 'string' ? body.logoUrl : undefined,
          initialServerUrl:
            typeof body.initialServerUrl === 'string' ? body.initialServerUrl : undefined,
          initialServerFormat:
            typeof body.initialServerFormat === 'string'
              ? (body.initialServerFormat as 'hls' | 'dash' | 'iframe' | 'direct' | 'audio')
              : undefined,
          initialServerTag:
            typeof body.initialServerTag === 'string' ? body.initialServerTag : undefined,
        });
        res.json({ ok: true, channel: added, summary: contentOverridesStore.getSummary() });
        return;
      }

      if (!channelId || channelId.length > 200) {
        res.status(400).json({ error: 'معرف القناة غير صالح' });
        return;
      }

      if (action === 'hide') contentOverridesStore.hideChannel(channelId);
      else if (action === 'delete') contentOverridesStore.deleteChannel(channelId);
      else if (action === 'restore') contentOverridesStore.restoreChannel(channelId);
      else if (action === 'remove-custom') contentOverridesStore.removeCustomChannel(channelId);
      else if (action === 'rename') {
        contentOverridesStore.renameChannel(
          channelId,
          typeof body.name === 'string' ? body.name : ''
        );
      } else if (action === 'recheck') {
        const cfg = controlPanelStore.getConfig();
        const refreshed = await dramaLiveService.getChannelStreams(
          channelId,
          body.type === 'radio' ? 'radio' : 'tv',
          cfg.fgCode,
          'ar',
          true
        );
        res.json({
          ok: true,
          sourcesCount: refreshed.sources.length,
          workingCount: refreshed.sources.filter(
            (s) => s.status === 'verified' || s.status === 'embed'
          ).length,
          sources: refreshed.sources,
        });
        return;
      } else {
        res.status(400).json({ error: 'إجراء غير معروف' });
        return;
      }

      res.json({ ok: true, summary: contentOverridesStore.getSummary() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'تعذر تنفيذ إجراء القناة',
      });
    }
  });

  app.post('/api/admin/topics/action', requireAdminAuth, (req, res) => {
    const body = (req.body || {}) as { action?: unknown; topicId?: unknown };
    const topicId = typeof body.topicId === 'string' ? body.topicId.trim() : '';
    if (!topicId) {
      res.status(400).json({ error: 'معرف الباقة مطلوب' });
      return;
    }
    if (body.action === 'hide') contentOverridesStore.hideTopic(topicId);
    else if (body.action === 'restore') contentOverridesStore.restoreTopic(topicId);
    else {
      res.status(400).json({ error: 'إجراء غير معروف' });
      return;
    }
    res.json({ ok: true, overrides: contentOverridesStore.getSanitizedOverridesForAdmin() });
  });

  app.post('/api/admin/vod/action', requireAdminAuth, async (req, res) => {
    try {
      const body = (req.body || {}) as {
        action?: unknown;
        itemId?: unknown;
        title?: unknown;
      };
      const action = typeof body.action === 'string' ? body.action : '';
      const itemId = typeof body.itemId === 'string' ? body.itemId.trim() : '';
      if (!itemId || itemId.length > 320) {
        res.status(400).json({ error: 'معرف العمل غير صالح' });
        return;
      }

      if (action === 'hide') contentOverridesStore.hideVod(itemId);
      else if (action === 'delete') contentOverridesStore.deleteVod(itemId);
      else if (action === 'restore') contentOverridesStore.restoreVod(itemId);
      else if (action === 'rename') {
        contentOverridesStore.renameVod(itemId, typeof body.title === 'string' ? body.title : '');
      } else if (action === 'recheck') {
        const cfg = controlPanelStore.getConfig();
        const refreshed = await vodService.getVodStreams(itemId, cfg.fgCode, 'ar', true);
        res.json({ ok: true, sourcesCount: refreshed.sources.length, sources: refreshed.sources });
        return;
      } else {
        res.status(400).json({ error: 'إجراء غير معروف' });
        return;
      }

      res.json({ ok: true, summary: contentOverridesStore.getSummary() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'تعذر تنفيذ إجراء المسلسل/الفيلم',
      });
    }
  });

  app.post('/api/admin/servers/action', requireAdminAuth, async (req, res) => {
    try {
      const body = (req.body || {}) as {
        action?: unknown;
        itemId?: unknown;
        kind?: unknown;
        serverId?: unknown;
        url?: unknown;
        label?: unknown;
        tag?: unknown;
        format?: unknown;
        replaceOriginalId?: unknown;
      };
      const action = typeof body.action === 'string' ? body.action : '';
      const itemId = typeof body.itemId === 'string' ? body.itemId.trim() : '';
      const serverId = typeof body.serverId === 'string' ? body.serverId.trim() : '';

      if (!itemId || itemId.length > 320) {
        res.status(400).json({ error: 'معرف القناة أو العمل غير صالح' });
        return;
      }

      if (action === 'hide') {
        if (!serverId) {
          res.status(400).json({ error: 'معرف السيرفر مطلوب' });
          return;
        }
        contentOverridesStore.hideServer(itemId, serverId);
      } else if (action === 'restore') {
        if (serverId) contentOverridesStore.restoreServer(itemId, serverId);
        else contentOverridesStore.clearHiddenServersForItem(itemId);
      } else if (action === 'add-replace') {
        const added = await contentOverridesStore.addOrReplaceCustomServer({
          itemId,
          url: typeof body.url === 'string' ? body.url : '',
          label: typeof body.label === 'string' ? body.label : undefined,
          tag: typeof body.tag === 'string' ? body.tag : undefined,
          format:
            typeof body.format === 'string'
              ? (body.format as 'hls' | 'dash' | 'iframe' | 'direct' | 'audio')
              : undefined,
          replaceOriginalId:
            typeof body.replaceOriginalId === 'string' ? body.replaceOriginalId : undefined,
        });
        res.json({ ok: true, server: added, summary: contentOverridesStore.getSummary() });
        return;
      } else if (action === 'remove-custom') {
        if (!serverId) {
          res.status(400).json({ error: 'معرف السيرفر المخصص مطلوب' });
          return;
        }
        contentOverridesStore.removeCustomServer(itemId, serverId);
      } else if (action === 'replace-all') {
        const cfg = controlPanelStore.getConfig();
        const kind = body.kind === 'vod' ? 'vod' : 'channel';
        contentOverridesStore.clearHiddenServersForItem(itemId);
        const result =
          kind === 'vod'
            ? await vodService.getVodStreams(itemId, cfg.fgCode, 'ar', true)
            : await dramaLiveService.getChannelStreams(itemId, 'tv', cfg.fgCode, 'ar', true);
        res.json({ ok: true, sources: result.sources, summary: contentOverridesStore.getSummary() });
        return;
      } else {
        res.status(400).json({ error: 'إجراء غير معروف' });
        return;
      }

      res.json({ ok: true, summary: contentOverridesStore.getSummary() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'تعذر تعديل السيرفر',
      });
    }
  });

  app.post('/api/admin/auto-heal', requireAdminAuth, async (_req, res) => {
    try {
      const cfg = controlPanelStore.getConfig();
      const before = streamRegistryService.getStats();
      await dramaLiveService.ensureSettings(true);
      await dramaLiveService.ensureActivated(cfg.fgCode);
      const beinResult = await catalogSyncService.warmBeinSportsHidden(cfg.fgCode, true);
      const allLiveResult = await catalogSyncService.warmAllLiveChannelsHidden(cfg.fgCode, true, 6, 20);
      await catalogSyncService.syncCatalog(cfg.fgCode, 'ar', true).catch(() => undefined);
      const vodResult = await catalogSyncService.warmVodFeaturedHidden(cfg.fgCode, true);
      streamRegistryService.rebalanceAll();
      streamRegistryService.saveToDisk();
      vodRegistryService.saveToDisk();
      const after = streamRegistryService.getStats();
      res.json({
        ok: true,
        before,
        after,
        beinResult,
        allLiveResult,
        vodResult,
        vodStats: vodRegistryService.getStats(),
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر إتمام الفحص والاستبدال التلقائي',
      });
    }
  });

  const buildSingleFileAppConnector = (origin: string, rawKey?: string) => {
    const manifest = controlPanelStore.buildAndroidManifest(origin);
    const effectiveBase = manifest.androidApp.serverBaseUrl;
    return {
      schemaVersion: 2,
      generatedAt: new Date().toISOString(),
      platform: 'EILEEN Streaming Platform',
      appName: manifest.androidApp.appName,
      packageId: manifest.androidApp.packageId,
      serverBaseUrl: effectiveBase,
      auth: {
        headerName: 'X-API-Key',
        acceptedHeaders: ['X-API-Key', 'X-MEME-API-Key', 'Authorization'],
        ...(rawKey ? { apiKey: rawKey } : {}),
      },
      syncIntervalSeconds: manifest.syncIntervalSeconds,
      playerSettings: {
        defaultQuality: manifest.defaultQuality,
        antiFreezeEnabled: manifest.antiFreezeEnabled,
        hideStreamUrls: manifest.hideStreamUrls,
        vodEnabled: manifest.vodEnabled,
        tvRemoteDpad: manifest.androidApp.tvRemoteDpad,
        wakeLockOnPlay: manifest.androidApp.wakeLockOnPlay,
        autoFullscreenLandscape: manifest.androidApp.autoFullscreenLandscape,
      },
      endpoints: {
        verify: `${effectiveBase}/api/app/v1/verify`,
        health: `${effectiveBase}/api/app/v1/health`,
        bundle: `${effectiveBase}/api/app/v1/bundle`,
        home: `${effectiveBase}/api/app/v1/home`,
        topics: `${effectiveBase}/api/app/v1/topics`,
        channels: `${effectiveBase}/api/app/v1/channels`,
        channelStreams: `${effectiveBase}/api/app/v1/channel/{id}/streams`,
        vodTopics: `${effectiveBase}/api/app/v1/vod/topics`,
        vodItems: `${effectiveBase}/api/app/v1/vod/items`,
        vodEpisodes: `${effectiveBase}/api/app/v1/vod/episodes`,
        vodStreams: `${effectiveBase}/api/app/v1/vod/streams`,
        search: `${effectiveBase}/api/app/v1/search`,
        watchdog: `${effectiveBase}/api/app/v1/watchdog`,
      },
    };
  };

  const authenticateAppKey = (req: express.Request, res: express.Response): PublicAppKeyMeta | null => {
    res.setHeader('Cache-Control', 'no-store');
    const xApiKey = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'] : '';
    const legacyKey =
      typeof req.headers['x-meme-api-key'] === 'string' ? req.headers['x-meme-api-key'] : '';
    const bearer = extractBearerToken(req);
    const candidate = (xApiKey || legacyKey || bearer).trim();
    const verified = candidate ? appApiKeyStore.verifyKey(candidate) : null;
    if (!verified) {
      res.status(401).json({ ok: false, error: 'مفتاح API غير صالح أو موقوف' });
      return null;
    }
    return verified;
  };

  app.get('/api/admin/app-keys', requireAdminAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      keys: appApiKeyStore.listKeys(),
      envKeyConfigured: appApiKeyStore.isEnvKeyConfigured(),
    });
  });

  app.post('/api/admin/app-keys', requireAdminAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const body = (req.body || {}) as { name?: unknown; customKey?: unknown };
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const customKey = typeof body.customKey === 'string' ? body.customKey : undefined;
    try {
      const { meta, rawKey } = appApiKeyStore.createKey(name, customKey);
      const connector = buildSingleFileAppConnector(resolveRequestOrigin(req), rawKey);
      res.json({
        ok: true,
        key: meta,
        rawKey,
        connector,
        keys: appApiKeyStore.listKeys(),
        envKeyConfigured: appApiKeyStore.isEnvKeyConfigured(),
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'تعذر إنشاء مفتاح API',
      });
    }
  });

  app.delete('/api/admin/app-keys/:id', requireAdminAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const keyId = String(req.params.id || '').trim();
    if (!keyId || keyId.length > 64) {
      res.status(400).json({ error: 'معرف المفتاح غير صالح' });
      return;
    }
    const deleted = appApiKeyStore.deleteKey(keyId);
    if (!deleted) {
      res.status(404).json({ error: 'المفتاح غير موجود' });
      return;
    }
    res.json({
      ok: true,
      keys: appApiKeyStore.listKeys(),
      envKeyConfigured: appApiKeyStore.isEnvKeyConfigured(),
    });
  });

  app.get('/api/app/v1/verify', (req, res) => {
    const verified = authenticateAppKey(req, res);
    if (!verified) return;
    const cfg = controlPanelStore.getConfig();
    res.json({
      ok: true,
      appName: cfg.androidApp.appName,
      packageId: cfg.androidApp.packageId,
      acceptedHeaders: ['X-API-Key', 'X-MEME-API-Key', 'Authorization'],
      key: verified,
      verifiedAt: new Date().toISOString(),
    });
  });

  app.get('/api/app/v1/health', (req, res) => {
    const verified = authenticateAppKey(req, res);
    if (!verified) return;
    let watchdogUpdatedAt: string | null = null;
    try {
      const report = readWatchdogReportSafe();
      watchdogUpdatedAt = typeof report.updatedAt === 'string' ? report.updatedAt : null;
    } catch {
      watchdogUpdatedAt = null;
    }
    res.json({
      ok: true,
      registry: streamRegistryService.getStats(),
      vodRegistry: vodRegistryService.getStats(),
      watchdogUpdatedAt,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/app/v1/bundle', async (req, res) => {
    const verified = authenticateAppKey(req, res);
    if (!verified) return;
    try {
      const cfg = controlPanelStore.getConfig();
      const lang = parseLang(req.query.lang);
      const [home, tvTopics, vodTopics] = await Promise.all([
        catalogSyncService.getCachedHomeFeed() ??
          catalogSyncService.getHomeFeed(cfg.fgCode, lang),
        dramaLiveService.getTopics('tv', cfg.fgCode, lang).catch(() => []),
        vodService.getTopics(cfg.fgCode, lang).catch(() => []),
      ]);
      let watchdog: Record<string, unknown> | null = null;
      try {
        const report = readWatchdogReportSafe();
        watchdog = {
          updatedAt: report.updatedAt ?? null,
          cycle: report.cycle ?? 0,
          summary: report.summary ?? null,
        };
      } catch {
        watchdog = null;
      }
      res.json({
        ok: true,
        syncedAt: new Date().toISOString(),
        key: verified,
        connector: buildSingleFileAppConnector(resolveRequestOrigin(req)),
        registryStats: streamRegistryService.getStats(),
        vodRegistryStats: vodRegistryService.getStats(),
        watchdog,
        tvTopics,
        vodTopics,
        home,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'تعذر تجميع حزمة التطبيق',
      });
    }
  });

  app.get('/api/app/v1/home', async (req, res) => {
    const verified = authenticateAppKey(req, res);
    if (!verified) return;
    try {
      const cfg = controlPanelStore.getConfig();
      const fgCode = req.query.fgCode ? parseFgCode(req.query.fgCode) : cfg.fgCode;
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';
      const home = await catalogSyncService.getHomeFeed(fgCode, lang, refresh);
      res.json({ ok: true, home, updatedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'تعذر تحميل الصفحة الرئيسية',
      });
    }
  });

  app.get('/api/app/v1/topics', async (req, res) => {
    const verified = authenticateAppKey(req, res);
    if (!verified) return;
    try {
      const cfg = controlPanelStore.getConfig();
      const type = parseKind(req.query.type);
      const fgCode = req.query.fgCode ? parseFgCode(req.query.fgCode) : cfg.fgCode;
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';
      const topics = await dramaLiveService.getTopics(type, fgCode, lang, refresh);
      res.json({ ok: true, topics, type, updatedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'تعذر جلب باقات القنوات',
      });
    }
  });

  app.get('/api/app/v1/channels', async (req, res) => {
    const verified = authenticateAppKey(req, res);
    if (!verified) return;
    try {
      const topic = typeof req.query.topic === 'string' ? req.query.topic.trim() : 'hot_now';
      if (!topic || topic.length > 100) {
        res.status(400).json({ ok: false, error: 'معرف الباقة غير صالح' });
        return;
      }
      const cfg = controlPanelStore.getConfig();
      const type = parseKind(req.query.type);
      const fgCode = req.query.fgCode ? parseFgCode(req.query.fgCode) : cfg.fgCode;
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';
      const channels = await dramaLiveService.getChannelsByTopic(topic, type, fgCode, lang, refresh);
      res.json({ ok: true, channels, topic, type, updatedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'تعذر جلب القنوات المباشرة',
      });
    }
  });

  app.get('/api/app/v1/channel/:id/streams', async (req, res) => {
    const verified = authenticateAppKey(req, res);
    if (!verified) return;
    try {
      const channelId = String(req.params.id || '').trim();
      if (!channelId || channelId.length > 120) {
        res.status(400).json({ ok: false, error: 'معرف القناة غير صالح' });
        return;
      }
      const cfg = controlPanelStore.getConfig();
      const type = parseKind(req.query.type);
      const fgCode = req.query.fgCode ? parseFgCode(req.query.fgCode) : cfg.fgCode;
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';
      const payload = await dramaLiveService.getChannelStreams(channelId, type, fgCode, lang, refresh);
      res.json({ ok: true, ...payload });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'تعذر جلب سيرفرات القناة',
      });
    }
  });

  app.get('/api/app/v1/vod/topics', async (req, res) => {
    const verified = authenticateAppKey(req, res);
    if (!verified) return;
    try {
      const cfg = controlPanelStore.getConfig();
      const fgCode = req.query.fgCode ? parseFgCode(req.query.fgCode) : cfg.fgCode;
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';
      const topics = await vodService.getTopics(fgCode, lang, refresh);
      res.json({ ok: true, topics, updatedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'تعذر جلب أقسام المسلسلات والأفلام',
      });
    }
  });

  app.get('/api/app/v1/vod/items', async (req, res) => {
    const verified = authenticateAppKey(req, res);
    if (!verified) return;
    try {
      const topic = typeof req.query.topic === 'string' ? req.query.topic.trim() : '';
      if (!topic || topic.length > 120) {
        res.status(400).json({ ok: false, error: 'معرف القسم غير صالح' });
        return;
      }
      const pageRaw = Number.parseInt(String(req.query.page || '1'), 10);
      const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.min(pageRaw, 100) : 1;
      const cfg = controlPanelStore.getConfig();
      const fgCode = req.query.fgCode ? parseFgCode(req.query.fgCode) : cfg.fgCode;
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';
      const items = await vodService.getItemsByTopic(topic, page, fgCode, lang, refresh);
      res.json({ ok: true, items, topic, page, updatedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'تعذر جلب قائمة العروض',
      });
    }
  });

  app.get('/api/app/v1/vod/episodes', async (req, res) => {
    const verified = authenticateAppKey(req, res);
    if (!verified) return;
    try {
      const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';
      if (!id || id.length > 320) {
        res.status(400).json({ ok: false, error: 'معرف المسلسل غير صالح' });
        return;
      }
      const cfg = controlPanelStore.getConfig();
      const fgCode = req.query.fgCode ? parseFgCode(req.query.fgCode) : cfg.fgCode;
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';
      const episodes = await vodService.getEpisodes(id, fgCode, lang, refresh);
      res.json({ ok: true, episodes, showId: id, updatedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'تعذر جلب حلقات المسلسل',
      });
    }
  });

  app.get('/api/app/v1/vod/streams', async (req, res) => {
    const verified = authenticateAppKey(req, res);
    if (!verified) return;
    try {
      const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';
      if (!id || id.length > 320) {
        res.status(400).json({ ok: false, error: 'معرف العرض غير صالح' });
        return;
      }
      const cfg = controlPanelStore.getConfig();
      const fgCode = req.query.fgCode ? parseFgCode(req.query.fgCode) : cfg.fgCode;
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';
      const payload = await vodService.getVodStreams(id, fgCode, lang, refresh);
      res.json({ ok: true, itemId: id, ...payload });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'تعذر جلب سيرفرات التشغيل',
      });
    }
  });

  app.get('/api/app/v1/search', async (req, res) => {
    const verified = authenticateAppKey(req, res);
    if (!verified) return;
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (q.length > 80) {
        res.status(400).json({ ok: false, error: 'عبارة البحث طويلة جداً' });
        return;
      }
      const cfg = controlPanelStore.getConfig();
      const fgCode = req.query.fgCode ? parseFgCode(req.query.fgCode) : cfg.fgCode;
      const lang = parseLang(req.query.lang);
      const payload = await catalogSyncService.searchAll(q, fgCode, lang);
      res.json({ ok: true, ...payload });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'فشل البحث الموحّد',
      });
    }
  });

  app.get('/api/app/v1/watchdog', (req, res) => {
    const verified = authenticateAppKey(req, res);
    if (!verified) return;
    try {
      res.json({ ok: true, ...readWatchdogReportSafe() });
    } catch {
      res.status(500).json({ ok: false, error: 'تعذر قراءة تقرير المراقبة حالياً' });
    }
  });

  app.get('/api/android/config', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(controlPanelStore.buildAndroidManifest(resolveRequestOrigin(req)));
  });

  app.get('/api/android/config.json', (req, res) => {
    const manifest = controlPanelStore.buildAndroidManifest(resolveRequestOrigin(req));
    res.setHeader('Content-Disposition', 'attachment; filename="dramalive-android-config.json"');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(JSON.stringify(manifest, null, 2));
  });

  // Opaque Hidden Stream Proxy (/api/s/:token/*) + Standard Proxy (/api/stream/proxy)
  app.get('/api/s/:token/*', handleOpaqueStreamProxy);
  app.get('/api/s/:token', handleOpaqueStreamProxy);
  app.get('/api/stream/proxy', handleStreamProxy);
  app.get('/api/logo', handleLogoProxy);

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`EILEEN server listening on http://0.0.0.0:${PORT}`);
    void runBackgroundSync(false).then(() => {
      const cfg = controlPanelStore.getConfig();
      if (cfg.autoSyncEnabled) {
        void catalogSyncService.warmAllLiveChannelsHidden(cfg.fgCode, true, 6, 30).catch(() => undefined);
      }
    });
    restartBackgroundScheduler();
  });
}

void createApp();
