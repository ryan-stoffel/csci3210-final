import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import type { NextFunction, Request, Response } from 'express';
import type { User } from './db.ts';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
const KEY_LEN = 64;
const SESSION_MS = 1000 * 60 * 60 * 24 * 7;
export const COOKIE = 'shelf_session';

// Stored as "salt:hash" in hex. scrypt is memory-hard, so offline cracking is slow.
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, KEY_LEN);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [saltHex, hashHex] = stored.split(':');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scryptAsync(password, Buffer.from(saltHex, 'hex'), KEY_LEN);
  return timingSafeEqual(actual, expected);
}

// Hash used to burn equal time when a login names an unknown user.
export const DUMMY_HASH = await hashPassword('timing-equalizer');

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

// Only the token's SHA-256 is stored, so a leaked database cannot be replayed as cookies.
export function createSession(db: DatabaseSync, res: Response, userId: number): void {
  const token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
    sha256(token),
    userId,
    Date.now() + SESSION_MS,
  );
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: SESSION_MS,
    path: '/',
  });
}

export function readToken(req: Request): string | undefined {
  const header = req.headers.cookie ?? '';
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE) return rest.join('=');
  }
  return undefined;
}

export function destroySession(db: DatabaseSync, req: Request, res: Response): void {
  const token = readToken(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  res.clearCookie(COOKIE, { path: '/' });
}

// Signs out every other device after a password change.
export function dropOtherSessions(db: DatabaseSync, req: Request, userId: number): void {
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(
    userId,
    sha256(readToken(req) ?? ''),
  );
}

// Loads the signed-in user on every request. The role comes from the users
// table, not the cookie, so a role change applies on the next request.
export function loadUser(db: DatabaseSync) {
  const find = db.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
  );
  return (req: Request, _res: Response, next: NextFunction) => {
    const token = readToken(req);
    req.user = token ? (find.get(sha256(token), Date.now()) as User | undefined) : undefined;
    next();
  };
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.user) return void res.status(401).json({ error: 'Please sign in to continue.' });
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.user) return void res.status(401).json({ error: 'Please sign in to continue.' });
  if (req.user.role !== 'admin') return void res.status(403).json({ error: 'Admin access required.' });
  next();
}

// Fixed-window limiter keyed by IP that counts failed attempts only, so a
// password guesser is stopped while people who sign in successfully never are.
// ponytail: in-memory, per process. Move to a shared store if the app runs on several instances.
export function rateLimit(maxFailures: number, windowMs: number) {
  const hits = new Map<string, { count: number; reset: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip ?? 'unknown';
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.reset < now) {
      entry = { count: 0, reset: now + windowMs };
      hits.set(key, entry);
    }
    if (entry.count >= maxFailures) {
      res.setHeader('Retry-After', Math.ceil((entry.reset - now) / 1000));
      return void res.status(429).json({ error: 'Too many failed attempts. Please wait a minute and try again.' });
    }
    const counted = entry;
    res.on('finish', () => {
      if (res.statusCode >= 400) counted.count++;
    });
    next();
  };
}

declare global {
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}
