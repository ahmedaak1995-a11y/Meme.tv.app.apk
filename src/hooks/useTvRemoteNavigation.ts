import { useEffect } from 'react';

interface TvNavOptions {
  enabled: boolean;
}

function isElementVisible(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled) return false;
  if (el.getAttribute('aria-hidden') === 'true') return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function useTvRemoteNavigation({ enabled }: TvNavOptions): void {
  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key;
      if (
        key !== 'ArrowUp' &&
        key !== 'ArrowDown' &&
        key !== 'ArrowLeft' &&
        key !== 'ArrowRight'
      ) {
        return;
      }

      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT')
      ) {
        return;
      }

      const candidates = Array.from(
        document.querySelectorAll<HTMLElement>('[data-tv-focusable="true"]')
      ).filter(isElementVisible);

      if (candidates.length === 0) return;

      if (!active || !candidates.includes(active)) {
        e.preventDefault();
        candidates[0].focus();
        candidates[0].scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
        return;
      }

      const fromRect = active.getBoundingClientRect();
      const fromCx = fromRect.left + fromRect.width / 2;
      const fromCy = fromRect.top + fromRect.height / 2;

      let bestEl: HTMLElement | null = null;
      let bestScore = Number.POSITIVE_INFINITY;

      for (const cand of candidates) {
        if (cand === active) continue;
        const rect = cand.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const dx = cx - fromCx;
        const dy = cy - fromCy;

        let inDirection = false;
        let primaryDist = 0;
        let crossDist = 0;

        if (key === 'ArrowRight') {
          inDirection = dx > 8;
          primaryDist = dx;
          crossDist = Math.abs(dy);
        } else if (key === 'ArrowLeft') {
          inDirection = dx < -8;
          primaryDist = -dx;
          crossDist = Math.abs(dy);
        } else if (key === 'ArrowDown') {
          inDirection = dy > 8;
          primaryDist = dy;
          crossDist = Math.abs(dx);
        } else if (key === 'ArrowUp') {
          inDirection = dy < -8;
          primaryDist = -dy;
          crossDist = Math.abs(dx);
        }

        if (!inDirection) continue;

        // Weight orthogonal alignment heavily so D-Pad stays in expected rows/columns
        const score = primaryDist + crossDist * 2.4;
        if (score < bestScore) {
          bestScore = score;
          bestEl = cand;
        }
      }

      if (bestEl) {
        e.preventDefault();
        bestEl.focus();
        bestEl.scrollIntoView({
          behavior: 'smooth',
          block: 'nearest',
          inline: 'nearest',
        });
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enabled]);
}
