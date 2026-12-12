// Practice opponent: joins a room as a team and plays like a human would (thinks for a few
// seconds, sometimes wrong). It looks answers up in the local question bank, so it is a
// simulated player, not a live one. Usage: node scripts/bot.mjs CODE [A|B] [name] [base]
import { CATEGORIES, DIGIT_QUESTIONS } from '../server/questions.js';

const [code, team = 'B', name = 'Claude', base = 'http://localhost:3000'] = process.argv.slice(2);
if (!code) { console.error('usage: node scripts/bot.mjs CODE [A|B] [name] [base]'); process.exit(1); }
const rival = team === 'A' ? 'B' : 'A';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.random() * (b - a);
const ACCURACY = { 200: 0.85, 400: 0.65, 600: 0.45 };

async function call(path, body, token) {
  const r = await fetch(`${base}/api/rooms/${code}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(j.message), { code: j.error });
  return j;
}
const lookup = (c) => CATEGORIES.flatMap((x) => x.questions).find((q) => q.text === c.text && q.options.join('|') === c.options.join('|') && (q.img ?? null) === (c.img ?? null));

const { token } = await call('/join', { name, team });
console.log(`[bot] joined ${code} as team ${team}`);
const t0 = Date.now();
let busy = false, bidFor = null, predictedFor = null;

for (;;) {
  await sleep(1000);
  let s;
  try { s = await call('', null, token); } catch { console.log('[bot] room gone'); break; }
  if (s.phase === 'finished') { console.log('[bot] game over'); break; }
  if (busy) continue;
  try {
    if (s.phase === 'picking' && s.teams[team].categories.length < 3 && Date.now() - t0 > 6000) {
      const free = CATEGORIES.map((c) => c.id).filter((id) => !s.teams[rival].categories.includes(id));
      const pick = free.sort(() => Math.random() - 0.5).slice(0, 3);
      await call('/categories', { categories: pick }, token);
      console.log('[bot] categories', pick.join(','));
    } else if (s.phase === 'playing' && !s.current && s.turn === team) {
      busy = true; await sleep(rnd(2500, 5000));
      const open = s.board.filter((q) => q.state === 'open');
      if (s.teams[team].redCardAvailable && s.teams[rival].blockedTurns === 0 && open.length > 10 && Math.random() < 0.12) {
        await call('/redcard', {}, token); console.log('[bot] red card!');
      }
      if (s.config.traps && s.teams[team].trapsLeft > 0 && Math.random() < 0.6) {
        const spot = open[Math.floor(Math.random() * open.length)];
        try { await call('/trap', { questionId: spot.id }, token); console.log('[bot] trap'); } catch { /* ignore */ }
      }
      const q = open[Math.floor(Math.random() * open.length)];
      await call('/pick', { questionId: q.id }, token);
    } else if (s.phase === 'finale' && s.finale?.question) {
      const f = s.finale;
      if (f.type === 'monster' ? !f.answered[team] : Date.now() > (f.cooldownUntil[team] ?? 0)) {
        busy = true; await sleep(rnd(3000, 8000));
        const known = [...CATEGORIES.flatMap((x) => x.questions), ...DIGIT_QUESTIONS].find((x) => x.text === f.question.text);
        const right = known && Math.random() < (f.type === 'escape' ? 0.8 : 0.6);
        const choice = right ? known.a : Math.floor(Math.random() * f.question.options.length);
        await call('/finale', { choice }, token); console.log('[bot] finale answer');
      }
    } else if (s.phase === 'playing' && s.current?.status === 'bidding') {
      if (bidFor !== s.current.questionId) {
        bidFor = s.current.questionId; busy = true; await sleep(rnd(2000, 6000));
        const amount = Math.floor(s.teams[team].score * rnd(0, 0.4) / 50) * 50;
        await call('/bid', { amount }, token); console.log('[bot] bid', amount);
      }
    } else if (s.phase === 'playing' && s.current?.team === team) {
      busy = true;
      const known = lookup(s.current);
      const me = s.teams[team];
      const use = async (card) => { try { await call('/card', { card }, token); console.log('[bot] card', card); return true; } catch { return false; } };
      if (me.cards.includes('double') && known && s.current.points >= 400 && !s.current.doubled && Math.random() < 0.7) await use('double');
      if (me.cards.includes('remove2') && s.current.points >= 400 && Math.random() < 0.7) await use('remove2');
      await sleep(rnd(4000, Math.min(14000, s.config.answerSeconds * 1000 - 5000)));
      const fresh = await call('', null, token);
      if (!fresh.current || fresh.current.team !== team) { busy = false; continue; }
      const removed = fresh.current.removed ?? [];
      let choices = s.current.options.map((_, i) => i).filter((i) => !removed.includes(i));
      let choice = choices[Math.floor(Math.random() * choices.length)];
      if (known && Math.random() < (ACCURACY[s.current.points] ?? 0.6)) choice = known.a;
      await call('/answer', { choice }, token);
    } else if (s.phase === 'playing' && s.current && s.current.status === 'answering') {
      if (s.config.predictions && predictedFor !== s.current.questionId + s.current.team) {
        predictedFor = s.current.questionId + s.current.team;
        await call('/predict', { guess: Math.random() < 0.55 }, token);
      }
    }
    if (s.phase === 'playing' && !s.current && s.turn === team && s.teams[rival].score - s.teams[team].score > 800 && s.teams[team].cards.includes('swap')) {
      await call('/card', { card: 'swap' }, token); console.log('[bot] swap!');
    }
  } catch (e) { if (e.code && !['not_your_turn', 'no_active_question', 'question_active', 'already_taken'].includes(e.code)) console.log('[bot] error', e.code); }
  busy = false;
}
