// @ts-check
// Shelf client. One page, hash routes (#/library, #/stats, #/profile, #/admin).
// All user text goes through esc() or textContent before it reaches the DOM.

/**
 * @typedef {{ id: number, username: string, role: 'user' | 'admin', display_name: string, bio: string, yearly_goal: number }} User
 * @typedef {{ id: number, title: string, author: string, genre: string, pages: number, current_page: number,
 *   status: 'want' | 'reading' | 'finished', rating: number | null, review: string }} Book
 */

/** @type {<T extends Element = HTMLElement>(sel: string, root?: ParentNode) => T} */
const $ = (sel, root = document) => /** @type {any} */ (root.querySelector(sel));

/** Form controls share .value, so one input-typed lookup covers inputs, selects, and textareas. */
/** @type {(sel: string, root?: ParentNode) => HTMLInputElement} */
const field = (sel, root) => $(sel, root);

/** @param {unknown} err */
const msg = (err) => (err instanceof Error ? err.message : String(err));

const state = {
  /** @type {User | null} */ user: null,
  /** @type {string[]} */ genres: [],
  /** @type {Book[]} */ books: [],
  libraryLoaded: false,
};

const STATUS_LABEL = { want: 'Want to read', reading: 'Reading', finished: 'Finished' };
const SPINES = ['#1d6b57', '#8a2e3b', '#2f5d8a', '#b7791f', '#5b4a8a', '#3f6e2a', '#9a4f1c', '#246b78', '#7a3f6e', '#56606b', '#6b5a2e'];

/** @param {unknown} s */
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

// ---------- feedback ----------

/** @param {string} message @param {boolean} [error] */
function toast(message, error = false) {
  const el = document.createElement('div');
  el.className = error ? 'toast error' : 'toast';
  el.textContent = message;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), error ? 6000 : 3500);
}

let pending = 0;

/**
 * Calls the JSON API. Throws an Error whose message is safe to show the user.
 * @param {string} path
 * @param {{ method?: string, body?: unknown }} [opts]
 */
async function api(path, { method = 'GET', body } = {}) {
  pending++;
  $('#loading-bar').hidden = false;
  try {
    let res;
    try {
      res = await fetch(path, {
        method,
        headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
        body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
      });
    } catch {
      throw new Error('Cannot reach the server. Check your connection and try again.');
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && state.user) {
      state.user = null;
      showAuth();
      throw new Error('Your session ended. Please sign in again.');
    }
    if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status}).`);
    return data;
  } finally {
    if (--pending === 0) $('#loading-bar').hidden = true;
  }
}

/**
 * Disables a button and shows a spinner while `work` runs.
 * @template T @param {HTMLButtonElement} button @param {() => Promise<T>} work
 */
async function busy(button, work) {
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    return await work();
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

/** @param {HTMLFormElement} form @param {string} message */
function formError(form, message) {
  $('.form-error', form).textContent = message;
}

/**
 * Runs a form submit with a busy button and inline error reporting.
 * @param {HTMLFormElement} form @param {() => Promise<void>} work
 */
function submitForm(form, work) {
  formError(form, '');
  return busy($('button[type=submit]', form), work).catch((err) => formError(form, msg(err)));
}

/** @param {string} text @param {string} [ok] @returns {Promise<boolean>} */
function confirmDialog(text, ok = 'Delete') {
  /** @type {HTMLDialogElement} */
  const dialog = $('#confirm-dialog');
  $('#confirm-text').textContent = text;
  $('#confirm-ok').textContent = ok;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true }));
}

/** @param {HTMLElement} input */
function updateCounter(input) {
  const counter = document.querySelector(`[data-counter-for="${input.id}"]`);
  const max = input.getAttribute('maxlength');
  if (counter && max) counter.textContent = `${/** @type {HTMLInputElement} */ (input).value.length}/${max}`;
}
// Editing a field clears its invalid mark and the form's error message.
document.addEventListener('input', (e) => {
  const el = /** @type {HTMLElement} */ (e.target);
  updateCounter(el);
  if (el.getAttribute('aria-invalid')) {
    el.removeAttribute('aria-invalid');
    const error = el.closest('form')?.querySelector('.form-error');
    if (error) error.textContent = '';
  }
});

// ---------- routing ----------

const VIEWS = ['auth', 'library', 'stats', 'profile', 'admin'];

/** @param {string} name */
function showView(name) {
  $('#boot').hidden = true;
  for (const v of VIEWS) $(`#view-${v}`).hidden = v !== name;
  document.querySelectorAll('.nav a').forEach((a) => {
    if (a.getAttribute('data-route') === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

function route() {
  if (!state.user) return showAuth();
  let name = location.hash.replace('#/', '') || 'library';
  if (!['library', 'stats', 'profile', 'admin'].includes(name)) name = 'library';
  if (name === 'admin' && state.user.role !== 'admin') {
    toast('Admin access required.', true);
    location.hash = '#/library';
    return;
  }
  showView(name);
  document.title = `${name[0].toUpperCase()}${name.slice(1)} · Shelf`;
  $(`#view-${name} h1`).focus();
  /** @type {Record<string, () => unknown>} */
  const loaders = { library: loadBooks, stats: loadStats, profile: fillProfile, admin: loadUsers };
  loaders[name]();
}
window.addEventListener('hashchange', route);

/** @param {User} user */
function enterApp(user) {
  state.user = user;
  state.libraryLoaded = false;
  $('#nav').hidden = false;
  $('#user-menu').hidden = false;
  $('#admin-link').hidden = user.role !== 'admin';
  renderUserChip();
  route();
}

function renderUserChip() {
  const u = /** @type {User} */ (state.user);
  $('#user-chip').innerHTML = `${esc(u.display_name || u.username)}${u.role === 'admin' ? '<span class="role-badge">Admin</span>' : ''}`;
}

function showAuth() {
  $('#nav').hidden = true;
  $('#user-menu').hidden = true;
  document.title = 'Shelf · Reading tracker';
  showView('auth');
}

// ---------- features 1, 2, 3: register, sign in, sign out ----------

let authMode = 'login';

/** @param {string} mode */
function setAuthMode(mode) {
  authMode = mode;
  const register = mode === 'register';
  $('#tab-login').setAttribute('aria-selected', String(!register));
  $('#tab-register').setAttribute('aria-selected', String(register));
  $('#auth-form').setAttribute('aria-labelledby', register ? 'tab-register' : 'tab-login');
  $('#auth-submit').textContent = register ? 'Create account' : 'Sign in';
  $('#auth-password').setAttribute('autocomplete', register ? 'new-password' : 'current-password');
  $('#password-hint').hidden = !register;
  formError($('#auth-form'), '');
}
document.querySelectorAll('.tabs button').forEach((b) =>
  b.addEventListener('click', () => setAuthMode(/** @type {string} */ (b.getAttribute('data-mode')))),
);

$('#auth-form').addEventListener('submit', (e) => {
  e.preventDefault();
  /** @type {HTMLFormElement} */
  const form = $('#auth-form');
  const username = field('#auth-username').value.trim();
  const password = field('#auth-password').value;
  const register = authMode === 'register';
  submitForm(form, async () => {
    if (!username || !password) throw new Error('Enter a username and password.');
    if (register) {
      if (!/^[A-Za-z0-9_]{3,24}$/.test(username)) throw new Error('Username must be 3–24 letters, numbers, or underscores.');
      if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
        throw new Error('Password needs at least 8 characters with a letter and a number.');
      }
    }
    const user = await api(`/api/auth/${register ? 'register' : 'login'}`, { method: 'POST', body: { username, password } });
    form.reset();
    toast(register ? `Welcome to Shelf, ${user.username}!` : `Welcome back, ${user.display_name || user.username}.`);
    if (!location.hash || location.hash === '#/') location.hash = '#/library';
    enterApp(user);
  });
});

$('#logout-btn').addEventListener('click', (e) =>
  busy(/** @type {HTMLButtonElement} */ (e.currentTarget), async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    state.user = null;
    history.replaceState(null, '', location.pathname);
    showAuth();
    toast('Signed out.');
  }),
);

// ---------- features 7–13: library ----------

/** @returns {Record<string, string>} */
const filterValues = () => Object.fromEntries(/** @type {[string, string][]} */ ([...new FormData(/** @type {HTMLFormElement} */ ($('#filters')))]));

async function loadBooks() {
  const list = $('#book-list');
  if (!state.libraryLoaded) list.innerHTML = '<div class="card skeleton"></div>'.repeat(3);
  list.setAttribute('aria-busy', 'true');
  try {
    const params = new URLSearchParams(filterValues());
    const { books, total } = await api(`/api/books?${params}`);
    state.books = books;
    state.libraryLoaded = true;
    renderBooks(books, total);
  } catch (err) {
    list.innerHTML = `<div class="card empty"><p>${esc(msg(err))}</p><button class="btn btn-ghost" data-action="retry">Try again</button></div>`;
  } finally {
    list.removeAttribute('aria-busy');
  }
}

/** @param {Book[]} books @param {number} total */
function renderBooks(books, total) {
  const list = $('#book-list');
  $('#library-count').textContent =
    total === 0 ? '' : books.length === total ? `${total} book${total === 1 ? '' : 's'}` : `Showing ${books.length} of ${total} books`;

  if (total === 0) {
    list.innerHTML = `<div class="card empty">
      <h2>Your shelf is empty</h2>
      <p>Add a book you are reading, have finished, or want to read next.</p>
      <button class="btn btn-primary" data-action="add">+ Add your first book</button></div>`;
    return;
  }
  if (books.length === 0) {
    list.innerHTML = `<div class="card empty">
      <h2>No books match</h2>
      <p>Try a different search or clear the filters.</p>
      <button class="btn btn-ghost" data-action="clear">Clear filters</button></div>`;
    return;
  }
  list.innerHTML = books.map(bookCard).join('');
}

/** @param {Book} b */
function bookCard(b) {
  const pct = Math.round((b.current_page / b.pages) * 100);
  const spine = SPINES[Math.max(0, state.genres.indexOf(b.genre)) % SPINES.length];
  const progress =
    b.status === 'want'
      ? `<p class="progress-label"><span>${b.pages} pages</span><span>Not started</span></p>`
      : `<div class="progress" role="progressbar" aria-label="Reading progress" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
         <p class="progress-label"><span>Page ${b.current_page} of ${b.pages}</span><span>${pct}%</span></p>`;
  const stars = b.rating
    ? `<p class="stars" aria-label="Rated ${b.rating} out of 5">${'★'.repeat(b.rating)}<span class="off">${'★'.repeat(5 - b.rating)}</span></p>`
    : '';
  let quick = '';
  if (b.status === 'reading') {
    quick = `<form class="log-form" data-id="${b.id}">
      <label for="log-${b.id}">Page</label>
      <input id="log-${b.id}" name="page" type="number" min="0" max="${b.pages}" value="${b.current_page}" inputmode="numeric" />
      <button class="btn btn-ghost btn-sm" type="submit">Log progress</button></form>`;
  } else if (b.status === 'want') {
    quick = `<button class="btn btn-ghost btn-sm" data-action="start" data-id="${b.id}">Start reading</button>`;
  } else if (!b.rating) {
    quick = `<button class="btn btn-ghost btn-sm" data-action="edit" data-id="${b.id}" data-focus="rating">Rate this book</button>`;
  }
  const title = esc(b.title);
  return `<article class="card book" style="--spine:${spine}" aria-labelledby="book-${b.id}">
    <div class="tags"><span class="tag ${b.status}">${STATUS_LABEL[b.status]}</span><span class="tag">${esc(b.genre)}</span></div>
    <div><h3 id="book-${b.id}">${title}</h3><p class="author">by ${esc(b.author)}</p></div>
    ${progress}${stars}
    ${b.review ? `<p class="review">“${esc(b.review)}”</p>` : ''}
    ${quick}
    <div class="book-actions">
      <button class="btn btn-ghost btn-sm" data-action="edit" data-id="${b.id}" aria-label="Edit ${title}">Edit</button>
      <span class="spacer"></span>
      <button class="btn btn-danger-ghost btn-sm" data-action="delete" data-id="${b.id}" aria-label="Delete ${title}">Delete</button>
    </div></article>`;
}

/** @param {number} id */
const findBook = (id) => /** @type {Book} */ (state.books.find((b) => b.id === id));

/** @param {Book} book @param {Partial<Book>} changes */
async function patchBook(book, changes) {
  const updated = await api(`/api/books/${book.id}`, { method: 'PUT', body: changes });
  if (updated.status === 'finished' && book.status !== 'finished') toast(`Finished “${updated.title}”. Nice work!`);
  return updated;
}

$('#book-list').addEventListener('click', async (e) => {
  const button = /** @type {HTMLElement} */ (e.target).closest('button[data-action]');
  if (!(button instanceof HTMLButtonElement)) return;
  const action = button.dataset.action;
  const book = findBook(Number(button.dataset.id));
  try {
    if (action === 'add') openBookDialog();
    else if (action === 'clear') {
      /** @type {HTMLFormElement} */ ($('#filters')).reset();
      loadBooks();
    } else if (action === 'retry') loadBooks();
    else if (action === 'edit') openBookDialog(book, button.dataset.focus);
    else if (action === 'start') {
      await busy(button, () => patchBook(book, { status: 'reading' }));
      toast(`Started “${book.title}”.`);
      loadBooks();
    } else if (action === 'delete') {
      if (!(await confirmDialog(`Delete “${book.title}” from your library? This cannot be undone.`))) return;
      await busy(button, () => api(`/api/books/${book.id}`, { method: 'DELETE' }));
      toast(`Deleted “${book.title}”.`);
      loadBooks();
    }
  } catch (err) {
    toast(msg(err), true);
  }
});

// Feature 11: quick progress logging from a card.
$('#book-list').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = /** @type {HTMLFormElement} */ (e.target);
  const book = findBook(Number(form.dataset.id));
  const input = /** @type {HTMLInputElement} */ (form.elements.namedItem('page'));
  const page = Number(input.value);
  if (input.value === '' || !Number.isInteger(page) || page < 0 || page > book.pages) {
    input.setAttribute('aria-invalid', 'true');
    toast(`Enter a page from 0 to ${book.pages}.`, true);
    input.focus();
    return;
  }
  try {
    await busy($('button', form), () => patchBook(book, { current_page: page }));
    if (page < book.pages) toast(`Logged page ${page} of “${book.title}”.`);
    loadBooks();
  } catch (err) {
    toast(msg(err), true);
  }
});

let searchTimer = 0;
$('#filters').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  const delay = /** @type {HTMLElement} */ (e.target).id === 'filter-q' ? 250 : 0;
  searchTimer = window.setTimeout(loadBooks, delay);
});
$('#filters').addEventListener('submit', (e) => e.preventDefault());
$('#add-book-btn').addEventListener('click', () => openBookDialog());

// ---------- features 7, 9, 11, 12: add and edit dialog ----------

/** @type {Book | undefined} */
let editing;

function syncStatusFields() {
  const status = field('#book-status').value;
  $('#current-page-field').hidden = status !== 'reading';
  $('#rating-field').hidden = status !== 'finished';
}
$('#book-status').addEventListener('change', syncStatusFields);

/** @param {Book} [book] @param {string} [focus] */
function openBookDialog(book, focus) {
  editing = book;
  /** @type {HTMLFormElement} */
  const form = $('#book-form');
  form.reset();
  formError(form, '');
  form.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
  $('#book-dialog-title').textContent = book ? 'Edit book' : 'Add a book';
  $('#book-submit').textContent = book ? 'Save changes' : 'Add book';
  if (book) {
    field('#book-title').value = book.title;
    field('#book-author').value = book.author;
    field('#book-genre').value = book.genre;
    field('#book-pages').value = String(book.pages);
    field('#book-status').value = book.status;
    field('#book-current').value = String(book.current_page);
    field('#book-review').value = book.review;
    field(`#rate-${book.rating ?? 0}`).checked = true;
  }
  syncStatusFields();
  form.querySelectorAll('[maxlength]').forEach((el) => updateCounter(/** @type {HTMLElement} */ (el)));
  /** @type {HTMLDialogElement} */ ($('#book-dialog')).showModal();
  (focus === 'rating' ? $('#rate-0') : $('#book-title')).focus();
}

$('#book-dialog [data-close]').addEventListener('click', () => /** @type {HTMLDialogElement} */ ($('#book-dialog')).close());

/** Checks required fields in the book form and marks the first bad one. */
function validateBookForm() {
  /** @type {[string, string, (v: string) => boolean][]} */
  const checks = [
    ['#book-title', 'Title is required.', (v) => v.trim() !== ''],
    ['#book-author', 'Author is required.', (v) => v.trim() !== ''],
    ['#book-genre', 'Pick a genre.', (v) => v !== ''],
    ['#book-pages', 'Pages must be a whole number from 1 to 20000.', (v) => /^\d+$/.test(v) && +v >= 1 && +v <= 20000],
  ];
  if (field('#book-status').value === 'reading') {
    const pages = Number(field('#book-pages').value);
    checks.push(['#book-current', `Current page must be from 0 to ${pages || 'the page count'}.`, (v) => /^\d+$/.test(v) && +v <= pages]);
  }
  for (const [sel, message, ok] of checks) {
    const el = field(sel);
    el.removeAttribute('aria-invalid');
    if (!ok(el.value)) {
      el.setAttribute('aria-invalid', 'true');
      el.focus();
      throw new Error(message);
    }
  }
}

$('#book-form').addEventListener('submit', (e) => {
  e.preventDefault();
  /** @type {HTMLFormElement} */
  const form = $('#book-form');
  submitForm(form, async () => {
    validateBookForm();
    const status = field('#book-status').value;
    const ratingInput = /** @type {HTMLInputElement | null} */ (form.querySelector('input[name=rating]:checked'));
    const body = {
      title: field('#book-title').value,
      author: field('#book-author').value,
      genre: field('#book-genre').value,
      pages: Number(field('#book-pages').value),
      status,
      review: field('#book-review').value,
      rating: status === 'finished' && ratingInput?.value ? Number(ratingInput.value) : null,
      ...(status === 'reading' ? { current_page: Number(field('#book-current').value || 0) } : {}),
    };
    const saved = editing
      ? await api(`/api/books/${editing.id}`, { method: 'PUT', body })
      : await api('/api/books', { method: 'POST', body });
    /** @type {HTMLDialogElement} */ ($('#book-dialog')).close();
    toast(editing ? `Saved “${saved.title}”.` : `Added “${saved.title}” to your library.`);
    loadBooks();
  });
});

// ---------- feature 14: stats ----------

async function loadStats() {
  const body = $('#stats-body');
  body.innerHTML = '<div class="stat-grid">' + '<div class="card skeleton" style="height:96px"></div>'.repeat(4) + '</div>';
  try {
    const s = await api('/api/stats');
    if (s.total === 0) {
      body.innerHTML = `<div class="card empty"><h2>No stats yet</h2><p>Add a few books and your numbers will show up here.</p>
        <a class="btn btn-primary" href="#/library">Go to your library</a></div>`;
      return;
    }
    const goalPct = Math.min(100, Math.round((s.finished_this_year / s.yearly_goal) * 100));
    const left = s.yearly_goal - s.finished_this_year;
    const maxGenre = Math.max(...s.genres.map((/** @type {{count: number}} */ g) => g.count));
    const tile = (/** @type {string|number} */ value, /** @type {string} */ label) =>
      `<div class="card stat"><span class="value">${esc(value)}</span><span class="label">${label}</span></div>`;
    body.innerHTML = `
      <div class="stat-grid">
        ${tile(s.total, 'Books on your shelf')}
        ${tile(s.reading, 'Reading now')}
        ${tile(s.finished, 'Finished')}
        ${tile(s.pages_read.toLocaleString(), 'Pages read')}
        ${tile(s.avg_rating ?? '–', 'Average rating')}
      </div>
      <div class="two-col">
        <section class="card goal" aria-labelledby="goal-heading">
          <h2 id="goal-heading">${s.year} reading goal</h2>
          <div class="progress" role="progressbar" aria-label="Yearly goal" aria-valuenow="${goalPct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${goalPct}%"></span></div>
          <p><strong>${s.finished_this_year}</strong> of ${s.yearly_goal} books finished this year.
            ${left > 0 ? `${left} to go.` : 'Goal reached!'}</p>
          <p class="muted">Change your goal on the <a href="#/profile">profile page</a>.</p>
        </section>
        <section class="card" aria-labelledby="genre-heading">
          <h2 id="genre-heading">Books by genre</h2>
          <ul class="bars">
            ${s.genres
              .map(
                (/** @type {{genre: string, count: number}} */ g) =>
                  `<li><span>${esc(g.genre)}</span><span class="bar" aria-hidden="true"><span style="width:${(g.count / maxGenre) * 100}%"></span></span><span>${g.count}</span></li>`,
              )
              .join('')}
          </ul>
        </section>
      </div>
      <p class="muted" style="margin-top:1rem">${s.want} book${s.want === 1 ? '' : 's'} waiting on your want-to-read list.</p>`;
  } catch (err) {
    body.innerHTML = `<div class="card empty"><p>${esc(msg(err))}</p></div>`;
  }
}

// ---------- features 5, 6: profile and password ----------

function fillProfile() {
  const u = /** @type {User} */ (state.user);
  $('#profile-username').textContent = u.username;
  $('#profile-role').textContent = u.role === 'admin' ? 'Administrator' : 'Reader';
  field('#profile-display').value = u.display_name;
  field('#profile-bio').value = u.bio;
  field('#profile-goal').value = String(u.yearly_goal);
  updateCounter($('#profile-bio'));
  formError($('#profile-form'), '');
}

$('#profile-form').addEventListener('submit', (e) => {
  e.preventDefault();
  /** @type {HTMLFormElement} */
  const form = $('#profile-form');
  submitForm(form, async () => {
    const goal = field('#profile-goal').value;
    if (!field('#profile-display').value.trim()) throw new Error('Display name is required.');
    if (!/^\d+$/.test(goal) || +goal < 1 || +goal > 365) throw new Error('Yearly goal must be from 1 to 365 books.');
    state.user = await api('/api/me', {
      method: 'PUT',
      body: { display_name: field('#profile-display').value, bio: field('#profile-bio').value, yearly_goal: Number(goal) },
    });
    renderUserChip();
    fillProfile();
    toast('Profile saved.');
  });
});

$('#password-form').addEventListener('submit', (e) => {
  e.preventDefault();
  /** @type {HTMLFormElement} */
  const form = $('#password-form');
  submitForm(form, async () => {
    const current_password = field('#pw-current').value;
    const new_password = field('#pw-new').value;
    if (!current_password || !new_password) throw new Error('Fill in both password fields.');
    if (new_password.length < 8 || !/[A-Za-z]/.test(new_password) || !/\d/.test(new_password)) {
      throw new Error('New password needs at least 8 characters with a letter and a number.');
    }
    await api('/api/me/password', { method: 'PUT', body: { current_password, new_password } });
    form.reset();
    toast('Password updated. Other devices were signed out.');
  });
});

// ---------- features 4, 15: admin ----------

async function loadUsers() {
  const tbody = $('#admin-users');
  tbody.innerHTML = '<tr><td colspan="5" class="muted">Loading users…</td></tr>';
  try {
    /** @type {(User & { book_count: number, created_at: string })[]} */
    const users = await api('/api/admin/users');
    const me = /** @type {User} */ (state.user);
    tbody.innerHTML = users
      .map((u) => {
        const name = esc(u.username);
        const self = u.id === me.id;
        const next = u.role === 'admin' ? 'user' : 'admin';
        return `<tr>
          <td data-label="User"><strong>${name}</strong>${self ? ' <span class="muted">(you)</span>' : ''}<br><span class="muted">${esc(u.display_name)}</span></td>
          <td data-label="Role"><span class="tag ${u.role === 'admin' ? 'reading' : ''}">${u.role}</span></td>
          <td data-label="Books">${u.book_count}</td>
          <td data-label="Joined">${new Date(u.created_at + 'Z').toLocaleDateString()}</td>
          <td>${
            self
              ? ''
              : `<div class="actions">
                <button class="btn btn-ghost btn-sm" data-action="role" data-id="${u.id}" data-role="${next}" data-name="${name}">Make ${next}</button>
                <button class="btn btn-danger-ghost btn-sm" data-action="remove" data-id="${u.id}" data-name="${name}" aria-label="Delete user ${name}">Delete</button>
              </div>`
          }</td></tr>`;
      })
      .join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5">${esc(msg(err))}</td></tr>`;
  }
}

$('#admin-users').addEventListener('click', async (e) => {
  const button = /** @type {HTMLElement} */ (e.target).closest('button[data-action]');
  if (!(button instanceof HTMLButtonElement)) return;
  const { action, id, role, name } = button.dataset;
  try {
    if (action === 'role') {
      await busy(button, () => api(`/api/admin/users/${id}/role`, { method: 'PUT', body: { role } }));
      toast(`${name} is now ${role === 'admin' ? 'an admin' : 'a regular user'}.`);
    } else if (action === 'remove') {
      if (!(await confirmDialog(`Delete the account “${name}” and all of their books? This cannot be undone.`))) return;
      await busy(button, () => api(`/api/admin/users/${id}`, { method: 'DELETE' }));
      toast(`Deleted ${name}.`);
    }
    loadUsers();
  } catch (err) {
    toast(msg(err), true);
  }
});

// ---------- boot ----------

async function init() {
  try {
    const [genres, { user }] = await Promise.all([api('/api/genres'), api('/api/session')]);
    state.genres = genres;
    for (const select of document.querySelectorAll('select[data-genres]')) {
      select.insertAdjacentHTML('beforeend', genres.map((/** @type {string} */ g) => `<option>${esc(g)}</option>`).join(''));
    }
    if (user) enterApp(user);
    else showAuth();
  } catch (err) {
    $('#boot').textContent = msg(err);
  }
}

init();
