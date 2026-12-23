import { useEffect, useState } from 'react';
import { Radio, Star, Tv } from 'lucide-react';
import type { BroadcastChannel } from '../types/broadcast';

interface ChannelCardProps {
  channel: BroadcastChannel;
  isActive: boolean;
  isFavorite: boolean;
  onSelect: (channel: BroadcastChannel) => void;
  onToggleFavorite: (channelId: string) => void;
}

export function ChannelCard({
  channel,
  isActive,
  isFavorite,
  onSelect,
  onToggleFavorite,
}: ChannelCardProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [channel.logoUrl]);

  return (
    <div
      className={`group relative flex flex-col overflow-hidden rounded-2xl border transition-all duration-150 hover:-translate-y-0.5 ${
        isActive
          ? 'bg-[#1D0D10] border-[#FF1F2D] shadow-[0_0_22px_-8px_rgba(229,9,20,0.85)]'
          : 'bg-[#121218] border-white/10 hover:bg-[#191319] hover:border-[#E50914]/55'
      }`}
    >
      <button
        type="button"
        data-tv-focusable="true"
        aria-label={isFavorite ? 'إزالة من المفضلة' : 'إضافة للمفضلة'}
        onClick={(e) => {
          e.stopPropagation();
          onToggleFavorite(channel.id);
        }}
        className={`absolute top-1.5 left-1.5 z-10 flex h-10 w-10 items-center justify-center rounded-xl active:scale-90 tv-focus-target ${
          isFavorite
            ? 'text-[#FF3B47] bg-black/50'
            : 'text-zinc-400 opacity-85 hover:text-white group-hover:opacity-100'
        }`}
      >
        <Star className={`h-4 w-4 ${isFavorite ? 'fill-[#FF3B47]' : ''}`} />
      </button>

      <button
        type="button"
        data-tv-focusable="true"
        onClick={() => onSelect(channel)}
        className="flex flex-1 flex-col text-right rounded-2xl active:scale-[0.98] tv-focus-target"
      >
        <div className="flex h-24 w-full items-center justify-center bg-[#0A0A0E] p-4">
          {channel.logoUrl && !imgFailed ? (
            <img
              src={channel.logoUrl}
              alt={channel.name}
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="max-h-14 max-w-[74%] object-contain transition-transform duration-200 group-hover:scale-105"
            />
          ) : channel.type === 'radio' ? (
            <Radio className="h-8 w-8 text-[#FF3B47]/85" />
          ) : (
            <Tv className="h-8 w-8 text-zinc-600" />
          )}
        </div>

        <div className="px-3 py-2.5">
          <h3
            className={`line-clamp-1 text-xs sm:text-sm font-bold ${
              isActive ? 'text-[#FF5560]' : 'text-zinc-100 group-hover:text-white'
            }`}
          >
            {channel.name}
          </h3>
        </div>
      </button>
    </div>
  );
}
