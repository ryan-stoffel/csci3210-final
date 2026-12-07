import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.ts';
import { hashPassword } from '../src/auth.ts';
import { openDb } from '../src/db.ts';

const db = openDb(':memory:');
let base = '';
let close: () => void;

before(async () => {
  db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('admin', ?, 'admin')").run(
    await hashPassword('admin-pass-1'),
  );
  const server = createApp(db).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
after(() => close());

// A signed-in browser stand-in that keeps its session cookie between calls.
function client() {
  let cookie = '';
  return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', cookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json(), setCookie: set };
  };
}

async function register(name: string) {
  const call = client();
  const res = await call('POST', '/api/auth/register', { username: name, password: 'password1' });
  assert.equal(res.status, 201);
  return call;
}

test('registration validates input, hashes passwords, and sets an HttpOnly cookie', async () => {
  const call = client();
  assert.equal((await call('POST', '/api/auth/register', { username: 'a', password: 'password1' })).status, 400);
  assert.equal((await call('POST', '/api/auth/register', { username: 'reader', password: 'short' })).status, 400);
  assert.equal((await call('POST', '/api/auth/register', { username: "x' OR 1=1", password: 'password1' })).status, 400);

  const ok = await call('POST', '/api/auth/register', { username: 'reader', password: 'password1' });
  assert.equal(ok.status, 201);
  assert.match(ok.setCookie ?? '', /HttpOnly/i);
  assert.equal(ok.body.password_hash, undefined);

  const stored = db.prepare("SELECT password_hash FROM users WHERE username = 'reader'").get() as { password_hash: string };
  assert.notEqual(stored.password_hash, 'password1');
  assert.equal((await client()('POST', '/api/auth/register', { username: 'READER', password: 'password1' })).status, 409);
});

test('login rejects wrong passwords and logout ends the session', async () => {
  await register('loginuser');
  const call = client();
  assert.equal((await call('POST', '/api/auth/login', { username: 'loginuser', password: 'wrongpass1' })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { username: 'loginuser', password: 'password1' })).status, 200);
  assert.equal((await call('GET', '/api/books')).status, 200);
  await call('POST', '/api/auth/logout');
  assert.equal((await call('GET', '/api/books')).status, 401);
});

test("users cannot see or change each other's books", async () => {
  const alice = await register('alice');
  const bob = await register('bob');
  const book = (await alice('POST', '/api/books', { title: 'Dune', author: 'Frank Herbert', genre: 'Sci-Fi', pages: 412 })).body;

  assert.equal((await bob('GET', '/api/books')).body.total, 0);
  assert.equal((await bob('PUT', `/api/books/${book.id}`, { title: 'Hacked' })).status, 404);
  assert.equal((await bob('DELETE', `/api/books/${book.id}`)).status, 404);
  assert.equal((await alice('GET', '/api/books?q=dune')).body.books[0].title, 'Dune');
});

test('progress, status, and rating stay consistent', async () => {
  const call = await register('progress');
  const book = (await call('POST', '/api/books', { title: 'Short', author: 'A', genre: 'Fiction', pages: 100 })).body;
  assert.equal(book.status, 'want');

  assert.equal((await call('PUT', `/api/books/${book.id}`, { rating: 5 })).status, 400);
  assert.equal((await call('PUT', `/api/books/${book.id}`, { current_page: 101 })).status, 400);

  const reading = (await call('PUT', `/api/books/${book.id}`, { current_page: 40 })).body;
  assert.equal(reading.status, 'reading');

  const done = (await call('PUT', `/api/books/${book.id}`, { current_page: 100 })).body;
  assert.equal(done.status, 'finished');
  assert.ok(done.finished_at);

  assert.equal((await call('PUT', `/api/books/${book.id}`, { rating: 4 })).body.rating, 4);
  const stats = (await call('GET', '/api/stats')).body;
  assert.equal(stats.finished_this_year, 1);
  assert.equal(stats.avg_rating, 4);
});

test('admin routes require the admin role, and role changes apply immediately', async () => {
  const user = await register('plain');
  assert.equal((await user('GET', '/api/admin/users')).status, 403);
  assert.equal((await client()('GET', '/api/admin/users')).status, 401);

  const admin = client();
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin-pass-1' });
  const users = (await admin('GET', '/api/admin/users')).body as { id: number; username: string }[];
  const plain = users.find((u) => u.username === 'plain')!;
  const self = users.find((u) => u.username === 'admin')!;

  assert.equal((await admin('PUT', `/api/admin/users/${self.id}/role`, { role: 'user' })).status, 400);
  assert.equal((await admin('PUT', `/api/admin/users/${plain.id}/role`, { role: 'admin' })).status, 200);
  assert.equal((await user('GET', '/api/admin/users')).status, 200);
});

test('writes must be same-origin JSON', async () => {
  const call = await register('csrf');
  const book = { title: 'T', author: 'A', genre: 'Fiction', pages: 10 };
  assert.equal((await call('POST', '/api/books', book, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await call('POST', '/api/books', book, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('POST', '/api/books', book)).status, 201);
});
