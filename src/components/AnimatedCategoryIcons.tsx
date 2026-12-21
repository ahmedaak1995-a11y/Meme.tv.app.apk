interface AnimatedIconProps {
  className?: string;
  active?: boolean;
}

/**
 * Interactive animated Live TV SVG icon:
 * - Twin broadcast signal waves pulsing outward
 * - Glowing crimson play core + live equalizer bars
 * - Breathing live indicator dot
 */
export function AnimatedChannelsIcon({ className = 'h-7 w-7', active = false }: AnimatedIconProps) {
  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      className={`${className} meme-anim-icon shrink-0 overflow-visible`}
      data-active={active ? 'true' : 'false'}
    >
      <defs>
        <radialGradient id="meme-tv-halo" cx="50%" cy="55%" r="50%">
          <stop offset="0%" stopColor="#E50914" stopOpacity={active ? '0.45' : '0.18'} />
          <stop offset="100%" stopColor="#E50914" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="meme-tv-screen" x1="8" y1="14" x2="40" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={active ? '#FF4350' : '#282838'} />
          <stop offset="100%" stopColor={active ? '#9E050D' : '#101018'} />
        </linearGradient>
        <linearGradient id="meme-tv-frame" x1="6" y1="12" x2="42" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.98" />
          <stop offset="100%" stopColor="#C8C8D4" stopOpacity="0.72" />
        </linearGradient>
      </defs>

      {/* Ambient crimson glow */}
      <circle cx="24" cy="26" r="19" fill="url(#meme-tv-halo)" className="meme-icon-halo" />

      {/* Pulsing broadcast signal arcs */}
      <path
        d="M16 10.5C20.5 6.8 27.5 6.8 32 10.5"
        stroke="#FF3B47"
        strokeWidth="2.4"
        strokeLinecap="round"
        className="meme-signal-wave meme-signal-wave-1"
      />
      <path
        d="M11.5 6.5C18.5 1 29.5 1 36.5 6.5"
        stroke="#FF6B74"
        strokeWidth="2"
        strokeLinecap="round"
        className="meme-signal-wave meme-signal-wave-2"
      />

      {/* Antenna legs */}
      <path
        d="M24 14L17 9.5M24 14L31 9.5"
        stroke="url(#meme-tv-frame)"
        strokeWidth="2.2"
        strokeLinecap="round"
      />

      {/* TV frame + screen */}
      <rect
        x="6"
        y="14"
        width="36"
        height="24"
        rx="6"
        fill="url(#meme-tv-screen)"
        stroke="url(#meme-tv-frame)"
        strokeWidth="2.3"
      />

      {/* Top specular glass shine */}
      <path
        d="M11 16.8H30"
        stroke="#FFFFFF"
        strokeOpacity="0.28"
        strokeWidth="1.6"
        strokeLinecap="round"
      />

      {/* Stand */}
      <path
        d="M17 42H31"
        stroke="url(#meme-tv-frame)"
        strokeWidth="2.8"
        strokeLinecap="round"
      />

      {/* Live audio equalizer bars on lower left */}
      <rect x="11" y="29" width="2.2" height="5" rx="1" fill="#FFFFFF" fillOpacity="0.88" className="meme-eq-bar meme-eq-1" />
      <rect x="14.5" y="25.5" width="2.2" height="8.5" rx="1" fill="#FFFFFF" fillOpacity="0.92" className="meme-eq-bar meme-eq-2" />

      {/* Center play triangle */}
      <path
        d="M22.2 21L31.2 26L22.2 31V21Z"
        fill="#FFFFFF"
        className="meme-screen-play"
      />

      {/* Live indicator dot */}
      <circle
        cx="36.5"
        cy="19.5"
        r="2.4"
        fill="#FF2E3B"
        stroke="#FFFFFF"
        strokeWidth="0.7"
        className="meme-live-dot"
      />
    </svg>
  );
}

/**
 * Interactive animated Series clapperboard SVG icon:
 * - Hinged top slate smoothly claps open & shut
 * - Sweeping cinema gleam across the play frame
 * - Speeds up interactively on hover / focus / active state
 */
export function AnimatedSeriesIcon({ className = 'h-7 w-7', active = false }: AnimatedIconProps) {
  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      className={`${className} meme-anim-icon shrink-0 overflow-visible`}
      data-active={active ? 'true' : 'false'}
    >
      <defs>
        <radialGradient id="meme-series-halo" cx="50%" cy="55%" r="50%">
          <stop offset="0%" stopColor="#E50914" stopOpacity={active ? '0.45' : '0.18'} />
          <stop offset="100%" stopColor="#E50914" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="meme-slate-body" x1="6" y1="20" x2="42" y2="42" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={active ? '#FF4350' : '#282838'} />
          <stop offset="100%" stopColor={active ? '#9E050D' : '#101018'} />
        </linearGradient>
        <linearGradient id="meme-slate-stroke" x1="6" y1="10" x2="42" y2="42" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.98" />
          <stop offset="100%" stopColor="#C8C8D4" stopOpacity="0.72" />
        </linearGradient>
      </defs>

      {/* Ambient crimson glow */}
      <circle cx="24" cy="27" r="19" fill="url(#meme-series-halo)" className="meme-icon-halo" />

      {/* Main clapperboard body */}
      <rect
        x="7"
        y="20"
        width="34"
        height="21"
        rx="4.8"
        fill="url(#meme-slate-body)"
        stroke="url(#meme-slate-stroke)"
        strokeWidth="2.3"
      />

      {/* Episode progress bars */}
      <rect x="12" y="36.2" width="10" height="1.8" rx="0.9" fill="#FFFFFF" fillOpacity="0.55" />
      <rect x="24" y="36.2" width="12" height="1.8" rx="0.9" fill="#FFFFFF" fillOpacity="0.28" />

      {/* Center play mark */}
      <path d="M21 24.5L29.8 29.5L21 34.5V24.5Z" fill="#FFFFFF" className="meme-screen-play" />

      {/* Hinged top clapper arm */}
      <g className="meme-clap-arm">
        <rect
          x="7"
          y="11"
          width="34"
          height="9"
          rx="2.6"
          fill="#1A1A26"
          stroke="url(#meme-slate-stroke)"
          strokeWidth="2.2"
        />
        <path
          d="M14 11.5L10.5 19.5M22.5 11.5L19 19.5M31 11.5L27.5 19.5M38.5 12L35.5 19.5"
          stroke="#FF3B47"
          strokeWidth="2.8"
          strokeLinecap="round"
        />
      </g>

      {/* Hinge pin */}
      <circle cx="9.5" cy="19.5" r="2" fill="#FFFFFF" stroke="#E50914" strokeWidth="0.9" />
    </svg>
  );
}

/**
 * Interactive animated Movies film reel SVG icon:
 * - Smooth continuously rotating cinema spool
 * - Flowing film strip tail with animated shimmer dash
 * - Accelerates smoothly on hover / focus / active state
 */
export function AnimatedMoviesIcon({ className = 'h-7 w-7', active = false }: AnimatedIconProps) {
  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      className={`${className} meme-anim-icon shrink-0 overflow-visible`}
      data-active={active ? 'true' : 'false'}
    >
      <defs>
        <radialGradient id="meme-movie-halo" cx="46%" cy="48%" r="50%">
          <stop offset="0%" stopColor="#E50914" stopOpacity={active ? '0.45' : '0.18'} />
          <stop offset="100%" stopColor="#E50914" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="meme-reel-fill" x1="6" y1="6" x2="38" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={active ? '#FF4350' : '#282838'} />
          <stop offset="100%" stopColor={active ? '#9E050D' : '#101018'} />
        </linearGradient>
        <linearGradient id="meme-reel-rim" x1="6" y1="6" x2="40" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.98" />
          <stop offset="100%" stopColor="#C8C8D4" stopOpacity="0.72" />
        </linearGradient>
      </defs>

      {/* Ambient crimson glow */}
      <circle cx="22" cy="23" r="19" fill="url(#meme-movie-halo)" className="meme-icon-halo" />

      {/* Flowing film strip tail */}
      <path
        d="M27.5 38.5H40C41.8 38.5 43 37.3 43 35.5V32.5"
        stroke="#FF3B47"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeDasharray="6 3"
        className="meme-film-tail"
      />

      {/* Spinning reel group */}
      <g className="meme-reel-wheel">
        <circle
          cx="22"
          cy="23"
          r="15.5"
          fill="url(#meme-reel-fill)"
          stroke="url(#meme-reel-rim)"
          strokeWidth="2.3"
        />
        {/* 5 spool cutouts */}
        <circle cx="22" cy="14" r="3" fill="#FFFFFF" />
        <circle cx="30.5" cy="20.2" r="3" fill="#FFFFFF" fillOpacity="0.92" />
        <circle cx="27.2" cy="30.2" r="3" fill="#FFFFFF" fillOpacity="0.92" />
        <circle cx="16.8" cy="30.2" r="3" fill="#FFFFFF" fillOpacity="0.92" />
        <circle cx="13.5" cy="20.2" r="3" fill="#FFFFFF" fillOpacity="0.92" />
        {/* Center hub */}
        <circle cx="22" cy="23" r="3.4" fill="#E50914" stroke="#FFFFFF" strokeWidth="1.5" />
      </g>
    </svg>
  );
}
