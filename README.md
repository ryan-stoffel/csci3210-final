# Shelf

A reading tracker for the CSCI3210 final project. Readers keep a library of books, log page progress, rate and review what they finish, and track a yearly goal. Admins manage accounts.

Built with Node.js, Express 5, SQLite (`node:sqlite`), and vanilla JavaScript. The server is TypeScript that Node runs directly, so there is no build step. The client is type-checked with `// @ts-check`.

![Library](screenshots/05-library.png)

## Setup

Requires Node.js 22.18 or newer.

```sh
npm install
cp .env.example .env    # then set ADMIN_PASSWORD
npm start               # http://localhost:3000
```

On first start the server creates the SQLite file at `DB_PATH` and an admin account from `ADMIN_USERNAME` / `ADMIN_PASSWORD`. Anyone else can register from the sign-in page.

| Command | What it does |
| --- | --- |
| `npm start` | Runs the server |
| `npm run dev` | Runs the server and restarts on file changes |
| `npm test` | Runs the API tests against an in-memory database |
| `npm run typecheck` | Type-checks the server, tests, and client |

## The 15 features

| # | Feature | Details |
| --- | --- | --- |
| 1 | Registration | Username 3–24 letters, numbers, or underscores. Password 8–128 characters with a letter and a number. Duplicate usernames are rejected regardless of case. |
| 2 | Sign in with sessions | Seven-day session cookie. Wrong username and wrong password return the same message. |
| 3 | Sign out | Deletes the session on the server and clears the cookie. |
| 4 | Role-based access | `user` and `admin` roles. Admin routes return 403 to users, and the admin page redirects them. Roles are read from the database on every request, so a change applies right away. |
| 5 | Profile | Edit display name, bio, and yearly reading goal. |
| 6 | Password change | Requires the current password and signs out every other session. |
| 7 | Add book | Title, author, genre, pages, status, current page, rating, and review in one dialog. |
| 8 | Library list | Card grid with progress bars. Separate empty states for an empty shelf and for filters with no matches. |
| 9 | Edit book | Same dialog, pre-filled. |
| 10 | Delete book | Confirmation dialog before deleting. |
| 11 | Reading progress | Log a page from the card. Reaching the last page marks the book finished. "Start reading" moves a book off the want-to-read list. |
| 12 | Ratings and reviews | 1–5 stars on finished books, plus review text. |
| 13 | Search, filter, sort | Live search on title and author, filters for status and genre, sort by recent, title, author, rating, or progress. |
| 14 | Stats | Totals, pages read, average rating, yearly goal progress, and books by genre. |
| 15 | Admin user management | List every user with book counts, promote or demote, and delete accounts. Admins cannot change or delete themselves. |

## Security

- Passwords are hashed with scrypt and a random salt per user (`src/auth.ts`). Login runs the hash even for unknown usernames so response time does not reveal which accounts exist.
- Sessions are random 32-byte tokens in an `HttpOnly`, `SameSite=Lax` cookie, marked `Secure` in production. Only the token's SHA-256 is stored.
- Every SQL query uses bound parameters. Sort order comes from a fixed allowlist. Search escapes `LIKE` wildcards.
- Every book query is scoped to the signed-in user, so other users' books return 404.
- Input is validated on the server (`src/app.ts`) and again in the browser for fast feedback. SQLite `CHECK` constraints back up the same rules.
- The client escapes all user text before rendering. Helmet sets a Content Security Policy that blocks inline scripts, plus HSTS, `X-Frame-Options`, and `nosniff`.
- Writes must be JSON from the same origin, which blocks cross-site form posts.
- Failed sign-in, registration, and password-change attempts are limited to 10 per minute per IP.
- Secrets live in `.env`, which git ignores.

## UI and UX

- Responsive layout with CSS grid and flexbox. Tested at 390px and 1280px wide.
- A loading bar shows during requests, buttons show a spinner while busy, and toasts confirm each action. Errors show next to the form that caused them.
- Semantic landmarks, a skip link, labels on every control, visible focus styles, ARIA live regions for toasts and counts, and native `<dialog>` elements for focus handling and Escape to close.

## Tests

`test/api.test.ts` covers registration validation and hashing, sign-in and sign-out, isolation between users, the progress and rating rules, admin access, and the same-origin JSON check.

`scripts/screenshots.mjs` drives every feature in Chromium against a fresh server, saves the images below, and fails if the browser logs a console error.

## Screenshots

| | |
| --- | --- |
| ![Sign in](screenshots/01-sign-in.png) Sign in | ![Registration validation](screenshots/02-register-validation.png) Registration validation |
| ![Empty library](screenshots/03-empty-library.png) Empty library | ![Add book](screenshots/04-add-book-dialog.png) Add book |
| ![Filter and sort](screenshots/06-filter-and-sort.png) Filter and sort | ![No matches](screenshots/07-no-match.png) No matches |
| ![Log progress](screenshots/08-log-progress.png) Log progress | ![Edit and rate](screenshots/09-edit-and-rate.png) Edit and rate |
| ![Delete confirmation](screenshots/10-delete-confirm.png) Delete confirmation | ![Stats](screenshots/11-stats.png) Stats |
| ![Profile](screenshots/12-profile.png) Profile and password | ![Admin blocked](screenshots/13-admin-blocked.png) Non-admin blocked |
| ![Admin panel](screenshots/14-admin-panel.png) Admin panel | ![Mobile](screenshots/15-mobile-library.png) Mobile library |

## Layout

```
src/db.ts        schema and shared types
src/auth.ts      password hashing, sessions, role guards, rate limiting
src/app.ts       routes and validation
src/server.ts    startup and admin seeding
public/          index.html, styles.css, app.js
test/            API tests
scripts/         screenshot runner
```
