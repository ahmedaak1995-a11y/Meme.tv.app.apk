import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Film,
  Play,
  Tv,
  Tv2,
} from 'lucide-react';
import {
  AnimatedChannelsIcon,
  AnimatedMoviesIcon,
  AnimatedSeriesIcon,
} from './AnimatedCategoryIcons';
import type {
  BroadcastChannel,
  HeroSlide,
  HomeFeedPayload,
  VodItem,
} from '../types/broadcast';

interface MemeHomeProps {
  feed: HomeFeedPayload | null;
  loading: boolean;
  onOpenChannel: (channel: BroadcastChannel) => void;
  onOpenAllChannels: () => void;
  onOpenSeriesSection: () => void;
  onOpenMoviesSection: () => void;
  onOpenVodItem: (item: VodItem) => void;
}

function PosterCard({
  item,
  onSelect,
}: {
  item: VodItem;
  onSelect: (item: VodItem) => void;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [item.imageUrl]);

  return (
    <button
      type="button"
      data-tv-focusable="true"
      onClick={() => onSelect(item)}
      className="group relative snap-start flex w-32 sm:w-36 md:w-40 lg:w-44 2xl:w-48 shrink-0 flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#111117] text-right transition-all duration-200 hover:-translate-y-0.5 hover:border-[#E50914]/75 hover:shadow-[0_0_24px_-10px_rgba(229,9,20,0.85)] active:scale-[0.98] tv-focus-target"
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden bg-[#0A0A0E]">
        {item.imageUrl && !failed ? (
          <img
            src={item.imageUrl}
            alt={item.name}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-b from-[#2A0B0F] to-[#0A0A0E] p-3 text-center">
            {item.isSeries ? (
              <Tv2 className="mb-2 h-8 w-8 text-[#FF3B47]/80" />
            ) : (
              <Film className="mb-2 h-8 w-8 text-[#FF3B47]/80" />
            )}
            <span className="line-clamp-2 text-[11px] font-bold text-zinc-200">
              {item.name}
            </span>
          </div>
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/20 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 p-2.5">
          <p className="text-[10px] font-medium text-zinc-300">
            {item.isSeries ? 'مسلسل' : 'فيلم'}
          </p>
          <h3 className="line-clamp-2 text-xs font-bold leading-snug text-white group-hover:text-[#FF5560] transition-colors">
            {item.name}
          </h3>
        </div>
      </div>
    </button>
  );
}

function ChannelLogoCard({
  channel,
  onSelect,
}: {
  channel: BroadcastChannel;
  onSelect: (ch: BroadcastChannel) => void;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [channel.logoUrl]);

  return (
    <button
      type="button"
      data-tv-focusable="true"
      onClick={() => onSelect(channel)}
      className="meme-channel-tile group snap-start flex w-28 sm:w-32 md:w-36 2xl:w-40 shrink-0 flex-col items-center justify-center gap-1.5 rounded-2xl px-3 py-3 text-center transition-all duration-200 hover:-translate-y-0.5 active:scale-[0.97] min-h-[78px] tv-focus-target"
    >
      <div className="flex h-10 w-full items-center justify-center">
        {channel.logoUrl && !failed ? (
          <img
            src={channel.logoUrl}
            alt={channel.name}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className="max-h-9 max-w-[82%] object-contain transition-transform duration-200 group-hover:scale-105"
          />
        ) : (
          <Tv className="h-6 w-6 text-[#FF3B47]" />
        )}
      </div>
      <span className="w-full truncate text-[11px] font-bold text-zinc-100 group-hover:text-white">
        {channel.name}
      </span>
    </button>
  );
}

export function MemeHome({
  feed,
  loading,
  onOpenChannel,
  onOpenAllChannels,
  onOpenSeriesSection,
  onOpenMoviesSection,
  onOpenVodItem,
}: MemeHomeProps) {
  const [slideIndex, setSlideIndex] = useState(0);
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [paused, setPaused] = useState(false);
  const touchStartXRef = useRef<number | null>(null);
  const channelsScrollRef = useRef<HTMLDivElement>(null);
  const seriesScrollRef = useRef<HTMLDivElement>(null);
  const moviesScrollRef = useRef<HTMLDivElement>(null);

  const slides: HeroSlide[] = feed?.heroSlides ?? [];
  const activeSlide = slides[slideIndex % Math.max(1, slides.length)];

  useEffect(() => {
    setHeroImgFailed(false);
  }, [slideIndex, activeSlide?.id]);

  useEffect(() => {
    if (slides.length <= 1 || paused) return;
    const id = window.setInterval(() => {
      setSlideIndex((prev) => (prev + 1) % slides.length);
    }, 6500);
    return () => window.clearInterval(id);
  }, [slides.length, paused]);

  const scrollRow = (ref: React.RefObject<HTMLDivElement | null>, dir: 'prev' | 'next') => {
    const el = ref.current;
    if (!el) return;
    const delta = Math.max(260, el.clientWidth * 0.72);
    // RTL scrollLeft uses negative offset in Chromium/modern browsers
    el.scrollBy({ left: dir === 'next' ? -delta : delta, behavior: 'smooth' });
  };

  const handleHeroAction = () => {
    if (!activeSlide) {
      onOpenAllChannels();
      return;
    }
    if (activeSlide.targetType === 'channel' && activeSlide.channel) {
      onOpenChannel(activeSlide.channel);
      return;
    }
    if (activeSlide.vodItem) {
      onOpenVodItem(activeSlide.vodItem);
      return;
    }
    onOpenAllChannels();
  };

  const handleStepSlide = (delta: number) => {
    if (slides.length <= 1) return;
    setSlideIndex((prev) => (prev + delta + slides.length) % slides.length);
  };

  return (
    <div className="space-y-6 px-4 pb-8 pt-2 sm:px-0 sm:pt-0">
      {/* Wide Cinematic Hero Carousel */}
      <section
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        onTouchStart={(e) => {
          touchStartXRef.current = e.touches[0]?.clientX ?? null;
        }}
        onTouchEnd={(e) => {
          const startX = touchStartXRef.current;
          const endX = e.changedTouches[0]?.clientX ?? null;
          touchStartXRef.current = null;
          if (startX === null || endX === null) return;
          const dx = endX - startX;
          if (Math.abs(dx) >= 44) {
            // In RTL, swipe right goes next, swipe left goes previous
            handleStepSlide(dx > 0 ? 1 : -1);
          }
        }}
        className="meme-hero-frame relative overflow-hidden rounded-3xl bg-[#0D0D12] min-h-[220px] sm:min-h-[280px] lg:min-h-[350px] 2xl:min-h-[410px] flex items-end"
      >
        {activeSlide && activeSlide.imageUrl && !heroImgFailed ? (
          <img
            key={activeSlide.id}
            src={activeSlide.imageUrl}
            alt={activeSlide.title}
            referrerPolicy="no-referrer"
            onError={() => setHeroImgFailed(true)}
            className="absolute inset-0 h-full w-full object-cover object-center transition-opacity duration-500"
          />
        ) : (
          <img
            src="/assets/meme-intro-poster.jpg"
            alt="ايلين EILEEN"
            className="absolute inset-0 h-full w-full object-cover opacity-90"
          />
        )}

        {/* Measured RTL scrim for high text contrast */}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-l from-[#060608]/95 via-[#060608]/65 to-[#E50914]/15"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-[#060608] via-[#060608]/25 to-transparent"
        />

        {slides.length > 1 && (
          <>
            <button
              type="button"
              data-tv-focusable="true"
              aria-label="العرض السابق"
              onClick={() => handleStepSlide(-1)}
              className="hidden sm:flex absolute right-3 top-1/2 -translate-y-1/2 z-20 h-10 w-10 items-center justify-center rounded-full bg-black/55 border border-white/15 text-white hover:bg-[#E50914] hover:border-[#FF1F2D] transition-colors tv-focus-target"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
            <button
              type="button"
              data-tv-focusable="true"
              aria-label="العرض التالي"
              onClick={() => handleStepSlide(1)}
              className="hidden sm:flex absolute left-3 top-1/2 -translate-y-1/2 z-20 h-10 w-10 items-center justify-center rounded-full bg-black/55 border border-white/15 text-white hover:bg-[#E50914] hover:border-[#FF1F2D] transition-colors tv-focus-target"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
          </>
        )}

        <div className="relative z-10 flex w-full flex-col gap-3 p-5 sm:p-8 lg:px-14 lg:pb-10">
          <div className="max-w-xl space-y-2">
            <h1 className="font-display text-xl sm:text-3xl lg:text-4xl font-extrabold leading-tight text-white [text-wrap:balance]">
              {activeSlide?.title || 'منصة ايلين EILEEN للبث المباشر'}
            </h1>
            <p className="text-xs sm:text-sm text-zinc-200/90 leading-relaxed max-w-lg">
              {activeSlide?.subtitle ||
                'شاهد القنوات الرياضية والتلفزيونية والمسلسلات والأفلام بسيرفرات متعددة وجودات عالية.'}
            </p>
          </div>

          <div className="flex items-center justify-between gap-4 pt-1">
            <button
              type="button"
              data-tv-focusable="true"
              onClick={handleHeroAction}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-[#E50914] px-6 py-2.5 text-xs sm:text-sm font-bold text-white shadow-[0_0_24px_-4px_rgba(229,9,20,0.9)] hover:bg-[#FF1F2D] active:scale-95 transition-all tv-focus-target"
            >
              <Play className="h-4 w-4 fill-white" />
              <span>مشاهدة الآن</span>
            </button>

            {slides.length > 1 && (
              <div className="flex items-center gap-1.5" role="tablist" aria-label="الشرائح">
                {slides.map((s, idx) => {
                  const active = idx === slideIndex % slides.length;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      aria-label={`الشريحة ${idx + 1}`}
                      onClick={() => setSlideIndex(idx)}
                      className={`h-2 rounded-full transition-all ${
                        active
                          ? 'w-6 bg-[#E50914] shadow-[0_0_10px_rgba(229,9,20,0.9)]'
                          : 'w-2 bg-white/35 hover:bg-white/60'
                      }`}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 3 Quick Category Tiles */}
      <section className="grid grid-cols-3 gap-2.5 sm:gap-3.5 lg:hidden">
        <button
          type="button"
          data-tv-focusable="true"
          onClick={onOpenAllChannels}
          className="meme-glow-card group flex flex-col sm:flex-row items-center justify-center gap-2 rounded-2xl px-2.5 py-4 sm:px-5 sm:py-5 text-center sm:text-right active:scale-[0.97] transition-all tv-focus-target min-h-[96px]"
        >
          <AnimatedChannelsIcon active className="h-9 w-9 sm:h-10 sm:w-10 drop-shadow-[0_0_12px_rgba(229,9,20,0.85)]" />
          <span className="font-display text-xs sm:text-base font-extrabold text-white leading-tight">
            القنوات
          </span>
        </button>

        <button
          type="button"
          data-tv-focusable="true"
          onClick={onOpenSeriesSection}
          className="meme-glow-card group flex flex-col sm:flex-row items-center justify-center gap-2 rounded-2xl px-2.5 py-4 sm:px-5 sm:py-5 text-center sm:text-right active:scale-[0.97] transition-all tv-focus-target min-h-[96px]"
        >
          <AnimatedSeriesIcon active className="h-9 w-9 sm:h-10 sm:w-10 drop-shadow-[0_0_12px_rgba(229,9,20,0.85)]" />
          <span className="font-display text-xs sm:text-base font-extrabold text-white leading-tight">
            المسلسلات
          </span>
        </button>

        <button
          type="button"
          data-tv-focusable="true"
          onClick={onOpenMoviesSection}
          className="meme-glow-card group flex flex-col sm:flex-row items-center justify-center gap-2 rounded-2xl px-2.5 py-4 sm:px-5 sm:py-5 text-center sm:text-right active:scale-[0.97] transition-all tv-focus-target min-h-[96px]"
        >
          <AnimatedMoviesIcon active className="h-9 w-9 sm:h-10 sm:w-10 drop-shadow-[0_0_12px_rgba(229,9,20,0.85)]" />
          <span className="font-display text-xs sm:text-base font-extrabold text-white leading-tight">
            الأفلام
          </span>
        </button>
      </section>

      {/* Featured Live TV Channels Carousel */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <AnimatedChannelsIcon active className="h-6 w-6" />
            <h2 className="font-display text-base sm:text-lg font-extrabold text-white">
              القنوات التلفزيونية
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => scrollRow(channelsScrollRef, 'prev')}
              aria-label="تحريك القنوات لليمين"
              className="hidden md:flex h-9 w-9 items-center justify-center rounded-full bg-white/6 text-zinc-200 hover:bg-[#E50914] hover:text-white transition-colors tv-focus-target"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => scrollRow(channelsScrollRef, 'next')}
              aria-label="تحريك القنوات لليسار"
              className="hidden md:flex h-9 w-9 items-center justify-center rounded-full bg-white/6 text-zinc-200 hover:bg-[#E50914] hover:text-white transition-colors tv-focus-target"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              data-tv-focusable="true"
              onClick={onOpenAllChannels}
              className="inline-flex min-h-[40px] items-center gap-1 rounded-full bg-[#E50914] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#FF1F2D] transition-colors whitespace-nowrap shrink-0 tv-focus-target"
            >
              <span>مشاهدة الكل</span>
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div
          ref={channelsScrollRef}
          className="no-scrollbar snap-x snap-mandatory flex items-stretch gap-2.5 sm:gap-3 overflow-x-auto pb-1"
        >
          {loading && !feed?.featuredChannels?.length
            ? Array.from({ length: 8 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-[78px] w-32 shrink-0 animate-pulse rounded-2xl bg-[#121218]"
                />
              ))
            : (feed?.featuredChannels || []).map((ch) => (
                <ChannelLogoCard key={ch.id} channel={ch} onSelect={onOpenChannel} />
              ))}
        </div>
      </section>

      {/* Latest Series Poster Row */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <AnimatedSeriesIcon active className="h-6 w-6" />
            <h2 className="font-display text-base sm:text-lg font-extrabold text-white">
              أحدث المسلسلات
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => scrollRow(seriesScrollRef, 'prev')}
              aria-label="تحريك المسلسلات لليمين"
              className="hidden md:flex h-9 w-9 items-center justify-center rounded-full bg-white/6 text-zinc-200 hover:bg-[#E50914] hover:text-white transition-colors tv-focus-target"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => scrollRow(seriesScrollRef, 'next')}
              aria-label="تحريك المسلسلات لليسار"
              className="hidden md:flex h-9 w-9 items-center justify-center rounded-full bg-white/6 text-zinc-200 hover:bg-[#E50914] hover:text-white transition-colors tv-focus-target"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              data-tv-focusable="true"
              onClick={onOpenSeriesSection}
              className="inline-flex min-h-[40px] items-center gap-1 rounded-full bg-[#E50914] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#FF1F2D] transition-colors whitespace-nowrap shrink-0 tv-focus-target"
            >
              <span>المزيد</span>
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div
          ref={seriesScrollRef}
          className="no-scrollbar snap-x snap-mandatory flex items-stretch gap-2.5 sm:gap-3.5 overflow-x-auto pb-1"
        >
          {loading && !feed?.latestSeries?.length
            ? Array.from({ length: 8 }).map((_, idx) => (
                <div
                  key={idx}
                  className="aspect-[2/3] w-36 sm:w-40 shrink-0 animate-pulse rounded-2xl bg-[#121218]"
                />
              ))
            : (feed?.latestSeries || []).map((item) => (
                <PosterCard key={item.id} item={item} onSelect={onOpenVodItem} />
              ))}
        </div>
      </section>

      {/* Latest Movies Poster Row */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <AnimatedMoviesIcon active className="h-6 w-6" />
            <h2 className="font-display text-base sm:text-lg font-extrabold text-white">
              أحدث الأفلام
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => scrollRow(moviesScrollRef, 'prev')}
              aria-label="تحريك الأفلام لليمين"
              className="hidden md:flex h-9 w-9 items-center justify-center rounded-full bg-white/6 text-zinc-200 hover:bg-[#E50914] hover:text-white transition-colors tv-focus-target"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => scrollRow(moviesScrollRef, 'next')}
              aria-label="تحريك الأفلام لليسار"
              className="hidden md:flex h-9 w-9 items-center justify-center rounded-full bg-white/6 text-zinc-200 hover:bg-[#E50914] hover:text-white transition-colors tv-focus-target"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              data-tv-focusable="true"
              onClick={onOpenMoviesSection}
              className="inline-flex min-h-[40px] items-center gap-1 rounded-full bg-[#E50914] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#FF1F2D] transition-colors whitespace-nowrap shrink-0 tv-focus-target"
            >
              <span>المزيد</span>
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div
          ref={moviesScrollRef}
          className="no-scrollbar snap-x snap-mandatory flex items-stretch gap-2.5 sm:gap-3.5 overflow-x-auto pb-1"
        >
          {loading && !feed?.latestMovies?.length
            ? Array.from({ length: 8 }).map((_, idx) => (
                <div
                  key={idx}
                  className="aspect-[2/3] w-36 sm:w-40 shrink-0 animate-pulse rounded-2xl bg-[#121218]"
                />
              ))
            : (feed?.latestMovies || []).map((item) => (
                <PosterCard key={item.id} item={item} onSelect={onOpenVodItem} />
              ))}
        </div>
      </section>
    </div>
  );
}
