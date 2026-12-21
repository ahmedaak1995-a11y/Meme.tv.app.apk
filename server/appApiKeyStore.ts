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

class AppApiKeyStore {
  private keys: StoredAppKeyRecord[] = [];
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;

  constructor() {
    this.loadFromDisk();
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

  createKey(rawName: string): { meta: PublicAppKeyMeta; rawKey: string } {
    const cleanName = (rawName || '').trim().slice(0, 64) || 'تطبيق أندرويد / Smart TV';
    if (this.keys.length >= MAX_KEYS) {
      // Drop oldest revoked or oldest key if cap reached
      const revokedIdx = this.keys.findIndex((k) => !k.active);
      if (revokedIdx >= 0) this.keys.splice(revokedIdx, 1);
      else this.keys.shift();
    }

    const rawKey = `${KEY_PREFIX}${crypto.randomBytes(24).toString('base64url')}`;
    const salt = crypto.randomBytes(16).toString('hex');
    const hashHex = crypto.scryptSync(rawKey, salt, 64).toString('hex');

    const record: StoredAppKeyRecord = {
      id: `key_${crypto.randomBytes(6).toString('hex')}`,
      name: cleanName,
      prefix: `${rawKey.slice(0, 16)}...`,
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
    if (!candidate.startsWith(KEY_PREFIX) || candidate.length < 24 || candidate.length > 128) {
      return null;
    }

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
