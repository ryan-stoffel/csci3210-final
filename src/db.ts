import { DatabaseSync } from 'node:sqlite';

export const STATUSES = ['want', 'reading', 'finished'] as const;
export const GENRES = [
  'Fiction',
  'Nonfiction',
  'Fantasy',
  'Sci-Fi',
  'Mystery',
  'Biography',
  'History',
  'Science',
  'Technology',
  'Self-Help',
  'Other',
] as const;
export const ROLES = ['user', 'admin'] as const;

export type Status = (typeof STATUSES)[number];
export type Role = (typeof ROLES)[number];

export type User = {
  id: number;
  username: string;
  password_hash: string;
  role: Role;
  display_name: string;
  bio: string;
  yearly_goal: number;
  created_at: string;
};

export type Book = {
  id: number;
  user_id: number;
  title: string;
  author: string;
  genre: string;
  pages: number;
  current_page: number;
  status: Status;
  rating: number | null;
  review: string;
  created_at: string;
  finished_at: string | null;
};

// Opens the database and creates the schema. CHECK constraints back up the
// route validation so bad data cannot land even if a route misses a case.
export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
      display_name TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT '',
      yearly_goal INTEGER NOT NULL DEFAULT 12 CHECK (yearly_goal BETWEEN 1 AND 365),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS books (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      author TEXT NOT NULL,
      genre TEXT NOT NULL,
      pages INTEGER NOT NULL CHECK (pages > 0),
      current_page INTEGER NOT NULL DEFAULT 0 CHECK (current_page BETWEEN 0 AND pages),
      status TEXT NOT NULL DEFAULT 'want' CHECK (status IN ('want', 'reading', 'finished')),
      rating INTEGER CHECK (rating BETWEEN 1 AND 5),
      review TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      finished_at TEXT
    );

    CREATE INDEX IF NOT EXISTS books_user ON books(user_id);
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
  `);
  return db;
}
