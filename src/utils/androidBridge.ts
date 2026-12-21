export interface DramaLiveAndroidNativeBridge {
  setKeepScreenOn?: (keepOn: boolean) => void;
  setLandscape?: (landscape: boolean) => void;
  saveServerUrl?: (newBaseUrl: string) => void;
  syncRemoteConfig?: () => void;
  getCachedConfig?: () => string;
  exitApp?: () => void;
}

declare global {
  interface Window {
    DramaLiveAndroid?: DramaLiveAndroidNativeBridge;
    __dramaLiveHandleBack?: () => boolean;
  }
}

export function isAndroidAppWrapper(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.DramaLiveAndroid);
}

export function syncNativeKeepScreenOn(active: boolean): void {
  try {
    window.DramaLiveAndroid?.setKeepScreenOn?.(active);
  } catch {
    // ignore outside native wrapper
  }
}

export function syncNativeLandscape(landscape: boolean): void {
  try {
    window.DramaLiveAndroid?.setLandscape?.(landscape);
  } catch {
    // ignore outside native wrapper
  }
}

export function pushAndroidServerBaseUrl(baseUrl: string): void {
  try {
    window.DramaLiveAndroid?.saveServerUrl?.(baseUrl);
    window.DramaLiveAndroid?.syncRemoteConfig?.();
  } catch {
    // ignore outside native wrapper
  }
}

export function triggerAndroidRemoteSync(): void {
  try {
    window.DramaLiveAndroid?.syncRemoteConfig?.();
  } catch {
    // ignore outside native wrapper
  }
}

export function registerAndroidBackHandler(handler: () => boolean): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.__dramaLiveHandleBack = handler;
  return () => {
    if (window.__dramaLiveHandleBack === handler) {
      delete window.__dramaLiveHandleBack;
    }
  };
}
