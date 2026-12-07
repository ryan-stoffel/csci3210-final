// Drives every feature in Chromium against a fresh server and saves screenshots to ../screenshots.
// Fails if the browser logs any console error along the way.
//
//   DB_PATH=/tmp/shelf-demo.db ADMIN_USERNAME=admin ADMIN_PASSWORD=admin-pass-1 npm start
//   PLAYWRIGHT_MODULE=/path/to/playwright-core/index.mjs \
//   PLAYWRIGHT_CHROMIUM_EXECUTABLE=/path/to/chromium node scripts/screenshots.mjs

import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const APP = process.env.APP_URL ?? 'http://localhost:3000';
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'screenshots');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'admin-pass-1';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
const consoleErrors = [];

async function newPage(viewport = { width: 1280, height: 860 }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  return page;
}

async function shot(page, name, fullPage = false) {
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(OUT, `${name}.png`), fullPage });
  console.log('saved', name);
}

const toast = (page, text) => page.locator('.toast', { hasText: text }).first().waitFor();

async function signIn(page, username, password) {
  await page.goto(APP);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Your library' }).waitFor();
}

const BOOKS = [
  { title: 'Project Hail Mary', author: 'Andy Weir', genre: 'Sci-Fi', pages: 476, status: 'finished', rating: 5, review: 'Funny, tense, and the best friendship in recent sci-fi.' },
  { title: 'The Pragmatic Programmer', author: 'David Thomas & Andrew Hunt', genre: 'Technology', pages: 352, status: 'reading', current_page: 214 },
  { title: 'Educated', author: 'Tara Westover', genre: 'Biography', pages: 334, status: 'finished', rating: 4, review: 'Hard to put down.' },
  { title: 'Designing Data-Intensive Applications', author: 'Martin Kleppmann', genre: 'Technology', pages: 616, status: 'reading', current_page: 128 },
  { title: 'The Name of the Wind', author: 'Patrick Rothfuss', genre: 'Fantasy', pages: 662, status: 'want' },
  { title: 'Sapiens', author: 'Yuval Noah Harari', genre: 'History', pages: 443, status: 'finished', rating: 4 },
  { title: 'The Thursday Murder Club', author: 'Richard Osman', genre: 'Mystery', pages: 382, status: 'want' },
];

// 1. Sign-in page and registration validation (features 1, 2)
const page = await newPage();
await page.goto(APP);
await page.getByRole('heading', { name: /Keep track/ }).waitFor();
await shot(page, '01-sign-in');

await page.getByRole('tab', { name: 'Create account' }).click();
await page.getByLabel('Username').fill('maya');
await page.getByLabel('Password', { exact: true }).fill('short');
await page.getByRole('button', { name: 'Create account' }).click();
await page.locator('#auth-error', { hasText: 'at least 8' }).waitFor();
await shot(page, '02-register-validation');

await page.getByLabel('Password', { exact: true }).fill('readmore2026');
await page.getByRole('button', { name: 'Create account' }).click();
await page.getByRole('heading', { name: 'Your shelf is empty' }).waitFor();
await shot(page, '03-empty-library');

// 2. Add a book through the dialog (feature 7)
await page.getByRole('button', { name: '+ Add your first book' }).click();
await page.getByRole('button', { name: 'Add book', exact: true }).click();
await page.locator('#book-form .form-error', { hasText: 'Title is required' }).waitFor();
const first = BOOKS[0];
const dlg = page.locator('#book-dialog');
await dlg.getByLabel('Title').fill(first.title);
await dlg.getByLabel('Author').fill(first.author);
await dlg.getByLabel('Genre').selectOption(first.genre);
await dlg.getByLabel('Pages').fill(String(first.pages));
await dlg.getByLabel('Status').selectOption('finished');
await dlg.getByLabel('5 stars').check({ force: true });
await dlg.getByLabel(/Review or notes/).fill(first.review);
await shot(page, '04-add-book-dialog');
await page.getByRole('button', { name: 'Add book', exact: true }).click();
await toast(page, 'Added');

// The rest go in through the API with the same session cookie.
for (const book of BOOKS.slice(1)) {
  const res = await page.request.post(`${APP}/api/books`, { data: book, headers: { origin: APP } });
  if (!res.ok()) throw new Error(`seed failed: ${await res.text()}`);
}
await page.reload();
await page.locator('.book').nth(BOOKS.length - 1).waitFor();
await shot(page, '05-library', true);

// 3. Search, filter, sort, and the no-match state (feature 13)
await page.getByRole('searchbox', { name: 'Search' }).fill('data');
await page.getByText('Showing 1 of 7 books').waitFor();
await page.getByRole('searchbox', { name: 'Search' }).fill('');
await page.locator('#filters').getByLabel('Status').selectOption('finished');
await page.getByLabel('Sort by').selectOption('rating');
await page.getByText('Showing 3 of 7 books').waitFor();
await shot(page, '06-filter-and-sort');
await page.locator('#filters').getByLabel('Genre').selectOption('Mystery');
await page.getByRole('heading', { name: 'No books match' }).waitFor();
await shot(page, '07-no-match');
await page.getByRole('button', { name: 'Clear filters' }).click();
await page.getByText('7 books').waitFor();

// 4. Log progress on a reading book (feature 11)
const card = page.locator('.book', { hasText: 'The Pragmatic Programmer' });
await card.getByLabel('Page').fill('290');
await card.getByRole('button', { name: 'Log progress' }).click();
await toast(page, 'Logged page 290');
await card.scrollIntoViewIfNeeded();
await shot(page, '08-log-progress');

// 5. Edit and rate (features 9, 12)
const sapiens = page.locator('.book', { hasText: 'Sapiens' });
await sapiens.getByRole('button', { name: 'Edit Sapiens' }).click();
await dlg.getByLabel('3 stars').check({ force: true });
await dlg.getByLabel(/Review or notes/).fill('Big ideas, a little long in the middle.');
await shot(page, '09-edit-and-rate');
await page.getByRole('button', { name: 'Save changes' }).click();
await toast(page, 'Saved “Sapiens”');

// 6. Delete with confirmation (feature 10)
const mystery = page.locator('.book', { hasText: 'Thursday Murder Club' });
await mystery.getByRole('button', { name: /Delete/ }).click();
await page.getByRole('dialog', { name: 'Are you sure?' }).waitFor();
await shot(page, '10-delete-confirm');
await page.getByRole('button', { name: 'Delete', exact: true }).click();
await toast(page, 'Deleted');

// 7. Stats (feature 14)
await page.getByRole('navigation').getByRole('link', { name: 'Stats' }).click();
await page.getByRole('heading', { name: /reading goal/ }).waitFor();
await shot(page, '11-stats');

// 8. Profile and password (features 5, 6)
await page.getByRole('navigation').getByRole('link', { name: 'Profile' }).click();
await page.getByLabel('Display name').fill('Maya Chen');
await page.getByLabel(/^Bio/).fill('Sci-fi first, then anything about how software is built.');
await page.getByLabel('Books to finish this year').fill('20');
await page.getByRole('button', { name: 'Save profile' }).click();
await toast(page, 'Profile saved');
await page.getByLabel('Current password').fill('readmore2026');
await page.getByLabel('New password').fill('readmore2027');
await page.getByRole('button', { name: 'Update password' }).click();
await toast(page, 'Password updated');
await shot(page, '12-profile');

// 9. Non-admins are turned away from the admin page (feature 4)
await page.goto(`${APP}/#/admin`);
await toast(page, 'Admin access required');
await shot(page, '13-admin-blocked');

// 10. Sign out (feature 3)
await page.getByRole('button', { name: 'Sign out' }).click();
await toast(page, 'Signed out');

// 11. Admin panel (feature 15)
const admin = await newPage();
await signIn(admin, 'admin', ADMIN_PASSWORD);
await admin.getByRole('navigation').getByRole('link', { name: 'Admin' }).click();
await admin.getByRole('cell', { name: 'maya Maya Chen' }).waitFor();
await admin.getByRole('button', { name: 'Make admin' }).click();
await toast(admin, 'maya is now an admin');
await shot(admin, '14-admin-panel');

// 12. Mobile layout
const mobile = await newPage({ width: 390, height: 844 });
await signIn(mobile, 'maya', 'readmore2027');
await mobile.locator('.book').first().waitFor();
await shot(mobile, '15-mobile-library');
await mobile.getByRole('navigation').getByRole('link', { name: 'Stats' }).click();
await mobile.getByRole('heading', { name: /reading goal/ }).waitFor();
await shot(mobile, '16-mobile-stats', true);

await browser.close();

if (consoleErrors.length) {
  console.error('Console errors:\n' + consoleErrors.join('\n'));
  process.exit(1);
}
console.log('No console errors.');
