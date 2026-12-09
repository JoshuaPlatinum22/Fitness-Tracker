'use strict';
// User accounts and per-user data, stored in Postgres.
//
// - Passwords are hashed with scrypt (salted, memory-hard). They are never stored or logged.
// - Logging in gives the app a random session token. Only a SHA-256 hash of it is stored,
//   so a copy of the database can't be used to log in.
// - Each account holds one person's data: a JSON document the app merges and uploads.
//   Updates use a revision number so two devices can't overwrite each other.

const crypto = require('crypto');
const { Pool } = require('pg');

const SESSION_DAYS = 90;
const MAX_DOC = 4 * 1024 * 1024;
const RESET_MINUTES = 60;
// Date of the current Privacy Policy and Terms. Accounts that agreed to an older version
// (or none) are asked to agree again before their health data is stored or synced.
const CONSENT_VERSION = '2026-12-09';

let pool = null;
const enabled = () => !!pool;

async function init() {
  const url = process.env.DATABASE_URL;
  if (!url) { console.log('DATABASE_URL not set: accounts are turned off'); return; }
  const local = /@(localhost|127\.0\.0\.1|[\w-]+\.railway\.internal)[:/]/.test(url);
  // Railway's private network and local databases don't use TLS. Anything else must,
  // with the certificate verified.
  const ssl = local || process.env.PGSSLMODE === 'disable' ? false : true;
  pool = new Pool({ connectionString: url, max: 10, ssl });
  pool.on('error', e => console.error('Postgres pool error', e.message));
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id uuid PRIMARY KEY,
      email text NOT NULL UNIQUE,
      pass_hash text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      password_changed_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      user_agent text
    );
    CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS user_data (
      user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      rev integer NOT NULL,
      doc jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS password_resets (
      token_hash text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at timestamptz NOT NULL,
      used boolean NOT NULL DEFAULT false
    );
    -- record of agreement to the Privacy Policy / Terms and explicit consent to store health data
    ALTER TABLE users ADD COLUMN IF NOT EXISTS consent_at timestamptz;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS consent_version text;
    -- the browser user-agent was stored but never used: don't keep it
    ALTER TABLE sessions DROP COLUMN IF EXISTS user_agent;
  `);
  // housekeeping
  const clean = () => pool.query('DELETE FROM sessions WHERE expires_at < now(); DELETE FROM password_resets WHERE expires_at < now() OR used').catch(() => {});
  clean();
  setInterval(clean, 6 * 60 * 60 * 1000).unref();
  console.log('Accounts enabled (Postgres connected)');
}

// ---------- Passwords ----------
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
function scrypt(password, salt) {
  return new Promise((resolve, reject) => crypto.scrypt(password, salt, 64, SCRYPT, (e, k) => (e ? reject(e) : resolve(k))));
}
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}
async function checkPassword(password, stored) {
  const [alg, , , , salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const key = await scrypt(password, Buffer.from(salt, 'base64'));
  const want = Buffer.from(hash, 'base64');
  return key.length === want.length && crypto.timingSafeEqual(key, want);
}
let dummyHash = null; // so "no such user" takes as long as "wrong password"
const getDummy = async () => (dummyHash = dummyHash || (await hashPassword('not-a-real-password')));

// ---------- Validation ----------
const cleanEmail = e => String(e || '').trim().toLowerCase();
const okEmail = e => e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
function passwordProblem(p) {
  if (typeof p !== 'string' || p.length < 8) return 'Use at least 8 characters for your password.';
  if (p.length > 200) return 'That password is too long.';
  return null;
}

// ---------- Sessions ----------
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
async function newSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '${SESSION_DAYS} days')`,
    [sha(token), userId]
  );
  return token;
}
async function authUser(req) {
  const m = String(req.headers.authorization || '').match(/^Bearer ([A-Za-z0-9_-]{20,100})$/);
  if (!m) return null;
  const h = sha(m[1]);
  const { rows } = await pool.query(
    `SELECT s.user_id, u.email, u.consent_version, s.last_used_at FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`, [h]);
  if (!rows.length) return null;
  // keep active sessions alive (sliding expiry), at most once an hour
  if (Date.now() - new Date(rows[0].last_used_at).getTime() > 60 * 60 * 1000) {
    pool.query(`UPDATE sessions SET last_used_at = now(), expires_at = now() + interval '${SESSION_DAYS} days' WHERE token_hash = $1`, [h]).catch(() => {});
  }
  return { id: rows[0].user_id, email: rows[0].email, tokenHash: h, needsConsent: rows[0].consent_version !== CONSENT_VERSION };
}

// ---------- Rate limiting (in memory) ----------
const buckets = new Map();
function tooMany(key, max, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now - b.start > windowMs) { b = { start: now, n: 0 }; buckets.set(key, b); }
  return ++b.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (now - b.start > 60 * 60 * 1000) buckets.delete(k); }, 10 * 60 * 1000).unref();

// ---------- Email (optional, for password resets) ----------
const mailEnabled = () => !!(process.env.RESEND_API_KEY && process.env.MAIL_FROM);
function publicUrl() {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  if (process.env.RAILWAY_PUBLIC_DOMAIN) return `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`;
  return null;
}
async function sendResetEmail(to, link) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.MAIL_FROM,
      to: [to],
      subject: 'Reset your QuokkaFit password',
      text: `Someone (hopefully you) asked to reset the password for your QuokkaFit account.\n\nOpen this link within ${RESET_MINUTES} minutes to choose a new password:\n${link}\n\nIf you didn't ask for this, you can ignore this email. Your password won't change.`,
    }),
  });
  if (!res.ok) throw new Error(`Email failed: ${res.status}`);
}

// ---------- HTTP handlers ----------
// Each returns [status, body]. `ip` is the client's address, used for rate limits.
async function handle(req, route, body, ip) {
  if (!enabled()) return [503, { error: 'Accounts aren\'t set up on this server.' }];
  const [method, path] = [req.method, route];

  if (method === 'POST' && path === 'auth/signup') {
    if (tooMany(`signup:${ip}`, 10, 60 * 60 * 1000)) return [429, { error: 'Too many sign-ups from here. Try again later.' }];
    const email = cleanEmail(body.email), pw = body.password;
    if (!okEmail(email)) return [400, { error: 'Enter a valid email address.' }];
    const problem = passwordProblem(pw);
    if (problem) return [400, { error: problem }];
    if (body.consent !== true) return [400, { error: 'Please tick the box to agree to the Privacy Policy and Terms.' }];
    const id = crypto.randomUUID();
    const hash = await hashPassword(pw);
    const r = await pool.query(
      'INSERT INTO users (id, email, pass_hash, consent_at, consent_version) VALUES ($1, $2, $3, now(), $4) ON CONFLICT (email) DO NOTHING RETURNING id',
      [id, email, hash, CONSENT_VERSION]);
    if (!r.rowCount) return [409, { error: 'There\'s already an account with that email. Log in instead.' }];
    return [200, { token: await newSession(id), user: { email }, needsConsent: false }];
  }

  if (method === 'POST' && path === 'auth/login') {
    const email = cleanEmail(body.email), pw = String(body.password || '');
    if (tooMany(`login:${ip}`, 30, 15 * 60 * 1000) || tooMany(`login:${email}`, 10, 15 * 60 * 1000)) {
      return [429, { error: 'Too many attempts. Wait 15 minutes and try again.' }];
    }
    const { rows } = await pool.query('SELECT id, pass_hash, consent_version FROM users WHERE email = $1', [email]);
    const ok = await checkPassword(pw, rows.length ? rows[0].pass_hash : await getDummy());
    if (!rows.length || !ok) return [401, { error: 'Wrong email or password.' }];
    return [200, { token: await newSession(rows[0].id), user: { email }, needsConsent: rows[0].consent_version !== CONSENT_VERSION }];
  }

  if (method === 'POST' && path === 'auth/forgot') {
    if (!mailEnabled() || !publicUrl()) return [503, { error: 'Password reset by email isn\'t set up yet.' }];
    const email = cleanEmail(body.email);
    if (tooMany(`forgot:${ip}`, 5, 60 * 60 * 1000) || tooMany(`forgot:${email}`, 3, 60 * 60 * 1000)) return [429, { error: 'Too many requests. Try again later.' }];
    const { rows } = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
    if (rows.length) {
      const token = crypto.randomBytes(32).toString('base64url');
      await pool.query(`INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '${RESET_MINUTES} minutes')`, [sha(token), rows[0].id]);
      try { await sendResetEmail(email, `${publicUrl()}/#reset=${token}`); } catch (e) { console.error(e.message); }
    }
    // Same answer either way, so this can't be used to find out who has an account.
    return [200, { ok: true }];
  }

  if (method === 'POST' && path === 'auth/reset') {
    if (tooMany(`reset:${ip}`, 20, 60 * 60 * 1000)) return [429, { error: 'Too many attempts. Try again later.' }];
    const problem = passwordProblem(body.password);
    if (problem) return [400, { error: problem }];
    const h = sha(String(body.token || ''));
    const { rows } = await pool.query('UPDATE password_resets SET used = true WHERE token_hash = $1 AND NOT used AND expires_at > now() RETURNING user_id', [h]);
    if (!rows.length) return [400, { error: 'This reset link has expired or was already used. Ask for a new one.' }];
    const uid = rows[0].user_id;
    await pool.query('UPDATE users SET pass_hash = $1, password_changed_at = now() WHERE id = $2', [await hashPassword(body.password), uid]);
    await pool.query('DELETE FROM sessions WHERE user_id = $1', [uid]); // log out everywhere
    const { rows: u } = await pool.query('SELECT email FROM users WHERE id = $1', [uid]);
    return [200, { token: await newSession(uid), user: { email: u[0].email } }];
  }

  // Everything below needs a logged-in user.
  const user = await authUser(req);
  if (!user) return [401, { error: 'Please log in again.' }];

  if (method === 'POST' && path === 'auth/logout') {
    await pool.query('DELETE FROM sessions WHERE token_hash = $1', [user.tokenHash]);
    return [200, { ok: true }];
  }
  if (method === 'POST' && path === 'auth/logout-all') {
    await pool.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
    return [200, { ok: true }];
  }
  if (method === 'GET' && path === 'account') {
    const { rows } = await pool.query(
      `SELECT u.email, u.created_at, d.rev, d.updated_at, (SELECT count(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > now()) AS sessions
       FROM users u LEFT JOIN user_data d ON d.user_id = u.id WHERE u.id = $1`, [user.id]);
    const r = rows[0];
    return [200, { email: r.email, created: r.created_at, rev: r.rev || 0, updated: r.updated_at, sessions: +r.sessions, needsConsent: user.needsConsent }];
  }
  if (method === 'POST' && path === 'account/consent') {
    if (body.consent !== true) return [400, { error: 'Please tick the box to agree.' }];
    await pool.query('UPDATE users SET consent_at = now(), consent_version = $2 WHERE id = $1', [user.id, CONSENT_VERSION]);
    return [200, { ok: true }];
  }
  if (method === 'POST' && path === 'account/password') {
    const problem = passwordProblem(body.next);
    if (problem) return [400, { error: problem }];
    if (tooMany(`pw:${user.id}`, 10, 15 * 60 * 1000)) return [429, { error: 'Too many attempts. Try again later.' }];
    const { rows } = await pool.query('SELECT pass_hash FROM users WHERE id = $1', [user.id]);
    if (!(await checkPassword(String(body.current || ''), rows[0].pass_hash))) return [400, { error: 'Your current password isn\'t right.' }];
    await pool.query('UPDATE users SET pass_hash = $1, password_changed_at = now() WHERE id = $2', [await hashPassword(body.next), user.id]);
    await pool.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [user.id, user.tokenHash]); // log out other devices
    return [200, { ok: true }];
  }
  if (method === 'DELETE' && path === 'account') {
    if (tooMany(`del:${user.id}`, 10, 15 * 60 * 1000)) return [429, { error: 'Too many attempts. Try again later.' }];
    const { rows } = await pool.query('SELECT pass_hash FROM users WHERE id = $1', [user.id]);
    if (!(await checkPassword(String(body.password || ''), rows[0].pass_hash))) return [400, { error: 'That password isn\'t right.' }];
    await pool.query('DELETE FROM users WHERE id = $1', [user.id]); // sessions and data go with it
    return [200, { ok: true }];
  }
  // Health data is only stored or sent once the person has agreed to the current policy.
  if (path === 'account/data' && user.needsConsent) {
    return [403, { error: 'Please agree to the updated Privacy Policy and Terms to keep syncing.', needsConsent: true }];
  }
  if (method === 'GET' && path === 'account/data') {
    const { rows } = await pool.query('SELECT rev, doc FROM user_data WHERE user_id = $1', [user.id]);
    return [200, rows.length ? { rev: rows[0].rev, doc: rows[0].doc } : { rev: 0, doc: null }];
  }
  if (method === 'PUT' && path === 'account/data') {
    const { base, doc } = body;
    if (!Number.isInteger(base) || base < 0 || !doc || typeof doc !== 'object' || Array.isArray(doc) || !doc.data || typeof doc.data !== 'object') {
      return [400, { error: 'Bad data.' }];
    }
    if (JSON.stringify(doc).length > MAX_DOC) return [413, { error: 'Your data is too large to sync.' }];
    // Only write if nobody else wrote since the version this device last saw.
    const r = base === 0
      ? await pool.query('INSERT INTO user_data (user_id, rev, doc) VALUES ($1, 1, $2) ON CONFLICT (user_id) DO NOTHING RETURNING rev', [user.id, doc])
      : await pool.query('UPDATE user_data SET rev = rev + 1, doc = $2, updated_at = now() WHERE user_id = $1 AND rev = $3 RETURNING rev', [user.id, doc, base]);
    if (r.rowCount) return [200, { rev: r.rows[0].rev }];
    const { rows } = await pool.query('SELECT rev, doc FROM user_data WHERE user_id = $1', [user.id]);
    return [409, rows.length ? { error: 'conflict', rev: rows[0].rev, doc: rows[0].doc } : { error: 'conflict', rev: 0, doc: null }];
  }
  return [404, { error: 'Not found.' }];
}

module.exports = { init, handle, enabled, mailEnabled, MAX_DOC };
