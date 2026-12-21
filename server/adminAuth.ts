import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || 'meme').trim() || 'meme';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'meme';
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

const SESSION_SECRET =
  (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim()) ||
  crypto.randomBytes(32).toString('hex');

const PASSWORD_SALT = crypto.randomBytes(16);
const STORED_PASSWORD_HASH = crypto.scryptSync(ADMIN_PASSWORD, PASSWORD_SALT, 64);

function timingSafeStringEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function verifyAdminCredentials(username: string, password: string): boolean {
  const cleanUser = typeof username === 'string' ? username.trim() : '';
  const cleanPass = typeof password === 'string' ? password : '';
  if (!cleanUser || !cleanPass) return false;

  const userOk = timingSafeStringEqual(cleanUser, ADMIN_USERNAME);
  const candidateHash = crypto.scryptSync(cleanPass, PASSWORD_SALT, 64);
  const passOk = crypto.timingSafeEqual(candidateHash, STORED_PASSWORD_HASH);
  return userOk && passOk;
}

interface SessionPayload {
  sub: string;
  iat: number;
  exp: number;
  nonce: string;
}

export function issueAdminToken(username: string): { token: string; expiresAt: string } {
  const now = Date.now();
  const payload: SessionPayload = {
    sub: username.trim(),
    iat: now,
    exp: now + TOKEN_TTL_MS,
    nonce: crypto.randomBytes(8).toString('hex'),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64url');
  return {
    token: `${encodedPayload}.${sig}`,
    expiresAt: new Date(payload.exp).toISOString(),
  };
}

export function verifyAdminToken(token: string): SessionPayload | null {
  const trimmed = token.trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0) return null;

  const encodedPayload = trimmed.slice(0, dotIdx);
  const providedSig = trimmed.slice(dotIdx + 1);
  if (!encodedPayload || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64url');

  const sigBufA = Buffer.from(providedSig, 'utf8');
  const sigBufB = Buffer.from(expectedSig, 'utf8');
  if (sigBufA.length !== sigBufB.length || !crypto.timingSafeEqual(sigBufA, sigBufB)) {
    return null;
  }

  try {
    const payload = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8')
    ) as SessionPayload;
    if (!payload || typeof payload.exp !== 'number' || Date.now() > payload.exp) {
      return null;
    }
    if (!payload.sub || !timingSafeStringEqual(payload.sub, ADMIN_USERNAME)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function extractBearerToken(req: Request): string {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || '';
}

export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  const session = token ? verifyAdminToken(token) : null;
  if (!session) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(401).json({ error: 'مطلوب تسجيل الدخول إلى لوحة التحكم' });
    return;
  }
  next();
}
