import crypto from 'node:crypto';
import type { StreamClearKey } from '../src/types/broadcast.ts';

export interface VaultEntry {
  token: string;
  url: string;
  headers: Record<string, string>;
  acceptSSL: boolean;
  hasClearKey: boolean;
  clearKey?: StreamClearKey;
  format?: string;
  createdAt: number;
  lastAccessAt: number;
}

const TOKEN_TTL_MS = 4 * 60 * 60 * 1000;
const MAX_VAULT_ENTRIES = 12_000;

class StreamVault {
  private entries = new Map<string, VaultEntry>();
  private keyToToken = new Map<string, string>();
  private secret = crypto.randomBytes(24);

  private buildCompositeKey(
    url: string,
    headers: Record<string, string>,
    acceptSSL: boolean,
    hasClearKey: boolean
  ): string {
    const sortedHeaders = Object.keys(headers)
      .sort()
      .map((k) => `${k}:${headers[k]}`)
      .join('|');
    return `${url}::${sortedHeaders}::${acceptSSL ? '1' : '0'}::${hasClearKey ? '1' : '0'}`;
  }

  private pruneIfNeeded(): void {
    const now = Date.now();
    for (const [tok, entry] of this.entries.entries()) {
      if (now - entry.lastAccessAt > TOKEN_TTL_MS) {
        this.entries.delete(tok);
      }
    }
    if (this.entries.size <= MAX_VAULT_ENTRIES) {
      return;
    }
    // Evict oldest accessed entries when exceeding cap
    const sorted = Array.from(this.entries.values()).sort(
      (a, b) => a.lastAccessAt - b.lastAccessAt
    );
    const excess = this.entries.size - Math.floor(MAX_VAULT_ENTRIES * 0.8);
    for (let i = 0; i < excess && i < sorted.length; i++) {
      this.entries.delete(sorted[i].token);
    }
  }

  register(params: {
    url: string;
    headers?: Record<string, string>;
    acceptSSL?: boolean;
    hasClearKey?: boolean;
    clearKey?: StreamClearKey;
    format?: string;
  }): string {
    const cleanHeaders: Record<string, string> = {};
    if (params.headers) {
      for (const [k, v] of Object.entries(params.headers)) {
        if (typeof v === 'string' && v.trim()) {
          cleanHeaders[k] = v.trim();
        }
      }
    }
    const acceptSSL = Boolean(params.acceptSSL);
    const hasClearKey = Boolean(params.hasClearKey || params.clearKey);
    const composite = this.buildCompositeKey(params.url, cleanHeaders, acceptSSL, hasClearKey);

    const existingToken = this.keyToToken.get(composite);
    if (existingToken && this.entries.has(existingToken)) {
      const existing = this.entries.get(existingToken)!;
      existing.lastAccessAt = Date.now();
      return existingToken;
    }

    this.pruneIfNeeded();

    const token = crypto
      .createHmac('sha256', this.secret)
      .update(composite)
      .digest('base64url')
      .slice(0, 22);

    const now = Date.now();
    this.entries.set(token, {
      token,
      url: params.url,
      headers: cleanHeaders,
      acceptSSL,
      hasClearKey,
      clearKey: params.clearKey,
      format: params.format,
      createdAt: now,
      lastAccessAt: now,
    });
    this.keyToToken.set(composite, token);
    return token;
  }

  resolve(token: string): VaultEntry | null {
    const clean = token.trim();
    if (!clean) return null;
    const entry = this.entries.get(clean);
    if (!entry) return null;
    if (Date.now() - entry.lastAccessAt > TOKEN_TTL_MS) {
      this.entries.delete(clean);
      return null;
    }
    entry.lastAccessAt = Date.now();
    return entry;
  }

  buildOpaquePath(params: {
    url: string;
    headers?: Record<string, string>;
    acceptSSL?: boolean;
    hasClearKey?: boolean;
    clearKey?: StreamClearKey;
    format?: string;
    extHint?: string;
  }): string {
    const token = this.register(params);
    const ext = params.extHint
      ? params.extHint
      : params.format === 'dash' || params.url.toLowerCase().includes('.mpd')
        ? 'manifest.mpd'
        : params.format === 'hls' || params.url.toLowerCase().includes('.m3u8')
          ? 'playlist.m3u8'
          : params.format === 'audio'
            ? 'radio.aac'
            : 'media.bin';
    return `/api/s/${token}/${ext}`;
  }

  clear(): void {
    this.entries.clear();
    this.keyToToken.clear();
  }
}

export const streamVault = new StreamVault();
