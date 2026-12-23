import { useState, type FormEvent } from 'react';
import { Cloud, Play, Plus, Trash2 } from 'lucide-react';
import type {
  AuthorizedPlaylistRecord,
  SyncQualityTier,
} from '../lib/firebaseSync.ts';
import type { BroadcastChannel } from '../types/broadcast.ts';

interface AuthorizedPlaylistsPanelProps {
  playlists: AuthorizedPlaylistRecord[];
  loading: boolean;
  onAdd: (input: {
    title: string;
    streamUrl: string;
    qualityTier: SyncQualityTier;
  }) => Promise<void>;
  onDelete: (playlistId: string) => Promise<void>;
  onPlay: (channel: BroadcastChannel) => void;
}

const TIER_LABELS: Record<SyncQualityTier, string> = {
  auto: 'تلقائي',
  '4k': '4K',
  fhd: 'Full HD',
  hd: 'HD',
  sd: 'SD',
};

export function AuthorizedPlaylistsPanel({
  playlists,
  loading,
  onAdd,
  onDelete,
  onPlay,
}: AuthorizedPlaylistsPanelProps) {
  const [title, setTitle] = useState('');
  const [streamUrl, setStreamUrl] = useState('');
  const [qualityTier, setQualityTier] = useState<SyncQualityTier>('hd');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const trimmedUrl = streamUrl.trim();
    if (!/^https?:\/\/.+/.test(trimmedUrl)) {
      setFormError('يجب أن يبدأ رابط البث المرخص بـ https:// أو http://');
      return;
    }
    if (!title.trim()) {
      setFormError('يرجى كتابة اسم القناة أو البث');
      return;
    }
    setSubmitting(true);
    try {
      await onAdd({
        title: title.trim().slice(0, 160),
        streamUrl: trimmedUrl.slice(0, 1024),
        qualityTier,
      });
      setTitle('');
      setStreamUrl('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'تعذر حفظ الرابط السحابي');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePlayItem = (item: AuthorizedPlaylistRecord) => {
    const isDash = /\.mpd($|\?)/i.test(item.streamUrl);
    onPlay({
      id: item.playlistId,
      name: item.title,
      topicId: 'cloud_playlists',
      type: 'tv',
      logoUrl: '',
      rawUrl: item.streamUrl,
      agent: '',
      backupRaw: '',
      sources: [
        {
          id: `${item.playlistId}_src`,
          label: `${item.title} (${TIER_LABELS[item.qualityTier]})`,
          format: isDash ? 'dash' : 'hls',
          url: item.streamUrl,
          proxiedUrl: item.streamUrl,
          headers: {},
          acceptSSL: true,
          isPrimary: true,
          status: 'verified',
          engine: isDash ? 'shaka' : 'native',
          qualityTier: item.qualityTier,
        },
      ],
    });
  };

  return (
    <section className="rounded-2xl border border-white/10 bg-[#101015] p-4 sm:p-5 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Cloud className="h-4 w-4 text-[#FF3B47]" />
          <h3 className="font-display text-sm font-extrabold text-white">
            روابط البث المرخصة المحفوظة سحابياً
          </h3>
        </div>
        <span className="font-mono-num text-xs text-zinc-400">
          {playlists.length} رابط
        </span>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="grid gap-2.5 sm:grid-cols-12">
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={160}
          placeholder="اسم القناة أو البث"
          className="sm:col-span-4 rounded-xl border border-white/12 bg-[#08080C] px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
        />
        <input
          type="url"
          value={streamUrl}
          onChange={(e) => setStreamUrl(e.target.value)}
          maxLength={1024}
          placeholder="https://example.com/stream.m3u8"
          dir="ltr"
          className="sm:col-span-5 rounded-xl border border-white/12 bg-[#08080C] px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#E50914]"
        />
        <select
          value={qualityTier}
          onChange={(e) => setQualityTier(e.target.value as SyncQualityTier)}
          className="sm:col-span-2 rounded-xl border border-white/12 bg-[#08080C] px-2.5 py-2 text-xs font-bold text-white focus:outline-none focus:ring-2 focus:ring-[#E50914]"
        >
          <option value="4k">4K</option>
          <option value="fhd">Full HD</option>
          <option value="hd">HD</option>
          <option value="sd">SD</option>
          <option value="auto">تلقائي</option>
        </select>
        <button
          type="submit"
          disabled={submitting}
          className="sm:col-span-1 flex min-h-[38px] items-center justify-center gap-1 rounded-xl bg-[#E50914] px-3 text-xs font-bold text-white hover:bg-[#FF1F2D] disabled:opacity-50"
        >
          <Plus className="h-4 w-4" />
        </button>
      </form>

      {formError && (
        <p className="text-xs font-semibold text-[#FF4D58]">{formError}</p>
      )}

      {loading ? (
        <div className="h-16 animate-pulse rounded-xl bg-[#181820]" />
      ) : playlists.length === 0 ? (
        <p className="text-xs text-zinc-400">
          أضف روابط HLS (.m3u8) أو DASH (.mpd) المرخصة لحفظها ومزامنتها مع حسابك.
        </p>
      ) : (
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {playlists.map((item) => (
            <div
              key={item.playlistId}
              className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#16161E] px-3 py-2.5"
            >
              <button
                type="button"
                onClick={() => handlePlayItem(item)}
                className="flex min-w-0 flex-1 items-center gap-2.5 text-right group"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#E50914]/15 text-[#FF3B47] group-hover:bg-[#E50914] group-hover:text-white transition-colors">
                  <Play className="h-3.5 w-3.5 fill-current" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-bold text-white">
                    {item.title}
                  </div>
                  <div className="text-[10px] font-mono-num text-zinc-400">
                    {TIER_LABELS[item.qualityTier]}
                  </div>
                </div>
              </button>
              <button
                type="button"
                aria-label="حذف الرابط"
                onClick={() => void onDelete(item.playlistId)}
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/5 hover:text-[#FF4D58]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
