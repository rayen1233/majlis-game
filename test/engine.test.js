import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RULES, createRoom, join, chooseCategories, pickQuestion, submitAnswer, useRedCard, publicView, tick,
} from '../server/engine.js';
import { getCategory } from '../server/questions.js';

function setup(opts = {}) {
  const room = createRoom({ hostName: 'مضيف', ...opts }, 0);
  const a = join(room, { name: 'لاعب أ', team: 'A' }, 0);
  const b = join(room, { name: 'خصم', team: 'B' }, 0);
  chooseCategories(room, a, ['geo', 'history', 'science'], 0);
  chooseCategories(room, b, ['sports', 'arabic', 'tech'], 0);
  return { room, a, b };
}
const correctOf = (room, id) => room.board.find((x) => x.id === id).a;
const play = (room, token, id, right = true, now = 1) => {
  pickQuestion(room, token, id, now);
  const a = correctOf(room, id);
  return submitAnswer(room, token, right ? a : (a + 1) % 4, now);
};

test('every category has 2 questions per tier and a round totals 14,400', () => {
  const { room } = setup();
  assert.equal(room.board.length, 36);
  for (const t of RULES.tiers) assert.equal(room.board.filter((x) => x.points === t).length, 12);
  assert.equal(room.board.reduce((n, x) => n + x.points, 0), RULES.maxBasePoints);
  assert.equal(room.phase, 'playing');
  assert.equal(room.turn, 'A');
});

test('the game starts only when both teams have 3 distinct categories', () => {
  const room = createRoom({ hostName: 'x' }, 0);
  const a = join(room, { name: 'x', team: 'A' }, 0);
  const b = join(room, { name: 'y', team: 'B' }, 0);
  chooseCategories(room, a, ['geo', 'history', 'science'], 0);
  assert.equal(room.phase, 'picking');
  assert.throws(() => chooseCategories(room, b, ['geo', 'tech', 'food'], 0), { code: 'category_taken' });
  assert.throws(() => chooseCategories(room, b, ['tech', 'tech', 'food'], 0), { code: 'dup_categories' });
  assert.throws(() => chooseCategories(room, b, ['tech', 'food'], 0), { code: 'bad_categories' });
  assert.throws(() => chooseCategories(room, b, ['tech', 'food', 'nope'], 0), { code: 'unknown_category' });
});

test('turns alternate and only the team on turn can pick or answer', () => {
  const { room, a, b } = setup();
  assert.throws(() => pickQuestion(room, b, 'geo:0', 1), { code: 'not_your_turn' });
  pickQuestion(room, a, 'geo:0', 1);
  assert.throws(() => pickQuestion(room, a, 'geo:1', 1), { code: 'question_active' });
  assert.throws(() => submitAnswer(room, b, 0, 1), { code: 'not_your_turn' });
  submitAnswer(room, a, correctOf(room, 'geo:0'), 1);
  assert.equal(room.turn, 'B');
  assert.throws(() => pickQuestion(room, b, 'geo:0', 1), { code: 'already_taken' });
});

test('scoring: correct adds points, wrong adds nothing', () => {
  const { room, a, b } = setup();
  play(room, a, 'geo:0', true); // 200
  play(room, b, 'sports:2', false); // 400 wrong
  assert.equal(room.teams.A.score, 200);
  assert.equal(room.teams.B.score, 0);
});

test('400 rule "add": correct 600 gives +400 to the answering team', () => {
  const { room, a } = setup({ bonusMode: 'add' });
  const r = play(room, a, 'geo:4', true); // 600
  assert.equal(r.bonus, 400);
  assert.equal(room.teams.A.score, 1000);
});

test('400 rule "deduct": correct 600 removes up to 400 from the opponent, never below 0', () => {
  const { room, a, b } = setup({ bonusMode: 'deduct' });
  play(room, a, 'geo:0', true);                  // A 200
  play(room, b, 'sports:0', true);               // B 200
  const r = play(room, a, 'geo:4', true);        // A +600, B 200 -> 0
  assert.equal(room.teams.A.score, 800);
  assert.equal(room.teams.B.score, 0);
  assert.equal(r.bonus, -200);
});

test('a wrong 600 answer triggers no bonus', () => {
  const { room, a } = setup();
  const r = play(room, a, 'geo:4', false);
  assert.equal(r.bonus, 0);
  assert.equal(room.teams.A.score, 0);
});

test('red card blocks the opponent for exactly two turns, once per team', () => {
  const { room, a, b } = setup();
  useRedCard(room, a, 1);
  assert.throws(() => useRedCard(room, a, 1), { code: 'red_card_used' });
  const seq = [];
  for (const id of ['geo:0', 'geo:1', 'geo:2', 'geo:3']) {
    seq.push(room.turn);
    play(room, room.turn === 'A' ? a : b, id, true);
  }
  // A plays 3 in a row (own turn + 2 skipped opponent turns), then B gets the turn.
  assert.deepEqual(seq, ['A', 'A', 'A', 'B']);
});

test('red card must be played before picking and cannot be used out of turn', () => {
  const { room, a, b } = setup();
  assert.throws(() => useRedCard(room, b, 1), { code: 'not_your_turn' });
  pickQuestion(room, a, 'geo:0', 1);
  assert.throws(() => useRedCard(room, a, 1), { code: 'question_active' });
});

test('an expired question counts as wrong and passes the turn', () => {
  const { room, a } = setup({ answerSeconds: 10 });
  pickQuestion(room, a, 'geo:0', 1000);
  assert.equal(tick(room, 5000), false);
  assert.equal(tick(room, 11_001), true);
  assert.equal(room.current, null);
  assert.equal(room.turn, 'B');
  assert.equal(room.board.find((x) => x.id === 'geo:0').result.timedOut, true);
  assert.throws(() => submitAnswer(room, a, 0, 11_002), { code: 'no_active_question' });
});

test('correct answers are never exposed before a question is played', () => {
  const { room, a } = setup();
  const json = JSON.stringify(publicView(room, a, 0));
  assert.ok(!/"a":/.test(json));
  pickQuestion(room, a, 'geo:0', 1);
  const cur = publicView(room, a, 1).current;
  assert.ok(cur.text && cur.options.length === 4);
  assert.equal(cur.a, undefined);
  assert.equal(publicView(room, a, 1).board.find((x) => x.id === 'geo:0').result, null);
});

test('full game: all 36 questions end the game and the winner is declared', () => {
  const { room, a, b } = setup();
  let guard = 0;
  while (room.phase === 'playing' && guard++ < 100) {
    const tok = room.turn === 'A' ? a : b;
    const q = room.board.find((x) => x.state === 'open');
    play(room, tok, q.id, room.turn === 'A'); // A always right, B always wrong
  }
  assert.equal(room.phase, 'finished');
  assert.equal(room.board.filter((x) => x.state === 'taken').length, 36);
  const v = publicView(room, a, 9);
  assert.equal(v.winner, 'A');
  assert.ok(room.teams.A.score > 0 && room.teams.B.score === 0);
});

test('input validation', () => {
  assert.throws(() => createRoom({ bonusMode: 'x' }), { code: 'bad_bonus_mode' });
  assert.throws(() => createRoom({ answerSeconds: 3 }), { code: 'bad_timer' });
  const room = createRoom({ hostName: '<b>x</b>'.repeat(20) }, 0);
  const name = Object.values(room.players)[0].name;
  assert.equal(Object.values(room.players)[0].team, null);
  assert.ok(name.length <= 24 && !/[<>]/.test(name));
  assert.equal(getCategory('geo').questions.length, 6);
});

test('the big-screen host belongs to no team and acts for whichever team is on turn', () => {
  const room = createRoom({ hostName: 'tv' }, 0);
  const host = room.hostToken;
  assert.throws(() => chooseCategories(room, host, ['geo', 'history', 'science'], 0), { code: 'bad_team' });
  chooseCategories(room, host, ['geo', 'history', 'science'], 0, 'A');
  chooseCategories(room, host, ['sports', 'arabic', 'tech'], 0, 'B');
  assert.equal(room.phase, 'playing');
  assert.equal(publicView(room, host, 0).players.length, 0); // host is not listed as a player
  useRedCard(room, host, 1); // acts for team A (on turn)
  assert.equal(room.teams.B.blockedTurns, 2);
  pickQuestion(room, host, 'geo:0', 1);
  assert.equal(room.current.team, 'A');
  const r = submitAnswer(room, host, correctOf(room, 'geo:0'), 1);
  assert.equal(r.correct, true);
  assert.equal(room.teams.A.score, 200);
});

test('picture questions point at real files and expose img only once the question is active', async () => {
  const { existsSync } = await import('node:fs');
  const { CATEGORIES } = await import('../server/questions.js');
  const withImg = CATEGORIES.flatMap((c) => c.questions).filter((x) => x.img);
  assert.equal(withImg.length, 12);
  for (const x of withImg) assert.ok(existsSync(new URL(`../public${x.img}`, import.meta.url)), x.img);
  const room = createRoom({ hostName: 'tv' }, 0);
  const a = join(room, { name: 'a', team: 'A' }, 0);
  const b = join(room, { name: 'b', team: 'B' }, 0);
  chooseCategories(room, a, ['flags', 'landmarks', 'geo'], 0);
  chooseCategories(room, b, ['sports', 'arabic', 'tech'], 0);
  assert.ok(!JSON.stringify(publicView(room, a, 0).board).includes('/img/'));
  pickQuestion(room, a, 'flags:0', 1);
  assert.equal(publicView(room, b, 1).current.img, '/img/flag-japan.svg');
});
