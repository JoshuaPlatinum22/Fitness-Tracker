'use strict';
// QuokkaFit server: serves the app and stores encrypted sync data.
// No dependencies. The server never sees your data: the app encrypts it with your
// sync code before uploading, and the server only ever stores the scrambled result.

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const accounts = require('./accounts');

const PORT = +process.env.PORT || 8080;
const ROOT = __dirname;
const DATA = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(ROOT, '.data');
const MAX_BODY = 4 * 1024 * 1024;   // one sync space (encrypted profile) at most 4 MB
const MAX_SPACES = 5000;            // guard against filling the disk

fs.mkdirSync(DATA, { recursive: true });

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Strict-Transport-Security': 'max-age=31536000',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}
const json = (res, status, obj) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });

// Simple per-IP rate limit: 300 requests per 10 minutes.
const hits = new Map();
function limited(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const now = Date.now();
  let h = hits.get(ip);
  if (!h || now - h.start > 10 * 60 * 1000) { h = { start: now, n: 0 }; hits.set(ip, h); }
  return ++h.n > 300;
}
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (now - h.start > 10 * 60 * 1000) hits.delete(k); }, 60 * 1000).unref();

// One write at a time per sync space.
const locks = new Map();
function withLock(id, fn) {
  const prev = locks.get(id) || Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(id, next.catch(() => {}));
  next.finally(() => { if (locks.get(id) === next) locks.delete(id); }).catch(() => {});
  return next;
}

const fileFor = id => path.join(DATA, `${id}.json`);
async function readSpace(id) {
  try { return JSON.parse(await fsp.readFile(fileFor(id), 'utf8')); } catch (e) { return null; }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY + 1024) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

async function api(req, res, id) {
  if (req.method === 'GET') {
    const s = await readSpace(id);
    return s ? json(res, 200, { rev: s.rev, iv: s.iv, ct: s.ct }) : json(res, 404, { error: 'not found' });
  }
  if (req.method === 'PUT') {
    let body;
    try { body = JSON.parse(await readBody(req)); } catch (e) { return json(res, e.status || 400, { error: 'bad request' }); }
    const { base, iv, ct } = body || {};
    if (!Number.isInteger(base) || base < 0 || typeof iv !== 'string' || iv.length > 32 || !B64.test(iv) ||
        typeof ct !== 'string' || ct.length > MAX_BODY || !B64.test(ct)) {
      return json(res, 400, { error: 'bad request' });
    }
    return withLock(id, async () => {
      const cur = await readSpace(id);
      const rev = cur ? cur.rev : 0;
      if (base !== rev) return json(res, 409, cur ? { error: 'conflict', rev: cur.rev, iv: cur.iv, ct: cur.ct } : { error: 'conflict', rev: 0 });
      if (!cur) {
        const n = (await fsp.readdir(DATA)).filter(f => f.endsWith('.json')).length;
        if (n >= MAX_SPACES) return json(res, 507, { error: 'server full' });
      }
      const next = { rev: rev + 1, iv, ct, updated: new Date().toISOString() };
      const tmp = `${fileFor(id)}.${process.pid}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(next));
      await fsp.rename(tmp, fileFor(id));
      return json(res, 200, { rev: next.rev });
    });
  }
  if (req.method === 'DELETE') {
    return withLock(id, async () => {
      try { await fsp.unlink(fileFor(id)); } catch (e) { /* already gone */ }
      return json(res, 200, { ok: true });
    });
  }
  return json(res, 405, { error: 'method not allowed' });
}

const clientIp = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/config') return json(res, 200, { accounts: accounts.enabled(), passwordReset: accounts.enabled() && accounts.mailEnabled() });
    const a = url.pathname.match(/^\/api\/((?:auth|account)(?:\/[a-z-]+)?)$/);
    if (a) {
      if (limited(req)) return json(res, 429, { error: 'Too many requests. Slow down a little.' });
      let body = {};
      if (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE') {
        try { const raw = await readBody(req); body = raw ? JSON.parse(raw) : {}; } catch (e) { return json(res, e.status || 400, { error: 'Bad request.' }); }
        if (!body || typeof body !== 'object') body = {};
      }
      const [status, out] = await accounts.handle(req, a[1], body, clientIp(req));
      return json(res, status, out);
    }
    const m = url.pathname.match(/^\/api\/sync\/([a-f0-9]{64})$/);
    if (m) {
      if (limited(req)) return json(res, 429, { error: 'too many requests' });
      return await api(req, res, m[1]);
    }
    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not found' });
    if (url.pathname === '/healthz') return send(res, 200, 'ok', { 'Content-Type': 'text/plain' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    const entry = STATIC[url.pathname];
    if (!entry) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    const body = await fsp.readFile(path.join(ROOT, entry[0]));
    // Always revalidate: the service worker handles offline use.
    send(res, 200, req.method === 'HEAD' ? undefined : body, { 'Content-Type': entry[1], 'Cache-Control': 'no-cache' });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: 'server error' });
    else res.end();
  }
});

accounts.init()
  .catch(e => console.error('Could not set up accounts:', e.message))
  .finally(() => server.listen(PORT, () => console.log(`QuokkaFit listening on ${PORT}, data in ${DATA}`)));
