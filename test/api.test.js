import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/index.js';

let server, base, store;
before(async () => {
  ({ server, store } = createApp({ dataFile: null, adminKey: 'secret-admin', trial: false }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.closeAllConnections?.(); server.close(); });

const call = async (path, { method = 'GET', body, token, device, headers = {} } = {}) => {
  const r = await fetch(base + path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(device ? { 'X-Device-Id': device } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
};

test('health, categories, plans and security headers', async () => {
  const h = await call('/api/health');
  assert.equal(h.status, 200);
  assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await call('/api/categories')).body.length, 17);
  const plans = (await call('/api/plans')).body;
  assert.deepEqual(plans.map((p) => p.priceBHD), [0, 4.5, 7.5, 10]);
  assert.equal(plans[3].gamesPerWeek, null);
});

test('static page is served and path traversal is blocked', async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /المجلس/);
  for (const p of ['/host.html', '/join.html', '/vendor/qrcode.mjs', '/fonts/lalezar-arabic-400-normal.woff2']) assert.equal((await fetch(base + p)).status, 200, p);
  const t = await fetch(`${base}/..%2f..%2fpackage.json`);
  assert.ok([403, 404].includes(t.status));
});

test('waitlist validates email and dedupes', async () => {
  assert.equal((await call('/api/waitlist', { method: 'POST', body: { email: 'nope' } })).body.error, 'bad_email');
  const a = await call('/api/waitlist', { method: 'POST', body: { email: 'A@x.com', plan: 'pro' } });
  assert.equal(a.status, 201);
  const b = await call('/api/waitlist', { method: 'POST', body: { email: 'a@x.com' } });
  assert.equal(b.body.duplicate, true);
  assert.equal(b.body.position, a.body.position);
});

test('malformed and oversized bodies are rejected', async () => {
  const bad = await fetch(`${base}/api/waitlist`, { method: 'POST', body: '{nope' });
  assert.equal(bad.status, 400);
  const big = await fetch(`${base}/api/waitlist`, { method: 'POST', body: JSON.stringify({ email: 'x'.repeat(20_000) }) });
  assert.equal(big.status, 413);
});

test('full game over HTTP incl. hidden answers, auth and live quota', async () => {
  const dev = 'device-test-0001';
  const created = await call('/api/rooms', { method: 'POST', device: dev, body: { hostName: 'سعد', bonusMode: 'add' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.quota.used, 1);
  const { code } = created.body;
  const A = (await call(`/api/rooms/${code}/join`, { method: 'POST', body: { name: 'سعد', team: 'A' } })).body.token;

  const joined = await call(`/api/rooms/${code}/join`, { method: 'POST', body: { name: 'نورة', team: 'B' } });
  const B = joined.body.token;

  assert.equal((await call(`/api/rooms/${code}/categories`, { method: 'POST', body: { categories: ['geo', 'history', 'science'] } })).status, 401);
  await call(`/api/rooms/${code}/categories`, { method: 'POST', token: A, body: { categories: ['geo', 'history', 'science'] } });
  const started = await call(`/api/rooms/${code}/categories`, { method: 'POST', token: B, body: { categories: ['sports', 'arabic', 'tech'] } });
  assert.equal(started.body.state.phase, 'playing');

  const picked = await call(`/api/rooms/${code}/pick`, { method: 'POST', token: A, body: { questionId: 'geo:0' } });
  assert.equal(picked.body.state.current.options.length, 4);
  assert.equal((await call(`/api/rooms/${code}/answer`, { method: 'POST', token: B, body: { choice: 0 } })).status, 403);
  assert.equal((await call(`/api/rooms/${code}/answer`, { method: 'POST', token: A, body: { choice: 99 } })).body.error, 'bad_choice');
  const ans = await call(`/api/rooms/${code}/answer`, { method: 'POST', token: A, body: { choice: 1 } }); // Tokyo
  assert.equal(ans.body.correct, true);
  assert.equal(ans.body.state.teams.A.score, 200);

  const view = await call(`/api/rooms/${code}`, { token: B });
  assert.equal(view.body.turn, 'B');
  assert.ok(!JSON.stringify(view.body).includes('"a":'));
  assert.equal((await call('/api/rooms/ZZZZZ')).status, 404);
});

test('weekly quota is enforced per plan and admin can upgrade', async () => {
  const dev = 'device-quota-0002';
  for (let i = 0; i < 3; i++) assert.equal((await call('/api/rooms', { method: 'POST', device: dev, body: {} })).status, 201);
  const blocked = await call('/api/rooms', { method: 'POST', device: dev, body: {} });
  assert.equal(blocked.status, 402);
  assert.equal(blocked.body.error, 'weekly_limit');

  assert.equal((await call('/api/admin/plan', { method: 'POST', body: { deviceId: dev, plan: 'pro' } })).status, 403);
  assert.equal((await call('/api/admin/plan', { method: 'POST', headers: { 'X-Admin-Key': 'wrong-key!!' }, body: { deviceId: dev, plan: 'pro' } })).status, 403);
  const up = await call('/api/admin/plan', { method: 'POST', headers: { 'X-Admin-Key': 'secret-admin' }, body: { deviceId: dev, plan: 'pro' } });
  assert.equal(up.body.limit, 15);
  assert.equal((await call('/api/rooms', { method: 'POST', device: dev, body: {} })).status, 201);
});

test('invalid room options do not burn quota', async () => {
  const dev = 'device-quota-0003';
  assert.equal((await call('/api/rooms', { method: 'POST', device: dev, body: { bonusMode: 'bogus' } })).status, 400);
  assert.equal((await call('/api/quota', { device: dev })).body.used, 0);
  assert.equal((await call('/api/rooms', { method: 'POST', body: {} })).body.error, 'bad_device');
});

test('SSE streams state to a connected player', async () => {
  const created = await call('/api/rooms', { method: 'POST', device: 'device-sse-00004', body: {} });
  const { code, token } = created.body;
  const ctrl = new AbortController();
  const r = await fetch(`${base}/api/rooms/${code}/events?token=${token}`, { signal: ctrl.signal });
  assert.equal(r.headers.get('content-type'), 'text/event-stream');
  const reader = r.body.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  assert.match(first, /event: state/);
  assert.match(first, new RegExp(code));
  ctrl.abort();
});

test('trial mode: no weekly cap, and /api/info + category pricing are exposed', async () => {
  const { server: s2 } = createApp({ dataFile: null, trial: true, publicUrl: 'https://example.test' });
  await new Promise((r) => s2.listen(0, '127.0.0.1', r));
  const b2 = `http://127.0.0.1:${s2.address().port}`;
  const hdr = { 'X-Device-Id': 'device-trial-0001', 'Content-Type': 'application/json' };
  for (let i = 0; i < 5; i++) assert.equal((await fetch(`${b2}/api/rooms`, { method: 'POST', headers: hdr, body: '{}' })).status, 201);
  const info = await (await fetch(`${b2}/api/info`)).json();
  assert.equal(info.trial, true);
  assert.equal(info.publicUrl, 'https://example.test');
  const cats = await (await fetch(`${b2}/api/categories`)).json();
  assert.ok(cats.every((c) => c.free) && cats.some((c) => c.priceBHD > 0));
  s2.closeAllConnections?.(); s2.close();
});
