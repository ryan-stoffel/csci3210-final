import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  createSession,
  destroySession,
  dropOtherSessions,
  DUMMY_HASH,
  hashPassword,
  loadUser,
  rateLimit,
  requireAdmin,
  requireAuth,
  verifyPassword,
} from './auth.ts';
import { type Book, GENRES, ROLES, STATUSES, type Status, type User } from './db.ts';

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const bad = (message: string) => new HttpError(400, message);

// Validators throw a 400 with a message the UI shows as-is.
function text(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== 'string') throw bad(`${label} is required.`);
  const v = value.trim();
  if (v.length < min) throw bad(min === 1 ? `${label} is required.` : `${label} must be at least ${min} characters.`);
  if (v.length > max) throw bad(`${label} must be ${max} characters or fewer.`);
  return v;
}

function int(value: unknown, label: string, min: number, max: number): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) {
    throw bad(`${label} must be a whole number from ${min} to ${max}.`);
  }
  return n;
}

function oneOf<T extends string>(value: unknown, label: string, options: readonly T[]): T {
  if (!options.includes(value as T)) throw bad(`${label} must be one of: ${options.join(', ')}.`);
  return value as T;
}

function idParam(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, 'Not found.');
  return id;
}

type BookFields = Omit<Book, 'id' | 'user_id' | 'created_at'>;

// Builds a valid book from a request body. With `base` (an update) every field
// is optional. Keeps status, page, and rating consistent with each other:
// finishing sets the page to the end, reaching the end finishes the book,
// and only finished books carry a rating.
export function applyBook(body: Record<string, unknown>, base?: Book): BookFields {
  const has = (k: string) => body[k] !== undefined || !base;
  const title = has('title') ? text(body.title, 'Title', 1, 200) : base!.title;
  const author = has('author') ? text(body.author, 'Author', 1, 120) : base!.author;
  const genre = has('genre') ? oneOf(body.genre, 'Genre', GENRES) : base!.genre;
  const pages = has('pages') ? int(body.pages, 'Pages', 1, 20000) : base!.pages;

  const statusGiven = body.status !== undefined;
  let status: Status = statusGiven ? oneOf(body.status, 'Status', STATUSES) : (base?.status ?? 'want');
  let currentPage =
    body.current_page !== undefined
      ? int(body.current_page, 'Current page', 0, pages)
      : Math.min(base?.current_page ?? 0, pages);

  if (!statusGiven && body.current_page !== undefined) {
    if (currentPage === pages) status = 'finished';
    else if (currentPage > 0 || status === 'finished') status = 'reading';
  }
  if (status === 'finished') currentPage = pages;
  if (status === 'want') currentPage = 0;

  let rating = body.rating !== undefined ? (body.rating === null ? null : int(body.rating, 'Rating', 1, 5)) : (base?.rating ?? null);
  if (status !== 'finished') {
    if (body.rating !== undefined && body.rating !== null) throw bad('Only finished books can be rated.');
    rating = null;
  }

  const review = body.review !== undefined ? text(body.review, 'Review', 0, 2000) : (base?.review ?? '');
  const finished_at = status === 'finished' ? (base?.finished_at ?? new Date().toISOString()) : null;

  return { title, author, genre, pages, current_page: currentPage, status, rating, review, finished_at };
}

const SORTS: Record<string, string> = {
  recent: 'created_at DESC, id DESC',
  title: 'title COLLATE NOCASE ASC',
  author: 'author COLLATE NOCASE ASC, title COLLATE NOCASE ASC',
  rating: 'rating IS NULL, rating DESC, title COLLATE NOCASE ASC',
  progress: 'CAST(current_page AS REAL) / pages DESC, title COLLATE NOCASE ASC',
};

const publicUser = (u: User) => ({
  id: u.id,
  username: u.username,
  role: u.role,
  display_name: u.display_name,
  bio: u.bio,
  yearly_goal: u.yearly_goal,
  created_at: u.created_at,
});

// Builds the Express app around an open database. Tests pass an in-memory one.
export function createApp(db: DatabaseSync) {
  const app = express();
  if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(helmet());
  app.use(express.static(join(import.meta.dirname, '..', 'public')));
  app.use('/api', express.json({ limit: '20kb' }));
  app.use(loadUser(db));

  // CSRF defense on top of SameSite=Lax cookies: writes must be JSON (a cross-site
  // form cannot send that without a CORS preflight) and from this origin.
  app.use('/api', (req, _res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    if (!req.headers['content-type']?.startsWith('application/json')) {
      throw new HttpError(415, 'Requests must send JSON.');
    }
    const origin = req.headers.origin;
    if (origin && (!URL.canParse(origin) || new URL(origin).host !== req.headers.host)) throw new HttpError(403, 'Cross-origin request blocked.');
    next();
  });

  const authLimit = rateLimit(10, 60_000);

  // Feature 1: registration
  app.post('/api/auth/register', authLimit, async (req, res) => {
    const username = text(req.body.username, 'Username', 3, 24);
    if (!/^[A-Za-z0-9_]+$/.test(username)) throw bad('Username can only use letters, numbers, and underscores.');
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    if (password.length < 8 || password.length > 128) throw bad('Password must be 8 to 128 characters.');
    if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) throw bad('Password must include a letter and a number.');
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
      throw new HttpError(409, 'That username is taken.');
    }
    const hash = await hashPassword(password);
    const { lastInsertRowid } = db
      .prepare('INSERT INTO users (username, password_hash, display_name) VALUES (?, ?, ?)')
      .run(username, hash, username);
    createSession(db, res, Number(lastInsertRowid));
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(lastInsertRowid) as User;
    res.status(201).json(publicUser(user));
  });

  // Feature 2: sign in
  app.post('/api/auth/login', authLimit, async (req, res) => {
    const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    if (!username || !password) throw bad('Enter your username and password.');
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username) as User | undefined;
    const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !ok) throw new HttpError(401, 'Incorrect username or password.');
    createSession(db, res, user.id);
    res.json(publicUser(user));
  });

  // Feature 3: sign out
  app.post('/api/auth/logout', (req, res) => {
    destroySession(db, req, res);
    res.json({ ok: true });
  });

  // Returns null instead of a 401 when signed out, so the first page load logs no console error.
  app.get('/api/session', (req, res) => {
    res.json({ user: req.user ? publicUser(req.user) : null });
  });

  app.get('/api/genres', (_req, res) => {
    res.json(GENRES);
  });

  // Feature 5: profile

  app.put('/api/me', requireAuth, (req, res) => {
    const display = text(req.body.display_name, 'Display name', 1, 50);
    const bio = text(req.body.bio ?? '', 'Bio', 0, 300);
    const goal = int(req.body.yearly_goal, 'Yearly goal', 1, 365);
    db.prepare('UPDATE users SET display_name = ?, bio = ?, yearly_goal = ? WHERE id = ?').run(
      display,
      bio,
      goal,
      req.user!.id,
    );
    res.json(publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as User));
  });

  // Feature 6: password change
  app.put('/api/me/password', requireAuth, authLimit, async (req, res) => {
    const current = typeof req.body.current_password === 'string' ? req.body.current_password : '';
    const next = typeof req.body.new_password === 'string' ? req.body.new_password : '';
    if (!(await verifyPassword(current, req.user!.password_hash))) throw bad('Current password is incorrect.');
    if (next.length < 8 || next.length > 128) throw bad('New password must be 8 to 128 characters.');
    if (!/[A-Za-z]/.test(next) || !/\d/.test(next)) throw bad('New password must include a letter and a number.');
    if (next === current) throw bad('New password must be different from the current one.');
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(next), req.user!.id);
    dropOtherSessions(db, req, req.user!.id);
    res.json({ ok: true });
  });

  // Features 8 and 13: list with search, filters, and sort
  app.get('/api/books', requireAuth, (req, res) => {
    const where = ['user_id = ?'];
    const params: (string | number)[] = [req.user!.id];
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    if (q) {
      // Escape LIKE wildcards so "%" and "_" match literally.
      const like = `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
      where.push("(title LIKE ? ESCAPE '\\' OR author LIKE ? ESCAPE '\\')");
      params.push(like, like);
    }
    if (STATUSES.includes(req.query.status as Status)) {
      where.push('status = ?');
      params.push(req.query.status as string);
    }
    if (GENRES.includes(req.query.genre as (typeof GENRES)[number])) {
      where.push('genre = ?');
      params.push(req.query.genre as string);
    }
    const order = SORTS[req.query.sort as string] ?? SORTS.recent;
    const books = db.prepare(`SELECT * FROM books WHERE ${where.join(' AND ')} ORDER BY ${order}`).all(...params);
    const total = (db.prepare('SELECT COUNT(*) AS n FROM books WHERE user_id = ?').get(req.user!.id) as { n: number }).n;
    res.json({ books, total });
  });

  // Feature 7: add book
  app.post('/api/books', requireAuth, (req, res) => {
    const b = applyBook(req.body ?? {});
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO books (user_id, title, author, genre, pages, current_page, status, rating, review, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(req.user!.id, b.title, b.author, b.genre, b.pages, b.current_page, b.status, b.rating, b.review, b.finished_at);
    res.status(201).json(db.prepare('SELECT * FROM books WHERE id = ?').get(lastInsertRowid));
  });

  // Every book route scopes by user_id, so one user can never read or change another's books.
  const ownBook = (req: Request): Book => {
    const book = db.prepare('SELECT * FROM books WHERE id = ? AND user_id = ?').get(idParam(req), req.user!.id);
    if (!book) throw new HttpError(404, 'Book not found.');
    return book as Book;
  };

  // Features 9, 11, 12: edit, progress, rating and review
  app.put('/api/books/:id', requireAuth, (req, res) => {
    const base = ownBook(req);
    const b = applyBook(req.body ?? {}, base);
    db.prepare(
      `UPDATE books SET title = ?, author = ?, genre = ?, pages = ?, current_page = ?, status = ?,
       rating = ?, review = ?, finished_at = ? WHERE id = ?`,
    ).run(b.title, b.author, b.genre, b.pages, b.current_page, b.status, b.rating, b.review, b.finished_at, base.id);
    res.json(db.prepare('SELECT * FROM books WHERE id = ?').get(base.id));
  });

  // Feature 10: delete
  app.delete('/api/books/:id', requireAuth, (req, res) => {
    const book = ownBook(req);
    db.prepare('DELETE FROM books WHERE id = ?').run(book.id);
    res.json({ ok: true });
  });

  // Feature 14: stats
  app.get('/api/stats', requireAuth, (req, res) => {
    const id = req.user!.id;
    const year = String(new Date().getFullYear());
    const totals = db
      .prepare(
        `SELECT COUNT(*) AS total,
          COALESCE(SUM(status = 'want'), 0) AS want,
          COALESCE(SUM(status = 'reading'), 0) AS reading,
          COALESCE(SUM(status = 'finished'), 0) AS finished,
          COALESCE(SUM(current_page), 0) AS pages_read,
          ROUND(AVG(rating), 1) AS avg_rating,
          COALESCE(SUM(status = 'finished' AND substr(finished_at, 1, 4) = ?), 0) AS finished_this_year
         FROM books WHERE user_id = ?`,
      )
      .get(year, id);
    const genres = db
      .prepare('SELECT genre, COUNT(*) AS count FROM books WHERE user_id = ? GROUP BY genre ORDER BY count DESC, genre')
      .all(id);
    res.json({ ...totals, year: Number(year), yearly_goal: req.user!.yearly_goal, genres });
  });

  // Feature 15: admin user management
  app.get('/api/admin/users', requireAdmin, (_req, res) => {
    res.json(
      db
        .prepare(
          `SELECT u.id, u.username, u.display_name, u.role, u.created_at, COUNT(b.id) AS book_count
           FROM users u LEFT JOIN books b ON b.user_id = u.id GROUP BY u.id ORDER BY u.id`,
        )
        .all(),
    );
  });

  app.put('/api/admin/users/:id/role', requireAdmin, (req, res) => {
    const id = idParam(req);
    const role = oneOf(req.body.role, 'Role', ROLES);
    if (id === req.user!.id) throw bad('You cannot change your own role.');
    const { changes } = db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
    if (!changes) throw new HttpError(404, 'User not found.');
    res.json({ ok: true });
  });

  app.delete('/api/admin/users/:id', requireAdmin, (req, res) => {
    const id = idParam(req);
    if (id === req.user!.id) throw bad('You cannot delete your own account here.');
    const { changes } = db.prepare('DELETE FROM users WHERE id = ?').run(id);
    if (!changes) throw new HttpError(404, 'User not found.');
    res.json({ ok: true });
  });

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found.')));

  // Known errors return their message. Anything else is logged and hidden from the client.
  app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return void res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.parse.failed') return void res.status(400).json({ error: 'Request body is not valid JSON.' });
    if (err.type === 'entity.too.large') return void res.status(413).json({ error: 'Request body is too large.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
  });

  return app;
}
