import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Ban,
  Check,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  Film,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Server,
  Shield,
  Sliders,
  Smartphone,
  Sparkles,
  Trash2,
  Tv,
  X,
} from 'lucide-react';
import { pushAndroidServerBaseUrl, triggerAndroidRemoteSync } from '../utils/androidBridge';
import type {
  AndroidRemoteManifest,
  ControlPanelConfig,
  QualityPreset,
  StreamSource,
  SyncStatus,
} from '../types/broadcast';

interface ControlPanelProps {
  config: ControlPanelConfig;
  status: SyncStatus | null;
  authToken: string;
  onConfigUpdated: (next: ControlPanelConfig) => void;
  onForceFullSync: () => Promise<void>;
  onUnauthorized: () => void;
  onLogout: () => void;
  onBackToApp: () => void;
}

type AdminTab = 'overview' | 'channels' | 'servers' | 'vod' | 'android';

interface AdminChannelRow {
  id: string;
  name: string;
  topicId: string;
  type: 'tv' | 'radio';
  logoUrl: string;
  serversCount: number;
  workingCount: number;
  isHidden: boolean;
  isDeleted: boolean;
  isCustom: boolean;
}

interface AdminVodRow {
  id: string;
  name: string;
  isSeries: boolean;
  topicId: string;
  episodesCount: number;
  imageUrl: string;
  isHidden: boolean;
  isDeleted: boolean;
}

interface CustomServerOverride {
  id: string;
  label: string;
  tag: string;
  format: StreamSource['format'];
  url: string;
  enabled: boolean;
  replaceOriginalId?: string;
  updatedAt: string;
}

interface AdminOverview {
  overrides: {
    onlyWorkingServers: boolean;
    hiddenChannels: string[];
    deletedChannels: string[];
    hiddenTopics: string[];
    hiddenVodItems: string[];
    deletedVodItems: string[];
    blockedHosts: string[];
  };
  overridesSummary: {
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
  };
  streamRegistry: {
    totalEntries: number;
    totalServers: number;
    healthyServers: number;
    changedCount: number;
    lastUpdatedAt: string;
  };
  vodRegistry: {
    totalShows: number;
    totalEpisodes: number;
    totalStreamEntries: number;
    totalServers: number;
    workingServers: number;
    hostBreakdown: Record<string, number>;
    updatedAt: string;
  };
  posters: {
    cachedCount?: number;
    totalCached?: number;
  };
  catalog: {
    channelsCount: number;
    featuredChannelsCount: number;
    seriesCount: number;
    moviesCount: number;
    updatedAt: string;
  };
  channels: AdminChannelRow[];
  vodItems: AdminVodRow[];
  updatedAt: string;
}

interface ItemServersState {
  itemId: string;
  kind: 'channel' | 'vod';
  activeServers: StreamSource[];
  allTrackedServers: StreamSource[];
  hiddenServerIds: string[];
  customServers: CustomServerOverride[];
}

interface WatchdogReportState {
  updatedAt: string | null;
  cycle: number;
  api?: { healthy?: boolean };
  summary: {
    totalChannels: number;
    totalServers: number;
    healthyServers: number;
    degradedServers: number;
    downServers: number;
    unknownServers: number;
    p50LatencyMs: number;
    p95LatencyMs: number;
    maxTierCounts?: Record<string, number>;
  };
}

export function ControlPanel({
  config,
  status,
  authToken,
  onConfigUpdated,
  onForceFullSync,
  onUnauthorized,
  onLogout,
  onBackToApp,
}: ControlPanelProps) {
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [draft, setDraft] = useState<ControlPanelConfig>(config);
  const [manifest, setManifest] = useState<AndroidRemoteManifest | null>(null);
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);

  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [purging, setPurging] = useState(false);
  const [healing, setHealing] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Channels tab state
  const [channelQuery, setChannelQuery] = useState('');
  const [channelFilter, setChannelFilter] = useState<'all' | 'active' | 'hidden' | 'custom'>('all');
  const [newChName, setNewChName] = useState('');
  const [newChTopic, setNewChTopic] = useState('hot_now');
  const [newChType, setNewChType] = useState<'tv' | 'radio'>('tv');
  const [newChLogo, setNewChLogo] = useState('');
  const [newChUrl, setNewChUrl] = useState('');
  const [newChFormat, setNewChFormat] = useState<StreamSource['format']>('hls');
  const [newChTag, setNewChTag] = useState('HD');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // VOD tab state
  const [vodQuery, setVodQuery] = useState('');
  const [vodFilter, setVodFilter] = useState<'all' | 'series' | 'movies' | 'hidden'>('all');
  const [renamingVodId, setRenamingVodId] = useState<string | null>(null);
  const [renameVodDraft, setRenameVodDraft] = useState('');

  // Servers tab state
  const [serverTargetId, setServerTargetId] = useState('live_tv_beinsport1');
  const [serverTargetKind, setServerTargetKind] = useState<'channel' | 'vod'>('channel');
  const [itemServers, setItemServers] = useState<ItemServersState | null>(null);
  const [loadingServers, setLoadingServers] = useState(false);
  const [customSrvUrl, setCustomSrvUrl] = useState('');
  const [customSrvLabel, setCustomSrvLabel] = useState('');
  const [customSrvTag, setCustomSrvTag] = useState('4K');
  const [customSrvFormat, setCustomSrvFormat] = useState<StreamSource['format']>('hls');
  const [replaceTargetSrvId, setReplaceTargetSrvId] = useState<string | undefined>(undefined);
  const [newBlockedHost, setNewBlockedHost] = useState('');

  // App API Keys & single-file connector state (kept in memory only)
  const [appKeys, setAppKeys] = useState<
    Array<{
      id: string;
      name: string;
      prefix: string;
      createdAt: string;
      lastUsedAt: string | null;
      requestCount: number;
      active: boolean;
    }>
  >([]);
  const [newKeyName, setNewKeyName] = useState('تطبيق الأندرويد الرئيسي');
  const [newCustomKey, setNewCustomKey] = useState('');
  const [envKeyConfigured, setEnvKeyConfigured] = useState(false);
  const [creatingKey, setCreatingKey] = useState(false);
  const [issuedSecret, setIssuedSecret] = useState<{
    rawKey: string;
    connector: Record<string, unknown>;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [testingKey, setTestingKey] = useState(false);
  const [manualTestKey, setManualTestKey] = useState('');
  const [keyTestResult, setKeyTestResult] = useState<string | null>(null);
  const [copiedApiPath, setCopiedApiPath] = useState<string | null>(null);

  // Live Watchdog health report state
  const [watchdog, setWatchdog] = useState<WatchdogReportState | null>(null);
  const [loadingWatchdog, setLoadingWatchdog] = useState(false);

  useEffect(() => {
    setDraft(config);
  }, [config]);

  const showNotice = useCallback((text: string, kind: 'ok' | 'err' = 'ok') => {
    setNotice({ kind, text });
  }, []);

  const adminFetch = useCallback(
    async (url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${authToken}`);
      if (init.body && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      const res = await fetch(url, { ...init, headers });
      if (res.status === 401) {
        onUnauthorized();
        throw new Error('انتهت جلسة الدخول');
      }
      return res;
    },
    [authToken, onUnauthorized]
  );

  const loadAndroidManifest = useCallback(async () => {
    try {
      const res = await fetch('/api/android/config');
      if (res.ok) {
        const data = (await res.json()) as AndroidRemoteManifest;
        setManifest(data);
      }
    } catch {
      // ignore
    }
  }, []);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const res = await adminFetch('/api/admin/overview');
      if (res.ok) {
        const data = (await res.json()) as AdminOverview;
        setOverview(data);
      }
    } catch {
      // handled silently or by onUnauthorized
    } finally {
      setLoadingOverview(false);
    }
  }, [adminFetch]);

  const loadItemServers = useCallback(
    async (id: string, kind: 'channel' | 'vod', refresh = false) => {
      if (!id.trim()) return;
      setLoadingServers(true);
      try {
        const res = await adminFetch(
          `/api/admin/item-servers?id=${encodeURIComponent(id.trim())}&kind=${kind}&refresh=${refresh ? '1' : '0'}`
        );
        const data = (await res.json()) as ItemServersState & { error?: string };
        if (!res.ok) {
          showNotice(data.error || 'تعذر جلب السيرفرات', 'err');
          return;
        }
        setItemServers(data);
      } catch {
        showNotice('تعذر الاتصال بالخادم لجلب السيرفرات', 'err');
      } finally {
        setLoadingServers(false);
      }
    },
    [adminFetch, showNotice]
  );

  const loadWatchdog = useCallback(async () => {
    setLoadingWatchdog(true);
    try {
      const res = await fetch('/api/watchdog/report', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as WatchdogReportState;
        setWatchdog(data);
      }
    } catch {
      // non-fatal
    } finally {
      setLoadingWatchdog(false);
    }
  }, []);

  const loadAppKeys = useCallback(async () => {
    try {
      const res = await adminFetch('/api/admin/app-keys');
      if (res.ok) {
        const data = (await res.json()) as {
          envKeyConfigured?: boolean;
          keys?: Array<{
            id: string;
            name: string;
            prefix: string;
            createdAt: string;
            lastUsedAt: string | null;
            requestCount: number;
            active: boolean;
          }>;
        };
        if (Array.isArray(data.keys)) setAppKeys(data.keys);
        setEnvKeyConfigured(Boolean(data.envKeyConfigured));
      }
    } catch {
      // handled cleanly
    }
  }, [adminFetch]);

  useEffect(() => {
    void loadAndroidManifest();
    void loadOverview();
    void loadAppKeys();
    void loadWatchdog();
  }, [config.updatedAt, loadAndroidManifest, loadOverview, loadAppKeys, loadWatchdog]);

  const handleSave = async () => {
    setSaving(true);
    setNotice(null);
    try {
      const res = await adminFetch('/api/control-panel', {
        method: 'POST',
        body: JSON.stringify(draft),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          config: ControlPanelConfig;
          manifest: AndroidRemoteManifest;
        };
        onConfigUpdated(data.config);
        setManifest(data.manifest);
        if (data.config.androidApp.serverBaseUrl) {
          pushAndroidServerBaseUrl(data.config.androidApp.serverBaseUrl);
        } else {
          triggerAndroidRemoteSync();
        }
        showNotice('تم حفظ الإعدادات وتحديث تطبيق الأندرويد بنجاح.');
      } else {
        showNotice('تعذر حفظ الإعدادات حالياً.', 'err');
      }
    } catch {
      showNotice('تعذر الاتصال بالخادم لحفظ الإعدادات.', 'err');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleOnlyWorking = async (enabled: boolean) => {
    try {
      const res = await adminFetch('/api/admin/overrides/settings', {
        method: 'POST',
        body: JSON.stringify({ onlyWorkingServers: enabled }),
      });
      if (res.ok) {
        showNotice(
          enabled
            ? 'تم تفعيل إظهار السيرفرات الشغّالة فقط في المشغل.'
            : 'تم إظهار كافة السيرفرات المتاحة بما فيها الاحتياطية.'
        );
        await loadOverview();
      }
    } catch {
      showNotice('تعذر تحديث خيار السيرفرات الشغّالة.', 'err');
    }
  };

  const handleAutoHeal = async () => {
    setHealing(true);
    setNotice(null);
    try {
      const res = await adminFetch('/api/admin/auto-heal', { method: 'POST' });
      const data = (await res.json()) as {
        ok?: boolean;
        beinResult?: { total: number; warmed: number; withServers: number };
        vodResult?: { seriesChecked: number; moviesChecked: number; workingServersTotal: number };
        error?: string;
      };
      if (!res.ok) {
        showNotice(data.error || 'تعذر تنفيذ الفحص والاستبدال.', 'err');
        return;
      }
      await loadOverview();
      showNotice(
        `تم فحص واستبدال الروابط: beIN (${data.beinResult?.withServers ?? 0}/${data.beinResult?.total ?? 0} قناة شغالة) · مسلسلات (${data.vodResult?.seriesChecked ?? 0}) · أفلام (${data.vodResult?.moviesChecked ?? 0}).`
      );
    } catch {
      showNotice('تعذر الاتصال أثناء الفحص التلقائي.', 'err');
    } finally {
      setHealing(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncing(true);
    try {
      await onForceFullSync();
      await loadAndroidManifest();
      await loadOverview();
      showNotice('تم تحديث جميع الباقات والقنوات والمسلسلات.');
    } catch {
      showNotice('تعذر إتمام المزامنة حالياً.', 'err');
    } finally {
      setSyncing(false);
    }
  };

  const handlePurgeAllCache = async () => {
    setPurging(true);
    setNotice(null);
    try {
      const res = await adminFetch('/api/cache/purge', { method: 'POST' });
      if (!res.ok) {
        showNotice('تعذر مسح الكاش حالياً.', 'err');
        return;
      }
      await onForceFullSync();
      await loadAndroidManifest();
      await loadOverview();
      showNotice('تم مسح الكاش بالكامل وإعادة جلب جميع السيرفرات والقنوات والمسلسلات.');
    } catch {
      showNotice('تعذر الاتصال بالخادم أثناء مسح الكاش.', 'err');
    } finally {
      setPurging(false);
    }
  };

  const handleChannelAction = async (
    action: 'hide' | 'delete' | 'restore' | 'rename' | 'recheck' | 'remove-custom',
    channelId: string,
    extra: Record<string, unknown> = {}
  ) => {
    try {
      const res = await adminFetch('/api/admin/channels/action', {
        method: 'POST',
        body: JSON.stringify({ action, channelId, ...extra }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        workingCount?: number;
        sourcesCount?: number;
      };
      if (!res.ok) {
        showNotice(data.error || 'تعذر تنفيذ الإجراء', 'err');
        return;
      }
      setRenamingId(null);
      await loadOverview();
      if (action === 'recheck') {
        showNotice(`تم فحص القناة: ${data.workingCount ?? 0} سيرفر شغّال من أصل ${data.sourcesCount ?? 0}.`);
      } else {
        showNotice('تم تحديث حالة القناة بنجاح.');
      }
    } catch {
      showNotice('فشل الاتصال أثناء تعديل القناة.', 'err');
    }
  };

  const handleAddCustomChannel = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!newChName.trim()) {
      showNotice('أدخل اسم القناة أولاً.', 'err');
      return;
    }
    try {
      const res = await adminFetch('/api/admin/channels/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'add',
          name: newChName.trim(),
          topicId: newChTopic.trim() || 'hot_now',
          type: newChType,
          logoUrl: newChLogo.trim() || undefined,
          initialServerUrl: newChUrl.trim() || undefined,
          initialServerFormat: newChFormat,
          initialServerTag: newChTag.trim() || 'HD',
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        showNotice(data.error || 'تعذر إضافة القناة', 'err');
        return;
      }
      setNewChName('');
      setNewChLogo('');
      setNewChUrl('');
      await loadOverview();
      showNotice('تمت إضافة القناة الجديدة بنجاح وتظهر الآن للمشاهدين.');
    } catch {
      showNotice('تعذر الاتصال أثناء إضافة القناة.', 'err');
    }
  };

  const handleVodAction = async (
    action: 'hide' | 'delete' | 'restore' | 'rename' | 'recheck',
    itemId: string,
    extra: Record<string, unknown> = {}
  ) => {
    try {
      const res = await adminFetch('/api/admin/vod/action', {
        method: 'POST',
        body: JSON.stringify({ action, itemId, ...extra }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string; sourcesCount?: number };
      if (!res.ok) {
        showNotice(data.error || 'تعذر تنفيذ إجراء العمل', 'err');
        return;
      }
      setRenamingVodId(null);
      await loadOverview();
      if (action === 'recheck') {
        showNotice(`تم فحص وتحديث العمل (${data.sourcesCount ?? 0} سيرفر).`);
      } else {
        showNotice('تم تحديث حالة العمل بنجاح.');
      }
    } catch {
      showNotice('تعذر الاتصال أثناء تعديل العمل.', 'err');
    }
  };

  const handleServerAction = async (
    action: 'hide' | 'restore' | 'remove-custom' | 'replace-all',
    serverId?: string
  ) => {
    try {
      const res = await adminFetch('/api/admin/servers/action', {
        method: 'POST',
        body: JSON.stringify({
          action,
          itemId: serverTargetId.trim(),
          kind: serverTargetKind,
          serverId,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        showNotice(data.error || 'تعذر تعديل السيرفر', 'err');
        return;
      }
      await loadItemServers(serverTargetId, serverTargetKind, false);
      await loadOverview();
      showNotice(
        action === 'replace-all'
          ? 'تم إعادة جلب كافة السيرفرات من المصدر الرئيسي واستبدال التالف منها.'
          : 'تم تحديث قائمة السيرفرات بنجاح.'
      );
    } catch {
      showNotice('تعذر الاتصال أثناء تعديل السيرفر.', 'err');
    }
  };

  const handleAddOrReplaceServer = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!serverTargetId.trim() || !customSrvUrl.trim()) {
      showNotice('حدد القناة/العمل وأدخل رابط السيرفر.', 'err');
      return;
    }
    try {
      const res = await adminFetch('/api/admin/servers/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'add-replace',
          itemId: serverTargetId.trim(),
          kind: serverTargetKind,
          url: customSrvUrl.trim(),
          label: customSrvLabel.trim() || undefined,
          tag: customSrvTag.trim() || undefined,
          format: customSrvFormat,
          replaceOriginalId: replaceTargetSrvId,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        showNotice(data.error || 'رابط السيرفر غير صالح أو غير مسموح', 'err');
        return;
      }
      setCustomSrvUrl('');
      setCustomSrvLabel('');
      setReplaceTargetSrvId(undefined);
      await loadItemServers(serverTargetId, serverTargetKind, false);
      await loadOverview();
      showNotice(
        replaceTargetSrvId
          ? 'تم استبدال السيرفر بالرابط الجديد وإخفاء الرابط الأصلي.'
          : 'تم إضافة السيرفر المخصص بنجاح (مع تشفير الرابط تلقائياً).'
      );
    } catch {
      showNotice('تعذر الاتصال أثناء حفظ السيرفر المخصص.', 'err');
    }
  };

  const handleBlockHost = async (host: string, block: boolean) => {
    if (!host.trim()) return;
    try {
      const res = await adminFetch('/api/admin/overrides/settings', {
        method: 'POST',
        body: JSON.stringify(block ? { blockHost: host.trim() } : { unblockHost: host.trim() }),
      });
      if (res.ok) {
        setNewBlockedHost('');
        await loadOverview();
        if (itemServers) {
          await loadItemServers(serverTargetId, serverTargetKind, false);
        }
        showNotice(block ? `تم حظر النطاق ${host} عالمياً.` : `تم فك الحظر عن ${host}.`);
      }
    } catch {
      showNotice('تعذر تعديل قائمة النطاقات المحظورة.', 'err');
    }
  };

  const handleResetOverrides = async () => {
    try {
      const res = await adminFetch('/api/admin/overrides/settings', {
        method: 'POST',
        body: JSON.stringify({ resetAll: true }),
      });
      if (res.ok) {
        await loadOverview();
        showNotice('تمت استعادة كافة القنوات والسيرفرات والأعمال الأصلية.');
      }
    } catch {
      showNotice('تعذر إعادة التعيين.', 'err');
    }
  };

  const openServersFor = (id: string, kind: 'channel' | 'vod') => {
    setServerTargetId(id);
    setServerTargetKind(kind);
    setReplaceTargetSrvId(undefined);
    setActiveTab('servers');
    void loadItemServers(id, kind, false);
  };

  const filteredChannels = useMemo(() => {
    const list = overview?.channels || [];
    const q = channelQuery.trim().toLowerCase();
    return list.filter((c) => {
      if (channelFilter === 'active' && (c.isHidden || c.isDeleted)) return false;
      if (channelFilter === 'hidden' && !c.isHidden && !c.isDeleted) return false;
      if (channelFilter === 'custom' && !c.isCustom) return false;
      if (q && !c.name.toLowerCase().includes(q) && !c.id.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [overview?.channels, channelQuery, channelFilter]);

  const filteredVod = useMemo(() => {
    const list = overview?.vodItems || [];
    const q = vodQuery.trim().toLowerCase();
    return list.filter((v) => {
      if (vodFilter === 'series' && !v.isSeries) return false;
      if (vodFilter === 'movies' && v.isSeries) return false;
      if (vodFilter === 'hidden' && !v.isHidden && !v.isDeleted) return false;
      if (q && !v.name.toLowerCase().includes(q) && !v.id.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [overview?.vodItems, vodQuery, vodFilter]);

  const androidConfigUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/android/config`
      : '/api/android/config';

  const handleCopyEndpoint = async () => {
    try {
      await navigator.clipboard.writeText(androidConfigUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleCreateAppKey = async () => {
    setCreatingKey(true);
    setKeyTestResult(null);
    const trimmedCustom = newCustomKey.trim();
    try {
      const res = await adminFetch('/api/admin/app-keys', {
        method: 'POST',
        body: JSON.stringify({
          name: newKeyName,
          ...(trimmedCustom ? { customKey: trimmedCustom } : {}),
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        rawKey?: string;
        connector?: Record<string, unknown>;
        keys?: typeof appKeys;
        envKeyConfigured?: boolean;
        error?: string;
      };
      if (!res.ok || !data.rawKey || !data.connector) {
        showNotice(data.error || 'تعذر توليد مفتاح API', 'err');
        return;
      }
      setIssuedSecret({ rawKey: data.rawKey, connector: data.connector });
      setNewCustomKey('');
      if (Array.isArray(data.keys)) setAppKeys(data.keys);
      if (typeof data.envKeyConfigured === 'boolean') setEnvKeyConfigured(data.envKeyConfigured);
      showNotice(
        trimmedCustom
          ? 'تم حفظ المفتاح المخصص (مشفّر بـ scrypt) وتوليد ملف الربط الشامل.'
          : 'تم توليد مفتاح API حقيقي وملف الربط الشامل بنجاح.'
      );
    } catch {
      showNotice('تعذر الاتصال بالخادم لتوليد المفتاح.', 'err');
    } finally {
      setCreatingKey(false);
    }
  };

  const handleDeleteAppKey = async (id: string) => {
    try {
      const res = await adminFetch(`/api/admin/app-keys/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = (await res.json()) as {
        keys?: typeof appKeys;
        envKeyConfigured?: boolean;
        error?: string;
      };
      if (!res.ok) {
        showNotice(data.error || 'تعذر حذف المفتاح', 'err');
        return;
      }
      if (Array.isArray(data.keys)) setAppKeys(data.keys);
      if (typeof data.envKeyConfigured === 'boolean') setEnvKeyConfigured(data.envKeyConfigured);
      showNotice('تم إبطال وحذف مفتاح API.');
    } catch {
      showNotice('تعذر حذف المفتاح حالياً.', 'err');
    }
  };

  const handleTestApiKey = async (keyOverride?: string) => {
    const keyToTest = (keyOverride ?? issuedSecret?.rawKey ?? manualTestKey).trim();
    if (!keyToTest) return;
    setTestingKey(true);
    setKeyTestResult(null);
    const start = performance.now();
    try {
      const res = await fetch('/api/app/v1/bundle', {
        headers: { 'X-API-Key': keyToTest },
        cache: 'no-store',
      });
      const elapsed = Math.round(performance.now() - start);
      const data = (await res.json()) as {
        ok?: boolean;
        home?: { featuredChannels?: unknown[]; latestSeries?: unknown[]; latestMovies?: unknown[] };
        tvTopics?: unknown[];
        vodTopics?: unknown[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setKeyTestResult(data.error || `فشل التحقق (${res.status})`);
        return;
      }
      const chCount = data.home?.featuredChannels?.length || 0;
      const vodCount =
        (data.home?.latestSeries?.length || 0) + (data.home?.latestMovies?.length || 0);
      const topicsCount = data.tvTopics?.length || 0;
      const vodTopicsCount = data.vodTopics?.length || 0;
      setKeyTestResult(
        `X-API-Key يعمل بنجاح (${elapsed}ms) — نقل ${topicsCount} تصنيف بث، ${vodTopicsCount} قسم VOD، ${chCount} قناة مميزة، ${vodCount} فيلم/مسلسل`
      );
    } catch {
      setKeyTestResult('تعذر اختبار الاتصال بنقطة المزامنة');
    } finally {
      setTestingKey(false);
    }
  };

  const handleCopyApiPath = async (apiPath: string) => {
    const fullUrl =
      typeof window !== 'undefined' ? `${window.location.origin}${apiPath}` : apiPath;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopiedApiPath(apiPath);
      setTimeout(() => setCopiedApiPath(null), 1800);
    } catch {
      // ignore
    }
  };

  const handleDownloadConnectorFile = () => {
    if (!issuedSecret?.connector) return;
    const blob = new Blob([JSON.stringify(issuedSecret.connector, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'meme-app-connector.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const tabs: Array<{ id: AdminTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'نظرة عامة والأتمتة', icon: <Activity className="h-4 w-4" /> },
    { id: 'channels', label: 'إدارة القنوات', icon: <Tv className="h-4 w-4" /> },
    { id: 'servers', label: 'السيرفرات والاستبدال', icon: <Server className="h-4 w-4" /> },
    { id: 'vod', label: 'المسلسلات والأفلام', icon: <Film className="h-4 w-4" /> },
    { id: 'android', label: 'ربط التطبيق و API', icon: <Smartphone className="h-4 w-4" /> },
  ];

  const hiddenSet = new Set(itemServers?.hiddenServerIds || []);
  const postersCount = overview?.posters.cachedCount ?? overview?.posters.totalCached ?? 0;

  return (
    <div className="px-4 sm:px-0 space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#121218] border border-[#E50914]/30 p-4 sm:p-5 shadow-[0_0_32px_-16px_rgba(229,9,20,0.55)]">
        <div>
          <h1 className="font-display text-lg sm:text-xl font-extrabold text-white">
            لوحة تحكم ايلين EILEEN
          </h1>
          <p className="mt-0.5 text-xs text-zinc-400">
            تحكم شامل في القنوات والسيرفرات والأفلام والمسلسلات — إخفاء، حذف، استبدال، وفحص تلقائي صامت.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onBackToApp}
            className="flex h-10 items-center gap-1.5 rounded-xl bg-white/8 border border-white/10 px-3.5 text-xs font-bold text-zinc-200 hover:bg-white/15"
          >
            <ArrowRight className="h-4 w-4" />
            <span>البث المباشر</span>
          </button>

          <button
            type="button"
            onClick={() => void handleAutoHeal()}
            disabled={healing || syncing || purging}
            className="flex h-10 items-center gap-1.5 rounded-xl bg-[#E50914] px-4 text-xs font-bold text-white shadow-[0_0_18px_-6px_rgba(229,9,20,0.9)] hover:bg-[#FF1F2D] disabled:opacity-50"
          >
            <Sparkles className={`h-4 w-4 ${healing ? 'animate-pulse' : ''}`} />
            <span>{healing ? 'جارٍ الفحص والاستبدال...' : 'فحص واستبدال التالف الآن'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleSyncNow()}
            disabled={syncing || purging || healing}
            className="flex h-10 items-center gap-1.5 rounded-xl bg-[#0B0B10] border border-white/12 px-3.5 text-xs font-bold text-zinc-200 hover:bg-white/10 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin text-[#FF3B47]' : ''}`} />
            <span>مزامنة</span>
          </button>

          <button
            type="button"
            onClick={onLogout}
            className="flex h-10 items-center gap-1.5 rounded-xl bg-red-500/15 border border-red-400/25 px-3 text-xs font-bold text-red-200 hover:bg-red-500/25"
          >
            <LogOut className="h-4 w-4" />
            <span>خروج</span>
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1">
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveTab(tab.id);
                if (tab.id === 'servers' && !itemServers) {
                  void loadItemServers(serverTargetId, serverTargetKind, false);
                }
              }}
              className={`flex shrink-0 items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-bold transition-all ${
                active
                  ? 'border-[#FF1F2D] bg-[#E50914] text-white shadow-[0_0_18px_-6px_rgba(229,9,20,0.85)]'
                  : 'border-white/10 bg-[#121218] text-zinc-300 hover:border-[#E50914]/50 hover:text-white'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {notice && (
        <div
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs font-semibold ${
            notice.kind === 'err'
              ? 'border-[#FF1F2D]/45 bg-[#E50914]/12 text-red-200'
              : 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-current opacity-70 hover:opacity-100"
            aria-label="إغلاق التنبيه"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* TAB 1: Overview & Automation */}
      {activeTab === 'overview' && (
        <div className="space-y-5">
          {/* Metrics Grid */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              {
                label: 'السيرفرات الشغّالة',
                val: `${overview?.streamRegistry.healthyServers ?? 0} / ${overview?.streamRegistry.totalServers ?? 0}`,
                accent: 'text-emerald-400',
              },
              {
                label: 'القنوات المرصودة',
                val: overview?.channels.length ?? overview?.catalog.channelsCount ?? 0,
                accent: 'text-white',
              },
              {
                label: 'حلقات المسلسلات',
                val: overview?.vodRegistry.totalEpisodes ?? 0,
                accent: 'text-white',
              },
              {
                label: 'سيرفرات VOD الشغّالة',
                val: overview?.vodRegistry.workingServers ?? 0,
                accent: 'text-[#FF5560]',
              },
              {
                label: 'البوسترات المحفوظة',
                val: postersCount,
                accent: 'text-white',
              },
              {
                label: 'تعديلات الإدارة',
                val:
                  (overview?.overridesSummary.customServersCount ?? 0) +
                  (overview?.overridesSummary.hiddenChannelsCount ?? 0) +
                  (overview?.overridesSummary.deletedChannelsCount ?? 0) +
                  (overview?.overridesSummary.hiddenVodCount ?? 0) +
                  (overview?.overridesSummary.deletedVodCount ?? 0),
                accent: 'text-amber-300',
              },
            ].map((card) => (
              <div
                key={card.label}
                className="rounded-2xl bg-[#121218] border border-white/8 p-4"
              >
                <div className="text-[11px] text-zinc-400">{card.label}</div>
                <div className={`mt-1 font-mono-num text-lg font-extrabold ${card.accent}`}>
                  {loadingOverview && !overview ? '...' : card.val}
                </div>
              </div>
            ))}
          </div>

          {/* Live Watchdog & Stream Health Card */}
          <section className="rounded-2xl bg-[#121218] border border-white/8 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/8 pb-3">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-emerald-400" />
                <div>
                  <h2 className="font-display text-sm font-bold text-white">
                    مراقبة الجودة واستقرار السيرفرات (Watchdog)
                  </h2>
                  <p className="text-[11px] text-zinc-400">
                    {watchdog?.updatedAt
                      ? `آخر تقرير: ${new Date(watchdog.updatedAt).toLocaleString('ar-EG')} · الدورة #${watchdog.cycle}`
                      : 'لا يوجد تقرير مراقبة محفوظ بعد — شغّل أداة المراقبة لقوائم HLS/DASH/M3U المصرح بها.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void loadWatchdog()}
                disabled={loadingWatchdog}
                className="flex h-9 items-center gap-1.5 rounded-xl bg-white/8 border border-white/12 px-3 text-xs font-bold text-zinc-200 hover:bg-white/15 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingWatchdog ? 'animate-spin' : ''}`} />
                <span>تحديث التقرير</span>
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              <div className="rounded-xl bg-[#08080C] border border-white/8 p-3">
                <div className="text-[11px] text-zinc-400">سيرفرات سليمة</div>
                <div className="mt-1 font-mono-num text-base font-extrabold text-emerald-400">
                  {watchdog?.summary.healthyServers ?? 0}
                </div>
              </div>
              <div className="rounded-xl bg-[#08080C] border border-white/8 p-3">
                <div className="text-[11px] text-zinc-400">سيرفرات متدهورة</div>
                <div className="mt-1 font-mono-num text-base font-extrabold text-amber-300">
                  {watchdog?.summary.degradedServers ?? 0}
                </div>
              </div>
              <div className="rounded-xl bg-[#08080C] border border-white/8 p-3">
                <div className="text-[11px] text-zinc-400">سيرفرات متوقفة</div>
                <div className="mt-1 font-mono-num text-base font-extrabold text-rose-400">
                  {watchdog?.summary.downServers ?? 0}
                </div>
              </div>
              <div className="rounded-xl bg-[#08080C] border border-white/8 p-3">
                <div className="text-[11px] text-zinc-400">متوسط الاستجابة (P50)</div>
                <div className="mt-1 font-mono-num text-base font-extrabold text-white">
                  {watchdog?.summary.p50LatencyMs ?? 0} ms
                </div>
              </div>
              <div className="rounded-xl bg-[#08080C] border border-white/8 p-3">
                <div className="text-[11px] text-zinc-400">أبطأ 5% (P95)</div>
                <div className="mt-1 font-mono-num text-base font-extrabold text-zinc-200">
                  {watchdog?.summary.p95LatencyMs ?? 0} ms
                </div>
              </div>
            </div>

            {watchdog?.summary.maxTierCounts &&
              Object.keys(watchdog.summary.maxTierCounts).length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <span className="text-zinc-400">توزيع أعلى الجودات:</span>
                  {Object.entries(watchdog.summary.maxTierCounts).map(([tier, count]) => (
                    <span
                      key={tier}
                      className="rounded-lg bg-white/8 border border-white/10 px-2 py-0.5 font-mono-num font-bold text-zinc-100"
                    >
                      {tier.toUpperCase()}: {count}
                    </span>
                  ))}
                </div>
              )}

            <div
              dir="ltr"
              className="rounded-xl bg-[#050507] border border-white/8 px-3 py-2 font-mono-num text-[11px] text-zinc-300 overflow-x-auto"
            >
              python3 scripts/meme_channel_watchdog.py --interval 15 --playlist &lt;authorized.m3u&gt;
            </div>
          </section>

          {/* Only Working Servers Master Toggle */}
          <div className="rounded-2xl bg-[#121218] border border-emerald-500/30 p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1 max-w-2xl">
              <div className="flex items-center gap-2 text-sm font-extrabold text-white">
                <Shield className="h-4 w-4 text-emerald-400" />
                <span>إظهار السيرفرات الشغّالة والمفحوصة فقط في المشغل</span>
              </div>
              <p className="text-xs text-zinc-400">
                عند التفعيل، يتم إخفاء أي سيرفر بطيء أو متوقف تلقائياً من واجهة المشغل، ويُستبدل فوراً بسيرفر شغّال من المصدر الرئيسي.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                void handleToggleOnlyWorking(!(overview?.overrides.onlyWorkingServers ?? true))
              }
              className={`flex h-11 items-center gap-2 rounded-xl px-5 text-xs font-bold transition-all ${
                (overview?.overrides.onlyWorkingServers ?? true)
                  ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                  : 'bg-white/10 text-zinc-200 hover:bg-white/20'
              }`}
            >
              {(overview?.overrides.onlyWorkingServers ?? true) ? (
                <>
                  <Check className="h-4 w-4" />
                  <span>مفعّل — شغّال فقط</span>
                </>
              ) : (
                <span>غير مفعّل (إظهار الكل)</span>
              )}
            </button>
          </div>

          {/* Core Stream & Sync Settings */}
          <section className="rounded-2xl bg-[#121218] border border-white/8 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/8 pb-3">
              <div className="flex items-center gap-2">
                <Sliders className="h-4 w-4 text-[#FF3B47]" />
                <h2 className="font-display text-sm font-bold text-white">
                  إعدادات البث والأتمتة الصامتة
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handlePurgeAllCache()}
                  disabled={purging || syncing}
                  className="flex h-9 items-center gap-1.5 rounded-xl bg-amber-500/15 border border-amber-400/30 px-3 text-xs font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{purging ? 'جارٍ التنظيف...' : 'مسح الكاش وتحديث الكل'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleResetOverrides()}
                  className="flex h-9 items-center gap-1.5 rounded-xl bg-white/8 border border-white/12 px-3 text-xs font-bold text-zinc-200 hover:bg-white/15"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>استعادة كل المخفي</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={saving}
                  className="flex h-9 items-center gap-1.5 rounded-xl bg-[#E50914] px-4 text-xs font-bold text-white hover:bg-[#FF1F2D] disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>{saving ? 'جارٍ الحفظ...' : 'حفظ وتطبيق'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <label className="space-y-1.5 block">
                <span className="text-xs font-semibold text-zinc-300">كود التفعيل التلقائي</span>
                <input
                  type="text"
                  dir="ltr"
                  value={draft.fgCode}
                  onChange={(e) => setDraft({ ...draft, fgCode: e.target.value })}
                  className="w-full rounded-xl bg-[#08080C] border border-white/12 px-3.5 py-2.5 text-sm font-mono-num text-white focus:outline-none focus:ring-2 focus:ring-[#E50914]"
                />
              </label>

              <label className="space-y-1.5 block">
                <span className="text-xs font-semibold text-zinc-300">فترة المزامنة التلقائية</span>
                <select
                  value={draft.syncIntervalSeconds}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      syncIntervalSeconds: Number.parseInt(e.target.value, 10) || 60,
                    })
                  }
                  className="w-full rounded-xl bg-[#08080C] border border-white/12 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-[#E50914]"
                >
                  <option value={30}>كل 30 ثانية</option>
                  <option value={60}>كل دقيقة (موصى به)</option>
                  <option value={120}>كل دقيقتين</option>
                  <option value={300}>كل 5 دقائق</option>
                </select>
              </label>

              <label className="space-y-1.5 block">
                <span className="text-xs font-semibold text-zinc-300">الجودة الافتراضية</span>
                <select
                  value={draft.defaultQuality}
                  onChange={(e) =>
                    setDraft({ ...draft, defaultQuality: e.target.value as QualityPreset })
                  }
                  className="w-full rounded-xl bg-[#08080C] border border-white/12 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-[#E50914]"
                >
                  <option value="auto">تلقائي (يتكيف مع سرعة الإنترنت)</option>
                  <option value="high">عالية (HD / Full HD / 4K)</option>
                  <option value="medium">متوسطة (متوازنة)</option>
                  <option value="low">منخفضة (للإنترنت البطيء)</option>
                </select>
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
              {[
                {
                  key: 'autoSyncEnabled' as const,
                  title: 'تحديث القنوات و beIN Sports والمسلسلات تلقائياً',
                  desc: 'فحص صامت كل 25 ثانية لبي إن سبورت وكل 90 ثانية للمسلسلات والأفلام.',
                },
                {
                  key: 'hideStreamUrls' as const,
                  title: 'تشفير وإخفاء روابط البث المباشرة',
                  desc: 'تشغيل كافة القنوات والسيرفرات المخصصة عبر مسارات مشفرة /api/s/...',
                },
                {
                  key: 'antiFreezeEnabled' as const,
                  title: 'منع التجمّد والتبديل التلقائي السريع',
                  desc: 'تحويل فوري لأسرع سيرفر شغّال عند توقف الصوت أو الصورة.',
                },
                {
                  key: 'vodEnabled' as const,
                  title: 'تفعيل قسم المسلسلات والأفلام (VOD)',
                  desc: 'جلب الحلقات وتحديث السيرفرات والبوسترات الرسمية تلقائياً.',
                },
              ].map((item) => (
                <label
                  key={item.key}
                  className="flex items-start justify-between gap-3 rounded-xl bg-[#08080C] border border-white/8 p-3.5 cursor-pointer hover:border-[#E50914]/45 transition-colors"
                >
                  <div>
                    <div className="text-xs font-bold text-white">{item.title}</div>
                    <div className="mt-0.5 text-[11px] text-zinc-400">{item.desc}</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft[item.key]}
                    onChange={(e) => setDraft({ ...draft, [item.key]: e.target.checked })}
                    className="mt-1 h-4 w-4 accent-[#E50914] shrink-0"
                  />
                </label>
              ))}
            </div>

            {status && (
              <div className="text-[11px] text-zinc-400 pt-1">
                الباقات النشطة: تلفزيون {status.tvTopicsCount} · إذاعة {status.radioTopicsCount} · VOD {status.vodTopicsCount}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: Channels Management */}
      {activeTab === 'channels' && (
        <div className="space-y-5">
          {/* Add Custom Channel Form */}
          <form
            onSubmit={(e) => void handleAddCustomChannel(e)}
            className="rounded-2xl bg-[#121218] border border-white/10 p-4 sm:p-5 space-y-3"
          >
            <div className="flex items-center gap-2 text-sm font-bold text-white">
              <Plus className="h-4 w-4 text-[#FF3B47]" />
              <span>إضافة قناة جديدة مخصصة</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <input
                type="text"
                placeholder="اسم القناة (مثال: ايلين سبورت 1)"
                value={newChName}
                onChange={(e) => setNewChName(e.target.value)}
                className="rounded-xl bg-[#08080C] border border-white/12 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
              />
              <input
                type="text"
                dir="ltr"
                placeholder="الباقة (مثال: bein_sport أو hot_now)"
                value={newChTopic}
                onChange={(e) => setNewChTopic(e.target.value)}
                className="rounded-xl bg-[#08080C] border border-white/12 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
              />
              <select
                value={newChType}
                onChange={(e) => setNewChType(e.target.value as 'tv' | 'radio')}
                className="rounded-xl bg-[#08080C] border border-white/12 px-3 py-2 text-xs text-white focus:outline-none focus:ring-2 focus:ring-[#E50914]"
              >
                <option value="tv">تلفزيون</option>
                <option value="radio">إذاعة</option>
              </select>
              <input
                type="url"
                dir="ltr"
                placeholder="رابط الشعار (اختياري https://...)"
                value={newChLogo}
                onChange={(e) => setNewChLogo(e.target.value)}
                className="rounded-xl bg-[#08080C] border border-white/12 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <input
                type="url"
                dir="ltr"
                placeholder="رابط البث الأول (HLS .m3u8 / DASH / MP4 / IFRAME)"
                value={newChUrl}
                onChange={(e) => setNewChUrl(e.target.value)}
                className="lg:col-span-2 rounded-xl bg-[#08080C] border border-white/12 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
              />
              <select
                value={newChFormat}
                onChange={(e) => setNewChFormat(e.target.value as StreamSource['format'])}
                className="rounded-xl bg-[#08080C] border border-white/12 px-3 py-2 text-xs text-white focus:outline-none focus:ring-2 focus:ring-[#E50914]"
              >
                <option value="hls">HLS (m3u8)</option>
                <option value="dash">DASH (mpd)</option>
                <option value="direct">MP4 مباشر</option>
                <option value="iframe">IFRAME ويب</option>
                <option value="audio">AUDIO إذاعة</option>
              </select>
              <input
                type="text"
                dir="ltr"
                placeholder="الشارة (4K / FHD / HD)"
                value={newChTag}
                onChange={(e) => setNewChTag(e.target.value)}
                className="rounded-xl bg-[#08080C] border border-white/12 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
              />
              <button
                type="submit"
                className="flex h-9 items-center justify-center gap-1.5 rounded-xl bg-[#E50914] px-4 text-xs font-bold text-white hover:bg-[#FF1F2D]"
              >
                <Plus className="h-4 w-4" />
                <span>إضافة القناة</span>
              </button>
            </div>
          </form>

          {/* Search & Filter */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
              <input
                type="text"
                placeholder="ابحث باسم القناة أو المعرّف..."
                value={channelQuery}
                onChange={(e) => setChannelQuery(e.target.value)}
                className="w-full rounded-xl bg-[#121218] border border-white/10 py-2.5 pr-9 pl-3 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
              />
            </div>
            {(
              [
                { id: 'all', label: 'الكل' },
                { id: 'active', label: 'الظاهرة' },
                { id: 'hidden', label: 'المخفية/المحذوفة' },
                { id: 'custom', label: 'المضافة يدوياً' },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setChannelFilter(f.id)}
                className={`rounded-xl px-3.5 py-2 text-xs font-bold border transition-colors ${
                  channelFilter === f.id
                    ? 'border-[#E50914] bg-[#E50914]/20 text-white'
                    : 'border-white/10 bg-[#121218] text-zinc-400 hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {/* Channels List */}
          <div className="rounded-2xl bg-[#121218] border border-white/8 divide-y divide-white/6 overflow-hidden">
            {filteredChannels.length === 0 ? (
              <div className="p-8 text-center text-xs text-zinc-400">
                لا توجد قنوات مطابقة حالياً. جرّب «فحص واستبدال التالف الآن» لتحديث القائمة.
              </div>
            ) : (
              filteredChannels.slice(0, 120).map((ch) => (
                <div
                  key={ch.id}
                  className="flex flex-wrap items-center justify-between gap-3 p-3.5 hover:bg-white/[0.03] transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    {ch.logoUrl ? (
                      <img
                        src={ch.logoUrl}
                        alt={ch.name}
                        className="h-10 w-10 rounded-lg bg-[#08080C] object-contain p-1 border border-white/8 shrink-0"
                      />
                    ) : (
                      <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#08080C] border border-white/8 text-zinc-500 shrink-0">
                        <Tv className="h-4 w-4" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      {renamingId === ch.id ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            className="w-full max-w-[240px] rounded-lg bg-[#08080C] border border-[#E50914] px-2.5 py-1 text-xs text-white"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              void handleChannelAction('rename', ch.id, { name: renameDraft })
                            }
                            className="rounded-lg bg-emerald-500 px-2.5 py-1 text-[11px] font-bold text-slate-950"
                          >
                            حفظ
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingId(null)}
                            className="rounded-lg bg-white/10 px-2 py-1 text-[11px] text-zinc-300"
                          >
                            إلغاء
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-xs font-bold text-white">{ch.name}</span>
                          {ch.isCustom && (
                            <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-bold text-sky-300">
                              مخصصة
                            </span>
                          )}
                          {ch.isHidden && (
                            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                              مخفية
                            </span>
                          )}
                          {ch.isDeleted && (
                            <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] font-bold text-red-300">
                              محذوفة
                            </span>
                          )}
                        </div>
                      )}
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                        <span dir="ltr" className="font-mono-num truncate max-w-[200px]">
                          {ch.id}
                        </span>
                        <span className="text-emerald-400 font-semibold">
                          شغّال: {ch.workingCount} / {ch.serversCount}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => openServersFor(ch.id, 'channel')}
                      className="flex h-8 items-center gap-1 rounded-lg bg-[#E50914]/20 border border-[#E50914]/40 px-2.5 text-[11px] font-bold text-white hover:bg-[#E50914]"
                    >
                      <Server className="h-3.5 w-3.5" />
                      <span>السيرفرات</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void handleChannelAction('recheck', ch.id, { type: ch.type })
                      }
                      title="إعادة فحص وتحديث سيرفرات القناة"
                      className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/8 text-zinc-200 hover:bg-white/15"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingId(ch.id);
                        setRenameDraft(ch.name);
                      }}
                      title="إعادة تسمية"
                      className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/8 text-zinc-200 hover:bg-white/15"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    {ch.isHidden || ch.isDeleted ? (
                      <button
                        type="button"
                        onClick={() => void handleChannelAction('restore', ch.id)}
                        className="flex h-8 items-center gap-1 rounded-lg bg-emerald-500/20 border border-emerald-400/30 px-2.5 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/30"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        <span>إظهار</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleChannelAction('hide', ch.id)}
                        title="إخفاء مؤقت"
                        className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 text-amber-200 hover:bg-amber-500/30"
                      >
                        <EyeOff className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        void handleChannelAction(ch.isCustom ? 'remove-custom' : 'delete', ch.id)
                      }
                      title="حذف القناة"
                      className="flex h-8 w-8 items-center justify-center rounded-lg bg-red-500/15 text-red-200 hover:bg-red-500/30"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Servers & Replacements */}
      {activeTab === 'servers' && (
        <div className="space-y-5">
          {/* Selector */}
          <div className="rounded-2xl bg-[#121218] border border-white/10 p-4 flex flex-wrap items-center gap-2.5">
            <select
              value={serverTargetKind}
              onChange={(e) => setServerTargetKind(e.target.value as 'channel' | 'vod')}
              className="rounded-xl bg-[#08080C] border border-white/12 px-3 py-2.5 text-xs text-white"
            >
              <option value="channel">قناة مباشرة</option>
              <option value="vod">فيلم أو حلقة</option>
            </select>
            <input
              type="text"
              dir="ltr"
              placeholder="معرّف القناة أو العمل (مثال: live_tv_beinsport1)"
              value={serverTargetId}
              onChange={(e) => setServerTargetId(e.target.value)}
              className="flex-1 min-w-[200px] rounded-xl bg-[#08080C] border border-white/12 px-3.5 py-2.5 text-xs font-mono-num text-white"
            />
            <button
              type="button"
              onClick={() => void loadItemServers(serverTargetId, serverTargetKind, false)}
              className="flex h-10 items-center gap-1.5 rounded-xl bg-white/10 px-4 text-xs font-bold text-white hover:bg-white/20"
            >
              <Search className="h-4 w-4" />
              <span>عرض السيرفرات</span>
            </button>
            <button
              type="button"
              onClick={() => void handleServerAction('replace-all')}
              disabled={loadingServers}
              className="flex h-10 items-center gap-1.5 rounded-xl bg-[#E50914] px-4 text-xs font-bold text-white hover:bg-[#FF1F2D] disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${loadingServers ? 'animate-spin' : ''}`} />
              <span>إعادة جلب واستبدال الكل</span>
            </button>
          </div>

          {/* Add / Replace Custom Server Form */}
          <form
            onSubmit={(e) => void handleAddOrReplaceServer(e)}
            className="rounded-2xl bg-[#121218] border border-[#E50914]/30 p-4 sm:p-5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-white">
                <Plus className="h-4 w-4 text-[#FF3B47]" />
                <span>
                  {replaceTargetSrvId
                    ? `استبدال السيرفر (${replaceTargetSrvId}) برابط جديد`
                    : 'إضافة سيرفر بديل أو احتياطي مشفّر'}
                </span>
              </div>
              {replaceTargetSrvId && (
                <button
                  type="button"
                  onClick={() => setReplaceTargetSrvId(undefined)}
                  className="text-xs text-zinc-400 hover:text-white"
                >
                  إلغاء الاستبدال
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <input
                type="url"
                dir="ltr"
                required
                placeholder="https://example.com/live/stream.m3u8"
                value={customSrvUrl}
                onChange={(e) => setCustomSrvUrl(e.target.value)}
                className="lg:col-span-2 rounded-xl bg-[#08080C] border border-white/12 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
              />
              <select
                value={customSrvFormat}
                onChange={(e) => setCustomSrvFormat(e.target.value as StreamSource['format'])}
                className="rounded-xl bg-[#08080C] border border-white/12 px-3 py-2 text-xs text-white"
              >
                <option value="hls">HLS (m3u8)</option>
                <option value="dash">DASH (mpd)</option>
                <option value="direct">MP4 مباشر</option>
                <option value="iframe">IFRAME</option>
                <option value="audio">AUDIO</option>
              </select>
              <input
                type="text"
                dir="ltr"
                placeholder="الشارة (4K / DL / M+ / FHD)"
                value={customSrvTag}
                onChange={(e) => setCustomSrvTag(e.target.value)}
                className="rounded-xl bg-[#08080C] border border-white/12 px-3 py-2 text-xs text-white"
              />
              <button
                type="submit"
                className="flex h-9 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-slate-950 hover:bg-emerald-400"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{replaceTargetSrvId ? 'حفظ الاستبدال' : 'إضافة السيرفر'}</span>
              </button>
            </div>
            <input
              type="text"
              placeholder="اسم وصفي اختياري (مثال: سيرفر رئيسي فائق السرعة)"
              value={customSrvLabel}
              onChange={(e) => setCustomSrvLabel(e.target.value)}
              className="w-full sm:max-w-sm rounded-xl bg-[#08080C] border border-white/12 px-3 py-2 text-xs text-white placeholder:text-zinc-500"
            />
          </form>

          {/* Custom Servers List */}
          {itemServers && itemServers.customServers.length > 0 && (
            <div className="rounded-2xl bg-[#121218] border border-emerald-500/30 p-4 space-y-2.5">
              <div className="text-xs font-bold text-emerald-300">
                السيرفرات المخصصة / المستبدَلة لهذا العنصر ({itemServers.customServers.length})
              </div>
              {itemServers.customServers.map((cs) => (
                <div
                  key={cs.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#08080C] border border-white/8 p-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                        {cs.tag}
                      </span>
                      <span className="text-xs font-bold text-white">{cs.label}</span>
                      <span className="text-[10px] text-zinc-500 uppercase">{cs.format}</span>
                    </div>
                    <div dir="ltr" className="mt-1 truncate text-[11px] font-mono-num text-zinc-400">
                      {cs.url}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleServerAction('remove-custom', cs.id)}
                    className="flex h-8 items-center gap-1 rounded-lg bg-red-500/20 px-2.5 text-[11px] font-bold text-red-200 hover:bg-red-500/35"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>حذف</span>
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Tracked Upstream Servers */}
          <div className="rounded-2xl bg-[#121218] border border-white/8 overflow-hidden">
            <div className="flex items-center justify-between border-b border-white/8 px-4 py-3">
              <span className="text-xs font-bold text-white">
                السيرفرات المرصودة من المصدر ({itemServers?.allTrackedServers.length ?? 0})
              </span>
              {itemServers && itemServers.hiddenServerIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleServerAction('restore')}
                  className="text-[11px] font-bold text-emerald-300 hover:underline"
                >
                  استعادة المخفية ({itemServers.hiddenServerIds.length})
                </button>
              )}
            </div>
            {loadingServers ? (
              <div className="p-8 text-center text-xs text-zinc-400">جارٍ فحص السيرفرات...</div>
            ) : !itemServers || itemServers.allTrackedServers.length === 0 ? (
              <div className="p-8 text-center text-xs text-zinc-400">
                اضغط «عرض السيرفرات» أو «إعادة جلب واستبدال الكل» لفحص السيرفرات الحالية.
              </div>
            ) : (
              <div className="divide-y divide-white/6">
                {itemServers.allTrackedServers.map((srv, idx) => {
                  const isHidden = hiddenSet.has(srv.id);
                  const isWorking = srv.status === 'verified' || srv.status === 'embed';
                  return (
                    <div
                      key={srv.id}
                      className="flex flex-wrap items-center justify-between gap-3 p-3.5"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono-num text-xs font-extrabold text-zinc-400">
                            #{idx + 1}
                          </span>
                          <span className="text-xs font-bold text-white">{srv.label}</span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              isWorking
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-red-500/20 text-red-300'
                            }`}
                          >
                            {srv.status === 'verified'
                              ? 'شغّال ومفحوص'
                              : srv.status === 'embed'
                                ? 'مشغل مضمّن'
                                : 'احتياطي/معطل'}
                          </span>
                          {srv.engine && (
                            <span className="rounded bg-white/8 px-1.5 py-0.5 text-[10px] text-zinc-300 uppercase">
                              {srv.engine}
                            </span>
                          )}
                          {typeof srv.latencyMs === 'number' && (
                            <span className="font-mono-num text-[10px] text-zinc-400">
                              {srv.latencyMs}ms
                            </span>
                          )}
                          {typeof srv.healthScore === 'number' && (
                            <span className="font-mono-num text-[10px] text-sky-300">
                              ثقة: {srv.healthScore}%
                            </span>
                          )}
                          {isHidden && (
                            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                              مخفي
                            </span>
                          )}
                        </div>
                        <div dir="ltr" className="truncate font-mono-num text-[11px] text-zinc-500">
                          {srv.id} · {srv.proxiedUrl}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setReplaceTargetSrvId(srv.id);
                            setCustomSrvTag(srv.tag || 'HD');
                            setCustomSrvFormat(srv.format);
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                          }}
                          className="flex h-8 items-center gap-1 rounded-lg bg-sky-500/20 border border-sky-400/30 px-2.5 text-[11px] font-bold text-sky-200 hover:bg-sky-500/30"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          <span>استبدال</span>
                        </button>
                        {isHidden ? (
                          <button
                            type="button"
                            onClick={() => void handleServerAction('restore', srv.id)}
                            className="flex h-8 items-center gap-1 rounded-lg bg-emerald-500/20 px-2.5 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/30"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>إظهار</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleServerAction('hide', srv.id)}
                            className="flex h-8 items-center gap-1 rounded-lg bg-red-500/15 px-2.5 text-[11px] font-bold text-red-200 hover:bg-red-500/30"
                          >
                            <EyeOff className="h-3.5 w-3.5" />
                            <span>حذف/إخفاء</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Global Blocked Hosts */}
          <div className="rounded-2xl bg-[#121218] border border-white/10 p-4 sm:p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-bold text-white">
              <Ban className="h-4 w-4 text-[#FF3B47]" />
              <span>حظر النطاقات التالفة عالمياً (منع ظهورها في كل القنوات والأفلام)</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                dir="ltr"
                placeholder="مثال: broken-host.example"
                value={newBlockedHost}
                onChange={(e) => setNewBlockedHost(e.target.value)}
                className="flex-1 min-w-[200px] rounded-xl bg-[#08080C] border border-white/12 px-3 py-2 text-xs font-mono-num text-white"
              />
              <button
                type="button"
                onClick={() => void handleBlockHost(newBlockedHost, true)}
                className="flex h-9 items-center gap-1.5 rounded-xl bg-[#E50914] px-4 text-xs font-bold text-white hover:bg-[#FF1F2D]"
              >
                <Ban className="h-3.5 w-3.5" />
                <span>حظر النطاق</span>
              </button>
            </div>
            {(overview?.overrides.blockedHosts || []).length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {overview?.overrides.blockedHosts.map((host) => (
                  <button
                    key={host}
                    type="button"
                    onClick={() => void handleBlockHost(host, false)}
                    className="flex items-center gap-1.5 rounded-lg bg-red-500/15 border border-red-400/30 px-2.5 py-1 text-xs font-mono-num text-red-200 hover:bg-red-500/30"
                  >
                    <span>{host}</span>
                    <X className="h-3 w-3" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: VOD Management */}
      {activeTab === 'vod' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
              <input
                type="text"
                placeholder="ابحث باسم المسلسل أو الفيلم..."
                value={vodQuery}
                onChange={(e) => setVodQuery(e.target.value)}
                className="w-full rounded-xl bg-[#121218] border border-white/10 py-2.5 pr-9 pl-3 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
              />
            </div>
            {(
              [
                { id: 'all', label: 'الكل' },
                { id: 'series', label: 'المسلسلات' },
                { id: 'movies', label: 'الأفلام' },
                { id: 'hidden', label: 'المخفية/المحذوفة' },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setVodFilter(f.id)}
                className={`rounded-xl px-3.5 py-2 text-xs font-bold border transition-colors ${
                  vodFilter === f.id
                    ? 'border-[#E50914] bg-[#E50914]/20 text-white'
                    : 'border-white/10 bg-[#121218] text-zinc-400 hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="rounded-2xl bg-[#121218] border border-white/8 divide-y divide-white/6 overflow-hidden">
            {filteredVod.length === 0 ? (
              <div className="p-8 text-center text-xs text-zinc-400">
                لا توجد مسلسلات أو أفلام مطابقة.
              </div>
            ) : (
              filteredVod.slice(0, 120).map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 p-3.5 hover:bg-white/[0.03]"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    {item.imageUrl ? (
                      <img
                        src={item.imageUrl}
                        alt={item.name}
                        className="h-12 w-9 rounded-lg object-cover bg-[#08080C] border border-white/8 shrink-0"
                      />
                    ) : (
                      <div className="flex h-12 w-9 items-center justify-center rounded-lg bg-[#08080C] border border-white/8 text-zinc-500 shrink-0">
                        <Film className="h-4 w-4" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      {renamingVodId === item.id ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={renameVodDraft}
                            onChange={(e) => setRenameVodDraft(e.target.value)}
                            className="w-full max-w-[260px] rounded-lg bg-[#08080C] border border-[#E50914] px-2.5 py-1 text-xs text-white"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              void handleVodAction('rename', item.id, { title: renameVodDraft })
                            }
                            className="rounded-lg bg-emerald-500 px-2.5 py-1 text-[11px] font-bold text-slate-950"
                          >
                            حفظ
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingVodId(null)}
                            className="rounded-lg bg-white/10 px-2 py-1 text-[11px] text-zinc-300"
                          >
                            إلغاء
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-xs font-bold text-white">{item.name}</span>
                          <span className="rounded bg-white/8 px-1.5 py-0.5 text-[10px] text-zinc-300">
                            {item.isSeries ? `مسلسل (${item.episodesCount} حلقة)` : 'فيلم'}
                          </span>
                          {item.isHidden && (
                            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                              مخفي
                            </span>
                          )}
                          {item.isDeleted && (
                            <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] font-bold text-red-300">
                              محذوف
                            </span>
                          )}
                        </div>
                      )}
                      <div dir="ltr" className="mt-0.5 truncate font-mono-num text-[11px] text-zinc-500">
                        {item.id}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {!item.isSeries && (
                      <button
                        type="button"
                        onClick={() => openServersFor(item.id, 'vod')}
                        className="flex h-8 items-center gap-1 rounded-lg bg-[#E50914]/20 border border-[#E50914]/40 px-2.5 text-[11px] font-bold text-white hover:bg-[#E50914]"
                      >
                        <Server className="h-3.5 w-3.5" />
                        <span>السيرفرات</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleVodAction('recheck', item.id)}
                      title="إعادة فحص الروابط"
                      className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/8 text-zinc-200 hover:bg-white/15"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingVodId(item.id);
                        setRenameVodDraft(item.name);
                      }}
                      title="تعديل الاسم"
                      className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/8 text-zinc-200 hover:bg-white/15"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    {item.isHidden || item.isDeleted ? (
                      <button
                        type="button"
                        onClick={() => void handleVodAction('restore', item.id)}
                        className="flex h-8 items-center gap-1 rounded-lg bg-emerald-500/20 px-2.5 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/30"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        <span>إظهار</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleVodAction('hide', item.id)}
                        title="إخفاء"
                        className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 text-amber-200 hover:bg-amber-500/30"
                      >
                        <EyeOff className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleVodAction('delete', item.id)}
                      title="حذف"
                      className="flex h-8 w-8 items-center justify-center rounded-lg bg-red-500/15 text-red-200 hover:bg-red-500/30"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 5: Android & Android TV Integration */}
      {activeTab === 'android' && (
        <section className="rounded-2xl bg-[#121218] border border-white/8 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/8 pb-3">
            <div className="flex items-center gap-2">
              <Smartphone className="h-4 w-4 text-[#FF3B47]" />
              <h2 className="font-display text-sm font-bold text-white">
                ربط تطبيق الأندرويد و Android TV (v{manifest?.version || draft.androidApp.syncVersion})
              </h2>
            </div>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving}
              className="flex h-9 items-center gap-1.5 rounded-xl bg-[#E50914] px-4 text-xs font-bold text-white hover:bg-[#FF1F2D] disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{saving ? 'جارٍ الحفظ...' : 'حفظ إعدادات التطبيق'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="space-y-1.5 block">
              <span className="text-xs font-semibold text-zinc-300">اسم التطبيق</span>
              <input
                type="text"
                value={draft.androidApp.appName}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    androidApp: { ...draft.androidApp, appName: e.target.value },
                  })
                }
                className="w-full rounded-xl bg-[#08080C] border border-white/12 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-[#E50914]"
              />
            </label>

            <label className="space-y-1.5 block">
              <span className="text-xs font-semibold text-zinc-300">معرف الحزمة (Package ID)</span>
              <input
                type="text"
                dir="ltr"
                value={draft.androidApp.packageId}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    androidApp: { ...draft.androidApp, packageId: e.target.value },
                  })
                }
                className="w-full rounded-xl bg-[#08080C] border border-white/12 px-3.5 py-2.5 text-sm font-mono-num text-white focus:outline-none focus:ring-2 focus:ring-[#E50914]"
              />
            </label>
          </div>

          <label className="space-y-1.5 block">
            <span className="text-xs font-semibold text-zinc-300">
              رابط الخادم المخصص للتطبيق (اتركه فارغاً لاستخدام الرابط الحالي تلقائياً)
            </span>
            <input
              type="url"
              dir="ltr"
              placeholder={typeof window !== 'undefined' ? window.location.origin : 'https://...'}
              value={draft.androidApp.serverBaseUrl}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  androidApp: { ...draft.androidApp, serverBaseUrl: e.target.value },
                })
              }
              className="w-full rounded-xl bg-[#08080C] border border-white/12 px-3.5 py-2.5 text-sm font-mono-num text-white placeholder:text-zinc-600 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
            />
          </label>

          <div className="space-y-2.5">
            {[
              {
                key: 'tvRemoteDpad' as const,
                title: 'تفعيل التحكم الكامل بريموت Android TV (D-Pad)',
                desc: 'التنقل بالأسهم وزر OK وتغيير القنوات من أزرار الريموت مباشرة.',
              },
              {
                key: 'wakeLockOnPlay' as const,
                title: 'إبقاء الشاشة مضاءة أثناء البث المباشر',
                desc: 'منع انطفاء الشاشة أثناء المباريات والمسلسلات.',
              },
              {
                key: 'autoFullscreenLandscape' as const,
                title: 'تدوير تلقائي بملء الشاشة على الهواتف',
                desc: 'التبديل للوضع الأفقي تلقائياً عند تكبير المشغل.',
              },
            ].map((opt) => (
              <label
                key={opt.key}
                className="flex items-start justify-between gap-3 rounded-xl bg-[#08080C] border border-white/8 p-3.5 cursor-pointer hover:border-[#E50914]/45"
              >
                <div>
                  <div className="text-xs font-bold text-white">{opt.title}</div>
                  <div className="mt-0.5 text-[11px] text-zinc-400">{opt.desc}</div>
                </div>
                <input
                  type="checkbox"
                  checked={draft.androidApp[opt.key]}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      androidApp: { ...draft.androidApp, [opt.key]: e.target.checked },
                    })
                  }
                  className="mt-1 h-4 w-4 accent-[#E50914] shrink-0"
                />
              </label>
            ))}
          </div>

          <div className="rounded-xl bg-[#08080C] border border-white/10 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-zinc-200">
                <Shield className="h-3.5 w-3.5 text-[#FF3B47]" />
                <span>نقطة المزامنة الحية لتطبيق الأندرويد</span>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyEndpoint()}
                className="flex items-center gap-1 rounded-lg bg-white/8 px-2.5 py-1 text-[11px] font-bold text-zinc-200 hover:bg-white/15"
              >
                {copiedUrl ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                <span>{copiedUrl ? 'تم النسخ' : 'نسخ الرابط'}</span>
              </button>
            </div>
            <div
              dir="ltr"
              className="truncate rounded-lg bg-[#050507] px-3 py-2 font-mono-num text-[11px] text-zinc-300"
            >
              {androidConfigUrl}
            </div>
            <a
              href="/api/android/config.json"
              download="dramalive-android-config.json"
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-4 py-2 text-xs font-bold text-white hover:bg-white/15"
            >
              <Download className="h-3.5 w-3.5" />
              <span>تحميل إعدادات التطبيق الأساسية (JSON)</span>
            </a>
          </div>

          {/* Real Working App API Key & Single-File App Connector */}
          <div className="rounded-xl bg-[#08080C] border border-[#E50914]/30 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-[#FF3B47]" />
                <div>
                  <h3 className="text-xs font-extrabold text-white">
                    مفتاح X-API-Key الموحد وملف الربط الشامل للتطبيق
                  </h3>
                  <p className="text-[11px] text-zinc-400">
                    أرسل المفتاح عبر الهيدر <span dir="ltr" className="font-mono-num text-zinc-200">X-API-Key</span> (أو{' '}
                    <span dir="ltr" className="font-mono-num text-zinc-200">X-MEME-API-Key</span> / Bearer) لجميع نقاط{' '}
                    <span dir="ltr" className="font-mono-num text-zinc-200">/api/app/v1/*</span>
                  </p>
                </div>
              </div>
              <span
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold ${
                  envKeyConfigured
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                    : 'border-white/10 bg-white/5 text-zinc-400'
                }`}
              >
                {envKeyConfigured
                  ? 'مفتاح البيئة MEME_API_KEY مفعّل'
                  : 'MEME_API_KEY غير مضبوط في البيئة'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                placeholder="اسم التطبيق أو الجهاز (مثلاً: تطبيق الأندرويد)"
                className="rounded-xl bg-[#050507] border border-white/12 px-3 py-2 text-xs text-white focus:outline-none focus:ring-2 focus:ring-[#E50914]"
              />
              <input
                type="password"
                dir="ltr"
                autoComplete="new-password"
                value={newCustomKey}
                onChange={(e) => setNewCustomKey(e.target.value)}
                placeholder="مفتاح مخصص اختياري (8+ أحرف بدون مسافات)"
                className="rounded-xl bg-[#050507] border border-white/12 px-3 py-2 text-xs font-mono-num text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
              />
              <button
                type="button"
                onClick={() => void handleCreateAppKey()}
                disabled={creatingKey}
                className="flex h-9 items-center justify-center gap-1.5 rounded-xl bg-[#E50914] px-4 text-xs font-bold text-white hover:bg-[#FF1F2D] disabled:opacity-50 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>
                  {creatingKey
                    ? 'جارٍ الحفظ...'
                    : newCustomKey.trim()
                      ? 'اعتماد المفتاح المخصص'
                      : 'توليد مفتاح API عشوائي'}
                </span>
              </button>
            </div>

            <p className="text-[11px] text-zinc-500">
              يُحفظ المفتاح دائماً مشفّراً بخوارزمية scrypt مع ملح عشوائي (لا يُخزّن كنص صريح على الخادم أو المتصفح).
            </p>

            {issuedSecret && (
              <div className="rounded-xl border border-emerald-500/35 bg-emerald-950/20 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-emerald-300">
                    المفتاح الجديد جاهز (احفظه الآن أو حمّل ملف الربط الشامل — لا يُخزّن المفتاح الخام بالخادم)
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(issuedSecret.rawKey);
                        setCopiedKey(true);
                        setTimeout(() => setCopiedKey(false), 2000);
                      }}
                      className="flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-white/20"
                    >
                      {copiedKey ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      <span>{copiedKey ? 'تم نسخ المفتاح' : 'نسخ المفتاح'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleTestApiKey(issuedSecret.rawKey)}
                      disabled={testingKey}
                      className="flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      <Activity className="h-3 w-3" />
                      <span>{testingKey ? 'جارٍ الاختبار...' : 'اختبار X-API-Key'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadConnectorFile}
                      className="flex items-center gap-1 rounded-lg bg-[#E50914] px-3 py-1 text-[11px] font-bold text-white hover:bg-[#FF1F2D]"
                    >
                      <Download className="h-3 w-3" />
                      <span>تحميل ملف الربط الشامل (JSON)</span>
                    </button>
                  </div>
                </div>
                <div
                  dir="ltr"
                  className="select-all truncate rounded-lg bg-black/50 px-3 py-2 font-mono-num text-xs text-emerald-200"
                >
                  {issuedSecret.rawKey}
                </div>
              </div>
            )}

            {/* Live X-API-Key Tester */}
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/8 bg-[#050507] p-3">
              <input
                type="password"
                dir="ltr"
                autoComplete="off"
                value={manualTestKey}
                onChange={(e) => setManualTestKey(e.target.value)}
                placeholder="اختبار مفتاح X-API-Key حالي (لا يُحفظ)"
                className="min-w-[200px] flex-1 rounded-lg bg-[#0B0B10] border border-white/10 px-3 py-1.5 text-xs font-mono-num text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              <button
                type="button"
                onClick={() => void handleTestApiKey(manualTestKey)}
                disabled={testingKey || !manualTestKey.trim()}
                className="flex h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-40"
              >
                <Activity className="h-3.5 w-3.5" />
                <span>{testingKey ? 'جارٍ الاختبار...' : 'اختبار الاتصال'}</span>
              </button>
              {keyTestResult && (
                <div className="w-full text-[11px] font-semibold text-emerald-200">
                  {keyTestResult}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] font-bold text-zinc-400">
                المفاتيح الصادرة ({appKeys.length})
              </div>
              {appKeys.length === 0 ? (
                <div className="rounded-lg bg-[#050507] px-3 py-2.5 text-[11px] text-zinc-500">
                  لم يتم إصدار أي مفاتيح API مخصصة بعد — يمكنك اعتماد مفتاح مخصص أو توليد مفتاح عشوائي أعلاه.
                </div>
              ) : (
                <div className="divide-y divide-white/8 rounded-xl border border-white/8 bg-[#050507]">
                  {appKeys.map((k) => (
                    <div
                      key={k.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-white truncate">{k.name}</div>
                        <div className="font-mono-num text-[11px] text-zinc-400">
                          {k.prefix} · {k.requestCount} طلب
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteAppKey(k.id)}
                        className="flex items-center gap-1 rounded-lg bg-white/8 px-2.5 py-1 text-[11px] font-bold text-rose-300 hover:bg-rose-600 hover:text-white"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>إبطال</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Unified /api/app/v1/* Endpoint Reference */}
            <div className="space-y-2 pt-2 border-t border-white/8">
              <div className="text-[11px] font-bold text-zinc-300">
                نقاط الواجهة البرمجية الموحدة (تتطلب هيدر X-API-Key)
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
                {[
                  { path: '/api/app/v1/verify', desc: 'التحقق من صلاحية المفتاح' },
                  { path: '/api/app/v1/health', desc: 'حالة السجل ومراقبة البث' },
                  { path: '/api/app/v1/bundle', desc: 'الحزمة الكاملة للتطبيق' },
                  { path: '/api/app/v1/home', desc: 'الصفحة الرئيسية والمميز' },
                  { path: '/api/app/v1/topics', desc: 'باقات القنوات المباشرة' },
                  { path: '/api/app/v1/channels?topic=hot_now', desc: 'قنوات الباقة' },
                  { path: '/api/app/v1/channel/:id/streams', desc: 'سيرفرات وجودات القناة' },
                  { path: '/api/app/v1/vod/topics', desc: 'أقسام المسلسلات والأفلام' },
                  { path: '/api/app/v1/vod/items?topic=...', desc: 'عناصر القسم (مع page)' },
                  { path: '/api/app/v1/vod/episodes?id=...', desc: 'حلقات المسلسل' },
                  { path: '/api/app/v1/vod/streams?id=...', desc: 'سيرفرات الفيلم/الحلقة' },
                  { path: '/api/app/v1/search?q=...', desc: 'البحث الموحّد' },
                  { path: '/api/app/v1/watchdog', desc: 'تقرير Watchdog الكامل' },
                ].map((ep) => (
                  <div
                    key={ep.path}
                    className="flex items-center justify-between gap-2 rounded-lg border border-white/8 bg-[#050507] px-2.5 py-1.5"
                  >
                    <div className="min-w-0">
                      <div dir="ltr" className="truncate font-mono-num text-[11px] font-bold text-zinc-100">
                        GET {ep.path}
                      </div>
                      <div className="text-[10px] text-zinc-500">{ep.desc}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopyApiPath(ep.path)}
                      className="shrink-0 rounded-md bg-white/8 px-2 py-1 text-[10px] font-bold text-zinc-200 hover:bg-white/15"
                      title="نسخ الرابط"
                    >
                      {copiedApiPath === ep.path ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
