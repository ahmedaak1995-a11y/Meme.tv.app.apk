import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const KEYS_PATH = path.join(DATA_DIR, 'app-api-keys.json');
const KEY_PREFIX = 'meme_live_';
const MAX_KEYS = 25;

export interface PublicAppKeyMeta {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  requestCount: number;
  active: boolean;
}

interface StoredAppKeyRecord extends PublicAppKeyMeta {
  salt: string;
  hashHex: string;
}

interface StoredKeysFile {
  version: number;
  updatedAt: string;
  keys: StoredAppKeyRecord[];
}

function toPublicMeta(rec: StoredAppKeyRecord): PublicAppKeyMeta {
  return {
    id: rec.id,
    name: rec.name,
    prefix: rec.prefix,
    createdAt: rec.createdAt,
    lastUsedAt: rec.lastUsedAt,
    requestCount: rec.requestCount,
    active: rec.active,
  };
}

const CUSTOM_KEY_PATTERN = /^[\x21-\x7E]{8,128}$/;

class AppApiKeyStore {
  private keys: StoredAppKeyRecord[] = [];
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private envRequestCount = 0;
  private envLastUsedAt: string | null = null;

  constructor() {
    this.loadFromDisk();
  }

  private getEnvKey(): string {
    const raw = process.env.MEME_API_KEY;
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    return CUSTOM_KEY_PATTERN.test(trimmed) ? trimmed : '';
  }

  isEnvKeyConfigured(): boolean {
    return this.getEnvKey().length > 0;
  }

  private verifyEnvKey(candidate: string): PublicAppKeyMeta | null {
    const envKey = this.getEnvKey();
    if (!envKey) return null;
    const expectedDigest = crypto.createHash('sha256').update(envKey, 'utf8').digest();
    const actualDigest = crypto.createHash('sha256').update(candidate, 'utf8').digest();
    if (!crypto.timingSafeEqual(expectedDigest, actualDigest)) return null;
    this.envLastUsedAt = new Date().toISOString();
    this.envRequestCount += 1;
    return {
      id: 'env_primary',
      name: 'Env Primary Key (MEME_API_KEY)',
      prefix: `env:${envKey.slice(0, 3)}***`,
      createdAt: 'env',
      lastUsedAt: this.envLastUsedAt,
      requestCount: this.envRequestCount,
      active: true,
    };
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(KEYS_PATH)) return;
      const raw = fs.readFileSync(KEYS_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredKeysFile>;
      if (parsed && Array.isArray(parsed.keys)) {
        this.keys = parsed.keys.filter(
          (k): k is StoredAppKeyRecord =>
            Boolean(k && typeof k.id === 'string' && typeof k.hashHex === 'string' && typeof k.salt === 'string')
        );
      }
    } catch {
      this.keys = [];
    }
  }

  private saveToDiskNow(): void {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const payload: StoredKeysFile = {
        version: 1,
        updatedAt: new Date().toISOString(),
        keys: this.keys,
      };
      const tmpPath = `${KEYS_PATH}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmpPath, KEYS_PATH);
      this.dirty = false;
    } catch {
      // Non-fatal on read-only filesystem
    }
  }

  private scheduleSave(): void {
    if (!this.dirty || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveToDiskNow();
    }, 800);
  }

  listKeys(): PublicAppKeyMeta[] {
    return this.keys.map(toPublicMeta);
  }

  createKey(rawName: string, customKey?: string): { meta: PublicAppKeyMeta; rawKey: string } {
    const cleanName = (rawName || '').trim().slice(0, 64) || 'تطبيق أندرويد / Smart TV';
    const trimmedCustom = typeof customKey === 'string' ? customKey.trim() : '';

    if (trimmedCustom) {
      if (!CUSTOM_KEY_PATTERN.test(trimmedCustom)) {
        throw new Error('المفتاح المخصص يجب أن يتكون من 8 إلى 128 رمزاً بدون مسافات.');
      }
      if (this.verifyKey(trimmedCustom)) {
        throw new Error('هذا المفتاح مسجل ونشط بالفعل.');
      }
    }

    if (this.keys.length >= MAX_KEYS) {
      // Drop oldest revoked or oldest key if cap reached
      const revokedIdx = this.keys.findIndex((k) => !k.active);
      if (revokedIdx >= 0) this.keys.splice(revokedIdx, 1);
      else this.keys.shift();
    }

    const rawKey = trimmedCustom || `${KEY_PREFIX}${crypto.randomBytes(24).toString('base64url')}`;
    const salt = crypto.randomBytes(16).toString('hex');
    const hashHex = crypto.scryptSync(rawKey, salt, 64).toString('hex');
    const prefix = trimmedCustom
      ? `${rawKey.slice(0, 3)}***${rawKey.slice(-2)}`
      : `${rawKey.slice(0, 16)}...`;

    const record: StoredAppKeyRecord = {
      id: `key_${crypto.randomBytes(6).toString('hex')}`,
      name: cleanName,
      prefix,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      requestCount: 0,
      active: true,
      salt,
      hashHex,
    };

    this.keys.unshift(record);
    this.saveToDiskNow();
    return { meta: toPublicMeta(record), rawKey };
  }

  verifyKey(rawKey: string): PublicAppKeyMeta | null {
    const candidate = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (!candidate || candidate.length < 8 || candidate.length > 128) {
      return null;
    }

    const envMatch = this.verifyEnvKey(candidate);
    if (envMatch) return envMatch;

    for (const rec of this.keys) {
      if (!rec.active) continue;
      try {
        const expectedBuf = Buffer.from(rec.hashHex, 'hex');
        const actualBuf = crypto.scryptSync(candidate, rec.salt, 64);
        if (expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf)) {
          rec.lastUsedAt = new Date().toISOString();
          rec.requestCount += 1;
          this.dirty = true;
          this.scheduleSave();
          return toPublicMeta(rec);
        }
      } catch {
        // continue checking
      }
    }
    return null;
  }

  revokeKey(id: string): boolean {
    const found = this.keys.find((k) => k.id === id);
    if (!found) return false;
    found.active = false;
    this.saveToDiskNow();
    return true;
  }

  deleteKey(id: string): boolean {
    const prevLen = this.keys.length;
    this.keys = this.keys.filter((k) => k.id !== id);
    if (this.keys.length !== prevLen) {
      this.saveToDiskNow();
      return true;
    }
    return false;
  }
}

export const appApiKeyStore = new AppApiKeyStore();
