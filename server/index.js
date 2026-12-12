// Zero-dependency HTTP server: REST API + SSE live updates + static "coming soon" site.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, extname } from 'node:path';
import {
  GameError, RULES, createRoom, join as joinRoom, chooseCategories, pickQuestion,
  submitAnswer, useRedCard, publicView, tick, playerOf, CATEGORIES, placeBid, predict, playCard, setTrap, finaleAnswer,
} from './engine.js';
import { networkInterfaces } from 'node:os';
import { Store, PLANS } from './store.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, '..', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.json': 'application/json',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
};

function lanUrls(port) {
  const out = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) out.push(`http://${i.address}:${port}`);
  }
  return out;
}

export function createApp({
  dataFile, adminKey = process.env.ADMIN_KEY, clock = Date.now,
  trial = process.env.TRIAL !== '0', // trial: no weekly cap, every category free
  publicUrl = process.env.PUBLIC_URL || null,
} = {}) {
  const store = new Store(dataFile);
  const subs = new Map(); // room code -> Set<{res, token}>
  const buckets = new Map(); // ip:bucket -> {n, reset}

  // ---------- helpers
  const send = (res, status, body, extra = {}) => {
    const json = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...extra,
    });
    res.end(json);
  };

  function limit(ip, bucket, max, windowMs) {
    const key = `${ip}:${bucket}`;
    const now = clock();
    let b = buckets.get(key);
    if (!b || now > b.reset) b = { n: 0, reset: now + windowMs };
    b.n += 1;
    buckets.set(key, b);
    if (b.n > max) throw new GameError(429, 'rate_limited', 'Too many requests, slow down');
  }

  async function readJson(req) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 10_000) throw new GameError(413, 'too_large', 'Body too large');
      chunks.push(c);
    }
    if (!size) return {};
    try {
      const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error();
      return v;
    } catch {
      throw new GameError(400, 'bad_json', 'Body must be a JSON object');
    }
  }

  const bearer = (req, url) => {
    const h = req.headers.authorization;
    if (h?.startsWith('Bearer ')) return h.slice(7);
    return url.searchParams.get('token') || null; // EventSource cannot set headers
  };

  const deviceId = (req) => {
    const id = String(req.headers['x-device-id'] ?? '');
    if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) throw new GameError(400, 'bad_device', 'X-Device-Id header (8-64 chars) is required');
    return id;
  };

  const getRoom = (code) => {
    const room = store.rooms.get(String(code).toUpperCase());
    if (!room) throw new GameError(404, 'room_not_found', 'Room not found');
    tick(room, clock());
    return room;
  };

  function broadcast(room) {
    store.markDirty();
    const set = subs.get(room.code);
    if (!set) return;
    for (const s of set) {
      s.res.write(`event: state\ndata: ${JSON.stringify(publicView(room, s.token, clock()))}\n\n`);
    }
  }

  // Timeouts must fire even if nobody polls.
  const sweeper = setInterval(() => {
    const now = clock();
    for (const room of store.rooms.values()) if (tick(room, now)) broadcast(room);
    for (const set of subs.values()) for (const s of set) s.res.write(': ping\n\n');
    for (const [k, b] of buckets) if (now > b.reset) buckets.delete(k);
  }, 1000);
  const janitor = setInterval(() => store.sweepRooms(clock()), 10 * 60 * 1000);
  sweeper.unref(); janitor.unref();

  // ---------- routes
  async function route(req, res, url, ip) {
    const { pathname } = url;
    const m = req.method;
    let p;

    if (m === 'GET' && pathname === '/api/health') {
      return send(res, 200, { ok: true, uptime: Math.round(process.uptime()) });
    }
    if (m === 'GET' && pathname === '/api/stats') {
      return send(res, 200, {
        waitlist: store.waitlist.length,
        activeRooms: store.rooms.size,
        categories: CATEGORIES.length,
        questions: CATEGORIES.reduce((n, c) => n + c.questions.length, 0),
        maxPointsPerRound: RULES.maxBasePoints,
      });
    }
    if (m === 'GET' && pathname === '/api/categories') {
      return send(res, 200, CATEGORIES.map((c) => ({
        id: c.id, name: c.name, questions: c.questions.length,
        priceBHD: c.priceBHD, free: trial || c.priceBHD === 0,
      })));
    }
    if (m === 'GET' && pathname === '/api/info') {
      const port = server.address()?.port;
      return send(res, 200, { trial, publicUrl, lanUrls: port ? lanUrls(port) : [] });
    }
    if (m === 'GET' && pathname === '/api/plans') {
      return send(res, 200, Object.values(PLANS).map((x) => ({
        ...x, gamesPerWeek: Number.isFinite(x.gamesPerWeek) ? x.gamesPerWeek : null,
      })));
    }
    if (m === 'GET' && pathname === '/api/quota') {
      return send(res, 200, store.quota(deviceId(req), clock()));
    }

    if (m === 'POST' && pathname === '/api/waitlist') {
      limit(ip, 'waitlist', 8, 3600_000);
      const b = await readJson(req);
      const email = String(b.email ?? '').trim().toLowerCase();
      if (email.length > 120 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(email)) {
        throw new GameError(400, 'bad_email', 'Invalid email');
      }
      const plan = b.plan === undefined ? 'free' : String(b.plan);
      if (!PLANS[plan]) throw new GameError(400, 'bad_plan', 'Unknown plan');
      return send(res, 201, store.addWaitlist(email, plan, clock()));
    }

    if (m === 'POST' && pathname === '/api/admin/plan') {
      const given = Buffer.from(String(req.headers['x-admin-key'] ?? ''));
      const want = Buffer.from(String(adminKey ?? ''));
      if (!adminKey || given.length !== want.length || !timingSafeEqual(given, want)) {
        throw new GameError(403, 'forbidden', 'Admin key required');
      }
      const b = await readJson(req);
      if (!PLANS[b.plan] || !/^[A-Za-z0-9-]{8,64}$/.test(String(b.deviceId))) {
        throw new GameError(400, 'bad_request', 'deviceId and valid plan required');
      }
      store.setPlan(b.deviceId, b.plan, clock());
      return send(res, 200, store.quota(b.deviceId, clock()));
    }

    if (m === 'POST' && pathname === '/api/rooms') {
      limit(ip, 'rooms', 20, 3600_000);
      const dev = deviceId(req);
      const b = await readJson(req);
      // Validate first so a bad request never burns weekly quota.
      const now = clock();
      const room = createRoom({
        hostName: b.hostName, teamNames: b.teamNames ?? {},
        bonusMode: b.bonusMode ?? 'add', answerSeconds: b.answerSeconds,
        auction: b.auction === true, predictions: b.predictions !== false, cards: b.cards !== false, traps: b.traps !== false, finale: b.finale ?? 'none',
      }, now);
      if (!trial && !store.consumeGame(dev, now)) {
        throw new GameError(402, 'weekly_limit', 'Weekly game limit reached for your plan');
      }
      store.rooms.set(room.code, room);
      store.markDirty();
      return send(res, 201, { code: room.code, token: room.hostToken, quota: store.quota(dev, now) });
    }

    if ((p = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{4,8})(?:\/(\w+))?$/))) {
      const [, code, action] = p;
      const room = getRoom(code);
      const token = bearer(req, url);
      const now = clock();

      if (m === 'GET' && !action) {
        if (token) playerOf(room, token);
        return send(res, 200, publicView(room, token, now));
      }
      if (m === 'GET' && action === 'events') {
        if (token) playerOf(room, token);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive', 'X-Accel-Buffering': 'no', ...SECURITY_HEADERS,
        });
        res.write(`: ${' '.repeat(2048)}\n\n`); // push past proxy buffers
        const sub = { res, token };
        if (!subs.has(room.code)) subs.set(room.code, new Set());
        subs.get(room.code).add(sub);
        req.on('close', () => subs.get(room.code)?.delete(sub));
        res.write(`event: state\ndata: ${JSON.stringify(publicView(room, token, now))}\n\n`);
        return undefined;
      }
      if (m === 'POST') {
        limit(ip, 'game', 120, 60_000);
        const b = await readJson(req);
        let result = {};
        if (action === 'join') {
          const t = joinRoom(room, { name: b.name, team: b.team }, now);
          result = { token: t };
        } else if (action === 'categories') {
          chooseCategories(room, token, b.categories, now, b.team);
        } else if (action === 'pick') {
          pickQuestion(room, token, String(b.questionId), now);
        } else if (action === 'answer') {
          result = submitAnswer(room, token, b.choice, now);
        } else if (action === 'bid') {
          placeBid(room, token, b.amount, now, b.team);
        } else if (action === 'finale') {
          finaleAnswer(room, token, b.choice, now, b.team);
        } else if (action === 'trap') {
          setTrap(room, token, String(b.questionId), now, b.team);
        } else if (action === 'predict') {
          predict(room, token, b.guess, now);
        } else if (action === 'card') {
          playCard(room, token, String(b.card), now, b.team);
        } else if (action === 'redcard') {
          useRedCard(room, token, now);
        } else {
          throw new GameError(404, 'not_found', 'Unknown action');
        }
        broadcast(room);
        return send(res, 200, { ...result, state: publicView(room, token, now) });
      }
    }

    if (pathname.startsWith('/api/')) throw new GameError(404, 'not_found', 'Unknown endpoint');
    return serveStatic(req, res, pathname);
  }

  async function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new GameError(405, 'method', 'Method not allowed');
    let rel;
    try { rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname); } catch { rel = '/index.html'; }
    const file = normalize(join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR)) throw new GameError(403, 'forbidden', 'Forbidden');
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', ...SECURITY_HEADERS });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch {
      throw new GameError(404, 'not_found', 'Not found');
    }
  }

  const server = createServer(async (req, res) => {
    const ip = req.socket.remoteAddress ?? 'unknown';
    try {
      const url = new URL(req.url, 'http://localhost');
      limit(ip, 'global', 300, 60_000);
      await route(req, res, url, ip);
    } catch (e) {
      if (res.headersSent) return res.end();
      if (e instanceof GameError) return send(res, e.status, { error: e.code, message: e.message });
      console.error(e);
      send(res, 500, { error: 'internal', message: 'Internal error' });
    }
  });

  server.on('close', () => { clearInterval(sweeper); clearInterval(janitor); store.flush(); });
  return { server, store };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);
  const { server, store } = createApp({ dataFile: process.env.DATA_FILE ?? join(__dirname, '..', 'data', 'db.json') });
  server.listen(port, () => console.log(`Majlis game backend on http://localhost:${port}`));
  const stop = () => { store.flush(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
