import { useEffect, useState } from 'react';
import { MEME_ICON_SRC } from './MemeBrandMark';

const INTRO_POSTER_SRC = '/assets/meme-intro-poster.jpg';

interface IntroSplashProps {
  ready: boolean;
}

/**
 * Full-screen cinematic entrance splash for EILEEN.
 * Deliberately has no skip button and no countdown/loading timer;
 * it fades out automatically the moment the platform data is ready.
 */
export function IntroSplash({ ready }: IntroSplashProps) {
  const [exiting, setExiting] = useState(false);
  const [unmounted, setUnmounted] = useState(false);

  useEffect(() => {
    if (!ready) return;
    setExiting(true);
    const removeTimer = window.setTimeout(() => {
      setUnmounted(true);
    }, 560);
    return () => window.clearTimeout(removeTimer);
  }, [ready]);

  if (unmounted) return null;

  return (
    <div
      aria-hidden={exiting}
      className={`fixed inset-0 z-[100] flex items-center justify-center overflow-hidden bg-[#060608] transition-opacity duration-500 ease-out ${
        exiting ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      {/* Full-bleed custom cinematic poster behind the brand icon */}
      <img
        src={INTRO_POSTER_SRC}
        alt=""
        className={`absolute inset-0 h-full w-full object-cover transition-transform duration-700 ease-out ${
          exiting ? 'scale-105' : 'scale-100'
        }`}
      />

      {/* Deep theatrical vignette for crisp center focus */}
      <div
        className="absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(6,6,8,0.12)_0%,rgba(6,6,8,0.68)_65%,rgba(6,6,8,0.94)_100%)]"
        aria-hidden="true"
      />
      <div
        className="absolute inset-0 bg-gradient-to-t from-[#060608] via-transparent to-[#060608]/75"
        aria-hidden="true"
      />

      {/* Glowing crimson halo + Official EILEEN Icon */}
      <div className="relative z-10 flex flex-col items-center justify-center px-6">
        <div
          className="animate-intro-aura pointer-events-none absolute h-64 w-64 sm:h-80 sm:w-80 rounded-full bg-[#E50914]/30 blur-3xl"
          aria-hidden="true"
        />
        <img
          src={MEME_ICON_SRC}
          alt="ايلين EILEEN"
          className="animate-intro-icon relative h-44 w-44 sm:h-56 sm:w-56 md:h-64 md:w-64 rounded-[2.2rem] object-cover ring-2 ring-[#FF1F2D]/65 shadow-[0_0_80px_-10px_rgba(229,9,20,0.85),0_28px_60px_rgba(0,0,0,0.85)]"
        />
      </div>
    </div>
  );
}
