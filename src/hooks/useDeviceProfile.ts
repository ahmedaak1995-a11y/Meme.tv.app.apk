import { useEffect, useState } from 'react';

export type DeviceClass = 'mobile' | 'tablet' | 'desktop' | 'smart-tv';
export type OperatingSystem = 'ios' | 'android' | 'windows' | 'macos' | 'linux' | 'tv' | 'other';
export type InputMode = 'touch' | 'pointer' | 'remote';
export type ScreenTier = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'uhd';

export interface DeviceProfile {
  device: DeviceClass;
  os: OperatingSystem;
  input: InputMode;
  screen: ScreenTier;
  orientation: 'portrait' | 'landscape';
  width: number;
  height: number;
  dpr: number;
  reducedMotion: boolean;
  saveData: boolean;
  isStandalonePwa: boolean;
  recommendedBufferSeconds: number;
  recommendedQualityCap: '4k' | 'fhd' | 'hd' | 'sd';
}

function detectOS(ua: string, platform: string, maxTouchPoints: number): OperatingSystem {
  const lower = ua.toLowerCase();
  if (
    /smart-tv|smarttv|googletv|android tv|aftb|aftm|aftt|afts|bravia|tizen|web0s|webos|netcast|hbbtv|viera|chromecast|crkey|roku|shield|mibox/.test(
      lower
    )
  ) {
    return 'tv';
  }
  if (/iphone|ipad|ipod/.test(lower) || (platform === 'MacIntel' && maxTouchPoints > 1)) {
    return 'ios';
  }
  if (/android/.test(lower)) return 'android';
  if (/win/.test(lower) || /win/.test(platform.toLowerCase())) return 'windows';
  if (/mac/.test(lower) || /mac/.test(platform.toLowerCase())) return 'macos';
  if (/linux/.test(lower)) return 'linux';
  return 'other';
}

function detectDeviceClass(
  os: OperatingSystem,
  width: number,
  height: number,
  ua: string,
  hasTouch: boolean
): DeviceClass {
  const lower = ua.toLowerCase();
  if (
    os === 'tv' ||
    /smart-tv|smarttv|googletv|android tv|tizen|webos|hbbtv|playstation|xbox/.test(lower) ||
    (width >= 1800 && !hasTouch)
  ) {
    return 'smart-tv';
  }
  const minDim = Math.min(width, height);
  const maxDim = Math.max(width, height);
  if (/mobile|iphone|ipod|android.*mobile/.test(lower) || (minDim < 600 && maxDim < 1000)) {
    return 'mobile';
  }
  if (
    /ipad|tablet|playbook|silk/.test(lower) ||
    (hasTouch && minDim >= 600 && maxDim <= 1400) ||
    (width >= 640 && width < 1024)
  ) {
    return 'tablet';
  }
  return 'desktop';
}

function detectScreenTier(width: number): ScreenTier {
  if (width >= 2560) return 'uhd';
  if (width >= 1440) return 'xl';
  if (width >= 1024) return 'lg';
  if (width >= 768) return 'md';
  if (width >= 480) return 'sm';
  return 'xs';
}

function readProfile(): DeviceProfile {
  if (typeof window === 'undefined') {
    return {
      device: 'desktop',
      os: 'other',
      input: 'pointer',
      screen: 'lg',
      orientation: 'landscape',
      width: 1280,
      height: 720,
      dpr: 1,
      reducedMotion: false,
      saveData: false,
      isStandalonePwa: false,
      recommendedBufferSeconds: 36,
      recommendedQualityCap: 'fhd',
    };
  }

  const ua = navigator.userAgent || '';
  const platform = navigator.platform || '';
  const maxTouchPoints = navigator.maxTouchPoints || 0;
  const width = window.innerWidth || 1280;
  const height = window.innerHeight || 720;
  const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
  const coarsePointer = Boolean(window.matchMedia?.('(pointer: coarse)').matches);
  const hasTouch = coarsePointer || maxTouchPoints > 0 || 'ontouchstart' in window;

  const os = detectOS(ua, platform, maxTouchPoints);
  const device = detectDeviceClass(os, width, height, ua, hasTouch);
  const screen = detectScreenTier(width);
  const orientation: 'portrait' | 'landscape' = width >= height ? 'landscape' : 'portrait';
  const input: InputMode =
    device === 'smart-tv' ? 'remote' : hasTouch && device !== 'desktop' ? 'touch' : 'pointer';

  const reducedMotion = Boolean(
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  );
  const navConn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  const saveData = Boolean(navConn?.saveData);
  const isStandalonePwa = Boolean(
    window.matchMedia?.('(display-mode: standalone)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone
  );

  // Adaptive playback buffers & resolution cap tailored to device hardware/screen
  const effectivePixels = width * dpr;
  let recommendedQualityCap: DeviceProfile['recommendedQualityCap'] = 'fhd';
  if (saveData) recommendedQualityCap = 'sd';
  else if (device === 'smart-tv' || effectivePixels >= 2400) recommendedQualityCap = '4k';
  else if (device === 'mobile' && effectivePixels < 900) recommendedQualityCap = 'hd';

  const recommendedBufferSeconds = saveData
    ? 22
    : device === 'smart-tv' || device === 'desktop'
      ? 45
      : device === 'tablet'
        ? 36
        : 28;

  return {
    device,
    os,
    input,
    screen,
    orientation,
    width,
    height,
    dpr,
    reducedMotion,
    saveData,
    isStandalonePwa,
    recommendedBufferSeconds,
    recommendedQualityCap,
  };
}

function applyProfileToDocument(profile: DeviceProfile): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.device = profile.device;
  root.dataset.os = profile.os;
  root.dataset.input = profile.input;
  root.dataset.screen = profile.screen;
  root.dataset.orientation = profile.orientation;
  root.dataset.motion = profile.reducedMotion ? 'reduced' : 'full';
  root.dataset.pwa = profile.isStandalonePwa ? 'standalone' : 'browser';
}

export function useDeviceProfile(): DeviceProfile {
  const [profile, setProfile] = useState<DeviceProfile>(() => {
    const initial = readProfile();
    applyProfileToDocument(initial);
    return initial;
  });

  useEffect(() => {
    let rafId = 0;
    const sync = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const next = readProfile();
        applyProfileToDocument(next);
        setProfile((prev) => {
          if (
            prev.device === next.device &&
            prev.os === next.os &&
            prev.input === next.input &&
            prev.screen === next.screen &&
            prev.orientation === next.orientation &&
            prev.reducedMotion === next.reducedMotion &&
            prev.saveData === next.saveData &&
            Math.abs(prev.width - next.width) < 16
          ) {
            return prev;
          }
          return next;
        });
      });
    };

    sync();
    window.addEventListener('resize', sync, { passive: true });
    window.addEventListener('orientationchange', sync, { passive: true });
    const motionMq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    motionMq?.addEventListener?.('change', sync);

    // Switch input mode smoothly when user uses TV D-pad/keyboard vs touch vs mouse
    const onKeyDown = (e: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        document.documentElement.dataset.input = 'remote';
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        document.documentElement.dataset.input = 'touch';
      } else if (e.pointerType === 'mouse') {
        document.documentElement.dataset.input = 'pointer';
      }
    };
    window.addEventListener('keydown', onKeyDown, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', sync);
      window.removeEventListener('orientationchange', sync);
      motionMq?.removeEventListener?.('change', sync);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, []);

  return profile;
}
