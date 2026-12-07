import { createApp } from './app.ts';
import { hashPassword } from './auth.ts';
import { openDb } from './db.ts';

const db = openDb(process.env.DB_PATH ?? 'shelf.db');

// Creates the first admin from ADMIN_USERNAME / ADMIN_PASSWORD when the database has none.
const hasAdmin = db.prepare("SELECT 1 FROM users WHERE role = 'admin'").get();
const { ADMIN_USERNAME, ADMIN_PASSWORD } = process.env;
if (!hasAdmin && ADMIN_USERNAME && ADMIN_PASSWORD) {
  db.prepare("INSERT INTO users (username, password_hash, role, display_name) VALUES (?, ?, 'admin', ?)").run(
    ADMIN_USERNAME,
    await hashPassword(ADMIN_PASSWORD),
    ADMIN_USERNAME,
  );
  console.log(`Created admin account "${ADMIN_USERNAME}".`);
} else if (!hasAdmin) {
  console.warn('No admin account. Set ADMIN_USERNAME and ADMIN_PASSWORD in .env to create one.');
}

const port = Number(process.env.PORT ?? 3000);
createApp(db).listen(port, () => console.log(`Shelf running at http://localhost:${port}`));
