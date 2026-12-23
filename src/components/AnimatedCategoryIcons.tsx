import { Clapperboard, Film, Tv } from 'lucide-react';

interface CategoryIconProps {
  className?: string;
  active?: boolean;
}

/**
 * Clean, crisp real icons for Channels, Series, and Movies.
 */
export function AnimatedChannelsIcon({ className = 'h-6 w-6', active = false }: CategoryIconProps) {
  return (
    <Tv
      aria-hidden="true"
      strokeWidth={active ? 2.2 : 1.9}
      className={`${className} shrink-0 ${active ? 'text-[#FF3B47]' : 'text-current'}`}
    />
  );
}

export function AnimatedSeriesIcon({ className = 'h-6 w-6', active = false }: CategoryIconProps) {
  return (
    <Clapperboard
      aria-hidden="true"
      strokeWidth={active ? 2.2 : 1.9}
      className={`${className} shrink-0 ${active ? 'text-[#FF3B47]' : 'text-current'}`}
    />
  );
}

export function AnimatedMoviesIcon({ className = 'h-6 w-6', active = false }: CategoryIconProps) {
  return (
    <Film
      aria-hidden="true"
      strokeWidth={active ? 2.2 : 1.9}
      className={`${className} shrink-0 ${active ? 'text-[#FF3B47]' : 'text-current'}`}
    />
  );
}
