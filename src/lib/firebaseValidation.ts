export type SyncQualityTier = 'auto' | '4k' | 'fhd' | 'hd' | 'sd';

export const BLUEPRINT_LIMITS = {
  idMaxLen: 128,
  emailMaxLen: 254,
  displayNameMaxLen: 120,
  titleMaxLen: 160,
  topicIdMaxLen: 128,
  urlMaxLen: 1024,
  validIdRegex: /^[a-zA-Z0-9_\-]+$/,
  validHttpUrlRegex: /^https?:\/\/.+/,
} as const;

const ALLOWED_QUALITIES = new Set<SyncQualityTier>([
  'auto',
  '4k',
  'fhd',
  'hd',
  'sd',
]);

function hashString(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return hash;
}

export function sanitizeDocId(raw: string): string {
  const cleaned = raw
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, BLUEPRINT_LIMITS.idMaxLen);
  if (!cleaned || !BLUEPRINT_LIMITS.validIdRegex.test(cleaned)) {
    return 'item_' + Math.abs(hashString(raw)).toString(36).slice(0, 16);
  }
  return cleaned;
}

export function clampString(
  value: string | null | undefined,
  maxLen: number
): string {
  return (value ?? '').trim().slice(0, maxLen);
}

export function normalizeOptionalHttpUrl(
  url: string | null | undefined
): string {
  const trimmed = clampString(url, BLUEPRINT_LIMITS.urlMaxLen);
  if (!trimmed) return '';
  return BLUEPRINT_LIMITS.validHttpUrlRegex.test(trimmed) ? trimmed : '';
}

export function normalizeAuthorizedStreamUrl(
  url: string | null | undefined
): string | null {
  const trimmed = clampString(url, BLUEPRINT_LIMITS.urlMaxLen);
  if (trimmed.length < 8 || !BLUEPRINT_LIMITS.validHttpUrlRegex.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function normalizeQuality(
  value: string | null | undefined
): SyncQualityTier {
  const lower = (value ?? '').toLowerCase() as SyncQualityTier;
  return ALLOWED_QUALITIES.has(lower) ? lower : 'auto';
}
