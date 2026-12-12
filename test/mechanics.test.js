import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRoom, join, chooseCategories, pickQuestion, submitAnswer, placeBid, predict, playCard, publicView, tick, setTrap, finaleAnswer, _setRandom,
} from '../server/engine.js';

function setup(opts = {}, catsA = ['geo', 'history', 'science'], catsB = ['sports', 'arabic', 'tech']) {
  const room = createRoom({ hostName: 'tv', ...opts }, 0);
  const a = join(room, { name: 'a1', team: 'A' }, 0);
  const a2 = join(room, { name: 'a2', team: 'A' }, 0);
  const b = join(room, { name: 'b1', team: 'B' }, 0);
  const b2 = join(room, { name: 'b2', team: 'B' }, 0);
  chooseCategories(room, a, catsA, 0);
  chooseCategories(room, b, catsB, 0);
  return { room, a, a2, b, b2, host: room.hostToken };
}
const ans = (room, id) => room.board.find((x) => x.id === id).a;
const right = (room, tok, id, now = 1) => { pickQuestion(room, tok, id, now); return submitAnswer(room, tok, ans(room, id), now); };
const wrong = (room, tok, id, now = 1) => { pickQuestion(room, tok, id, now); return submitAnswer(room, tok, (ans(room, id) + 1) % 4, now); };

test('prediction: the waiting team earns 100 when its majority guesses the outcome', () => {
  const { room, a, b, b2, host } = setup();
  pickQuestion(room, a, 'geo:0', 1);
  assert.throws(() => predict(room, a, true, 1), { code: 'not_waiting' });
  assert.throws(() => predict(room, host, true, 1), { code: 'not_waiting' });
  predict(room, b, true, 1); predict(room, b2, true, 1);
  assert.equal(publicView(room, b, 1).current.yourPrediction, true);
  const r = submitAnswer(room, a, ans(room, 'geo:0'), 1);
  assert.deepEqual(r.prediction, { team: 'B', correct: true, points: 100 });
  assert.equal(room.teams.B.score, 100);
});

test('prediction: wrong guesses and tied votes earn nothing', () => {
  const { room, a, b, b2 } = setup();
  pickQuestion(room, a, 'geo:0', 1);
  predict(room, b, false, 1); predict(room, b2, false, 1);
  submitAnswer(room, a, ans(room, 'geo:0'), 1);
  assert.equal(room.teams.B.score, 0);
  pickQuestion(room, b, 'sports:0', 2);
  predict(room, a, true, 2); predict(room, room.hostToken === a ? b : Object.keys(room.players).find((t) => room.players[t].name === 'a2'), false, 2);
  const r = submitAnswer(room, b, ans(room, 'sports:0'), 2);
  assert.equal(r.prediction, null);
});

test('three correct answers in a row earn a power card; a miss resets the streak', () => {
  _setRandom(() => 0); // first card: double
  const { room, a, b } = setup();
  right(room, a, 'geo:0'); wrong(room, b, 'sports:0');
  right(room, a, 'geo:1'); wrong(room, b, 'sports:1');
  assert.deepEqual(room.teams.A.cards, []);
  const r = right(room, a, 'history:0');
  assert.equal(r.card, 'double');
  assert.deepEqual(room.teams.A.cards, ['double']);
  assert.equal(room.teams.A.streak, 0);
  assert.equal(room.teams.B.streak, 0);
  _setRandom(Math.random);
});

test('double joker: doubles a win and doubles the loss on a miss', () => {
  const { room, a, b } = setup();
  room.teams.A.cards.push('double', 'double'); room.teams.A.score = 1000;
  pickQuestion(room, a, 'geo:2', 1); // 400
  playCard(room, a, 'double', 1);
  assert.equal(publicView(room, a, 1).current.doubled, true);
  assert.equal(submitAnswer(room, a, ans(room, 'geo:2'), 1).delta, 800);
  assert.equal(room.teams.A.score, 1800);
  wrong(room, b, 'sports:0');
  pickQuestion(room, a, 'geo:3', 2); // 400
  playCard(room, a, 'double', 2);
  const r = submitAnswer(room, a, (ans(room, 'geo:3') + 1) % 4, 2);
  assert.equal(r.delta, -800);
  assert.equal(room.teams.A.score, 1000);
});

test('shield absorbs one loss automatically', () => {
  const { room, a } = setup();
  room.teams.A.cards.push('double', 'shield'); room.teams.A.score = 500;
  pickQuestion(room, a, 'geo:2', 1);
  playCard(room, a, 'double', 1);
  const r = submitAnswer(room, a, (ans(room, 'geo:2') + 1) % 4, 1);
  assert.equal(r.delta, 0);
  assert.equal(room.teams.A.score, 500);
  assert.deepEqual(room.teams.A.cards, []);
  assert.throws(() => playCard(room, a, 'shield', 1), { code: 'shield_automatic' });
});

test('remove-two hides two wrong options and rejects choosing them', () => {
  const { room, a } = setup();
  room.teams.A.cards.push('remove2');
  pickQuestion(room, a, 'geo:0', 1);
  playCard(room, a, 'remove2', 1);
  const removed = publicView(room, a, 1).current.removed;
  assert.equal(removed.length, 2);
  assert.ok(!removed.includes(ans(room, 'geo:0')));
  assert.throws(() => submitAnswer(room, a, removed[0], 1), { code: 'bad_choice' });
  assert.equal(submitAnswer(room, a, ans(room, 'geo:0'), 1).correct, true);
});

test('steal moves the question to the waiting team; time adds 30 seconds', () => {
  const { room, a, a2, b } = setup();
  room.teams.B.cards.push('steal'); room.teams.A.cards.push('time');
  pickQuestion(room, a, 'geo:0', 1000);
  const dl = room.current.deadline;
  playCard(room, a2, 'time', 1000);
  assert.equal(room.current.deadline, dl + 30000);
  playCard(room, b, 'steal', 2000);
  assert.equal(room.current.team, 'B');
  assert.throws(() => submitAnswer(room, a, 0, 2000), { code: 'not_your_turn' });
  assert.equal(submitAnswer(room, b, ans(room, 'geo:0'), 2000).correct, true);
  assert.equal(room.teams.B.score, 200);
});

test('swap exchanges scores on your own turn only', () => {
  const { room, a, b } = setup();
  room.teams.A.score = 100; room.teams.B.score = 900; room.teams.A.cards.push('swap');
  assert.throws(() => playCard(room, room.hostToken, 'swap', 1, 'B'), { code: 'no_such_card' });
  playCard(room, a, 'swap', 1);
  assert.deepEqual([room.teams.A.score, room.teams.B.score], [900, 100]);
  assert.throws(() => playCard(room, b, 'swap', 1), { code: 'no_such_card' });
});

test('cards need the right timing and ownership', () => {
  const { room, a, b } = setup();
  assert.throws(() => playCard(room, a, 'double', 1), { code: 'no_such_card' });
  room.teams.A.cards.push('double');
  assert.throws(() => playCard(room, a, 'double', 1), { code: 'bad_timing' }); // no active question
  assert.throws(() => playCard(room, a, 'nope', 1), { code: 'bad_card' });
  pickQuestion(room, a, 'geo:0', 1);
  assert.throws(() => playCard(room, b, 'double', 1), { code: 'no_such_card' });
});

test('secret auction: text hidden while bidding, highest bid answers and wins points + bid', () => {
  const { room, a, b } = setup({ auction: true });
  room.teams.A.score = 500; room.teams.B.score = 800;
  pickQuestion(room, a, 'geo:4', 1); // 600
  const v = publicView(room, a, 1).current;
  assert.equal(v.status, 'bidding');
  assert.equal(v.text, null); assert.equal(v.options, null);
  assert.throws(() => submitAnswer(room, a, 0, 1), { code: 'no_active_question' });
  assert.throws(() => placeBid(room, a, 501, 1), { code: 'bad_bid' });
  placeBid(room, a, 100, 1);
  assert.deepEqual(publicView(room, a, 1).current.bidsIn, { A: true, B: false });
  placeBid(room, b, 300, 1);
  const cur = publicView(room, a, 2).current;
  assert.equal(cur.status, 'answering'); assert.equal(cur.team, 'B'); assert.equal(cur.bid, 300);
  const r = submitAnswer(room, b, ans(room, 'geo:4'), 2);
  assert.equal(r.delta, 600 + 300 + 400); // points + bid + 400 rule
  assert.equal(room.teams.B.score, 800 + 1300);
  assert.equal(room.turn, 'B'); // turn alternates from the team that picked (A)
});

test('secret auction: a lost bid is forfeited and the question passes to the rival at half value', () => {
  const { room, a, b } = setup({ auction: true });
  room.teams.A.score = 400;
  pickQuestion(room, a, 'geo:4', 1);
  placeBid(room, a, 250, 1); placeBid(room, b, 0, 1);
  const r = submitAnswer(room, a, (ans(room, 'geo:4') + 1) % 4, 2);
  assert.equal(r.passed, true);
  assert.equal(room.teams.A.score, 150);
  const cur = publicView(room, b, 2).current;
  assert.equal(cur.team, 'B'); assert.equal(cur.steal, true); assert.equal(cur.points, 300);
  const r2 = submitAnswer(room, b, ans(room, 'geo:4'), 3);
  assert.equal(r2.delta, 300); // half value, no 400 bonus on a passed question
  assert.equal(room.teams.B.score, 300);
  assert.equal(room.turn, 'B');
});

test('auction ties go to the picking team; bidding timeout counts as bid 0', () => {
  const { room, a, b } = setup({ auction: true });
  pickQuestion(room, a, 'geo:4', 1000);
  placeBid(room, a, 0, 1000); placeBid(room, b, 0, 1000);
  assert.equal(room.current.team, 'A');
  submitAnswer(room, a, ans(room, 'geo:4'), 1000);
  pickQuestion(room, b, 'sports:4', 2000);
  tick(room, 2000 + 16_000);
  assert.equal(room.current.status, 'answering');
  assert.equal(room.current.team, 'B'); // picker wins when nobody bid
});

test('auction applies only to 600-point questions and only when enabled', () => {
  const on = setup({ auction: true });
  pickQuestion(on.room, on.a, 'geo:0', 1);
  assert.equal(on.room.current.status, 'answering');
  const off = setup();
  pickQuestion(off.room, off.a, 'geo:4', 1);
  assert.equal(off.room.current.status, 'answering');
});

test('hint ladder: hints open over time and the prize shrinks', () => {
  const { room, a } = setup({ answerSeconds: 30 }, ['ladder', 'history', 'science']);
  pickQuestion(room, a, 'ladder:4', 0); // 600
  let c = publicView(room, a, 0).current;
  assert.equal(c.hints.length, 1); assert.equal(c.prize, 600);
  c = publicView(room, a, 13_000).current; // step = 6s -> 3 hints
  assert.equal(c.hints.length, 3); assert.equal(c.prize, 360);
  const r = submitAnswer(room, a, ans(room, 'ladder:4'), 13_000);
  assert.equal(r.correct, true);
  assert.equal(r.delta, 360 + 400);
});

test('hint ladder questions are never auctioned', () => {
  const { room, a } = setup({ auction: true }, ['ladder', 'history', 'science']);
  pickQuestion(room, a, 'ladder:4', 0);
  assert.equal(room.current.status, 'answering');
});

test('rooms saved before these features still work (migration)', () => {
  const { room, a } = setup();
  for (const t of Object.values(room.teams)) { delete t.cards; delete t.streak; }
  delete room.config.auction; delete room.config.predictions; delete room.config.cards;
  for (const b of room.board) delete b.hints;
  pickQuestion(room, a, 'geo:0', 1);
  delete room.current.status; delete room.current.predictions; delete room.current.removed;
  tick(room, 2);
  assert.equal(submitAnswer(room, a, ans(room, 'geo:0'), 2).correct, true);
  assert.deepEqual(publicView(room, a, 2).teams.A.cards, []);
});

test('trap: a wrong answer on a trapped cell costs double its value; a hit earns a dodge bonus', () => {
  const { room, a, b } = setup();
  room.teams.A.score = 1000; room.teams.B.score = 1000;
  setTrap(room, a, 'sports:2', 1); // A hides a mine under B's 400 cell
  assert.deepEqual(publicView(room, a, 1).myTraps, ['sports:2']);
  assert.deepEqual(publicView(room, b, 1).myTraps, []);
  assert.equal(publicView(room, a, 1).teams.A.trapsLeft, 1);
  wrong(room, a, 'geo:0');
  const r = wrong(room, b, 'sports:2'); // B steps on it and misses
  assert.equal(r.trap.hit, true);
  assert.equal(room.teams.B.score, 200); // 1000 - 2 x 400
  setTrap(room, a, 'sports:3', 2);
  wrong(room, a, 'geo:1');
  const ok = right(room, b, 'sports:3');
  assert.equal(ok.trap.hit, false);
  assert.equal(room.teams.B.score, 200 + 400 + 100);
});

test('trap rules: own turn only, open cells, two per team, never on own pick', () => {
  const { room, a, b } = setup();
  assert.throws(() => setTrap(room, b, 'geo:0', 1), { code: 'not_your_turn' });
  setTrap(room, a, 'sports:0', 1);
  assert.throws(() => setTrap(room, a, 'sports:0', 1), { code: 'already_trapped' });
  setTrap(room, a, 'sports:1', 1);
  assert.throws(() => setTrap(room, a, 'sports:2', 1), { code: 'no_traps_left' });
  assert.throws(() => setTrap(room, a, 'nope:9', 1), { code: 'bad_cell' });
  pickQuestion(room, a, 'geo:0', 1);
  assert.throws(() => setTrap(room, a, 'sports:3', 1), { code: 'bad_timing' });
  const off = setup({ traps: false });
  assert.throws(() => setTrap(off.room, off.a, 'sports:0', 1), { code: 'disabled' });
});

test('a shield absorbs a trap hit', () => {
  const { room, a, b } = setup();
  room.teams.B.score = 500; room.teams.B.cards.push('shield');
  setTrap(room, a, 'sports:4', 1);
  wrong(room, a, 'geo:0');
  const r = wrong(room, b, 'sports:4');
  assert.equal(r.trap.points, 0);
  assert.equal(room.teams.B.score, 500);
});

// Play every board cell (each team answers its own picks correctly) to reach the finale.
function playOut(room, a, b) {
  let guard = 0;
  while (room.phase === 'playing' && guard++ < 100) {
    const tok = room.turn === 'A' ? a : b;
    const cell = room.board.find((x) => x.state === 'open');
    pickQuestion(room, tok, cell.id, 1);
    submitAnswer(room, tok, cell.a, 1);
  }
}
const finaleAns = (room, tok, right, now = 1) => {
  const f = room.finale;
  const q = f.type === 'monster' ? f.qs[f.current.idx] : f.qs[f.progress[room.players[tok].team]];
  return finaleAnswer(room, tok, right ? q.a : (q.a + 1) % q.options.length, now);
};

test('finale starts only when enabled; otherwise the game ends with the board', () => {
  const off = setup(); playOut(off.room, off.a, off.b);
  assert.equal(off.room.phase, 'finished');
  const on = setup({ finale: 'monster' }); playOut(on.room, on.a, on.b);
  assert.equal(on.room.phase, 'finale');
  assert.equal(publicView(on.room, on.a, 1).finale.type, 'monster');
  assert.throws(() => createRoom({ finale: 'dragon' }), { code: 'bad_finale' });
});

test('monster: correct answers hurt it, wrong answers heal it by stealing points; the view never leaks answers', () => {
  const { room, a, b } = setup({ finale: 'monster' }); playOut(room, a, b);
  const v = JSON.stringify(publicView(room, a, 1).finale);
  assert.ok(!v.includes('"a":'));
  room.teams.A.cards = []; // streak cards earned while playing the board would absorb the loss
  const before = room.teams.A.score;
  finaleAns(room, a, false);
  assert.equal(room.teams.A.score, before - 100);
  assert.equal(room.finale.hp, 1000); // capped at max
  assert.throws(() => finaleAnswer(room, a, 0, 1), { code: 'already_answered' });
  const q = room.finale.qs[0];
  finaleAns(room, b, true);
  assert.equal(room.finale.hp, 1000 - q.points / 2);
  assert.equal(room.finale.round, 1); // both answered -> next round
});

test('monster: killing it gives everyone 500 and the final blow 500 more; surviving rounds just ends the game', () => {
  const { room, a, b } = setup({ finale: 'monster' }); playOut(room, a, b);
  const sa = room.teams.A.score, sb = room.teams.B.score;
  room.finale.hp = 100; // one good answer from the next team to answer
  finaleAns(room, b, true);
  assert.equal(room.phase, 'finished');
  assert.equal(room.finale.won, true);
  assert.equal(room.teams.A.score, sa + 500);
  assert.equal(room.teams.B.score, sb + 1000);
  const lose = setup({ finale: 'monster' }); playOut(lose.room, lose.a, lose.b);
  for (let i = 0; i < lose.room.finale.qs.length; i++) { finaleAns(lose.room, lose.a, false); finaleAns(lose.room, lose.b, false); }
  assert.equal(lose.room.phase, 'finished');
  assert.equal(lose.room.finale.won, false);
});

test('monster: a round that times out counts as wrong for teams that did not answer', () => {
  const { room, a, b } = setup({ finale: 'monster', answerSeconds: 10 }); playOut(room, a, b);
  room.teams.A.cards = []; room.teams.B.cards = [];
  const before = room.teams.A.score + room.teams.B.score;
  room.finale.current.deadline = 5;
  tick(room, 6);
  assert.equal(room.teams.A.score + room.teams.B.score, before - 200);
  assert.equal(room.finale.round, 1);
});

test('escape room: first team to crack four questions opens the box and wins 1000', () => {
  const { room, a, b } = setup({ finale: 'escape' }); playOut(room, a, b);
  const view = publicView(room, a, 1).finale;
  assert.equal(view.code, null); assert.equal(view.total, 4);
  assert.ok(!JSON.stringify(view).includes('"a":'));
  const sa = room.teams.A.score;
  finaleAns(room, b, true); // B gets one right
  assert.equal(publicView(room, a, 1).finale.revealed.B.length, 1);
  assert.equal(finaleAns(room, a, false).correct, false);
  assert.throws(() => finaleAnswer(room, a, 0, 2), { code: 'cooldown' }); // locked for a few seconds
  const later = 1 + 9000;
  for (let i = 0; i < 4; i++) finaleAnswer(room, a, room.finale.qs[i].a, later);
  assert.equal(room.phase, 'finished');
  assert.equal(room.finale.opened, 'A');
  assert.equal(room.teams.A.score, sa + 1000);
  assert.equal(publicView(room, a, later).finale.code.length, 4);
});

test('escape room: nobody opens it before the clock runs out -> game ends, no bonus', () => {
  const { room, a, b } = setup({ finale: 'escape' }); playOut(room, a, b);
  const sa = room.teams.A.score;
  tick(room, 1 + 151_000);
  assert.equal(room.phase, 'finished');
  assert.equal(room.finale.opened, null);
  assert.equal(room.teams.A.score, sa);
});
