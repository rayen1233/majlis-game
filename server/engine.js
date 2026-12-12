// Pure game engine: no I/O, no timers. All time is passed in so it is fully testable.
import { randomBytes } from 'node:crypto';
import { CATEGORIES, getCategory, DIGIT_QUESTIONS } from './questions.js';

export const RULES = Object.freeze({
  categoriesPerTeam: 3,
  tiers: [200, 400, 600],
  questionsPerTier: 2, // per category
  bonusPoints: 400,
  redCardBlockedTurns: 2,
  defaultAnswerSeconds: 30,
  maxBasePoints: 14400, // 6 categories x (2*200 + 2*400 + 2*600)
  predictionPoints: 100, // waiting team guesses right/wrong
  bidSeconds: 15,
  hintSteps: 5, // hint ladder: 5 hints, payout falls 100% -> 20%
  timeCardSeconds: 30,
  streakForCard: 3,
  trapsPerTeam: 2,
  monsterHp: 1000, monsterRounds: 8, monsterBonus: 500, monsterSteal: 100,
  escapeSeconds: 150, escapeCooldownMs: 8000, escapeBonus: 1000,
  trapBonus: 100,
});

export const CARDS = ['double', 'shield', 'remove2', 'steal', 'time', 'swap'];
let random = Math.random;
export const _setRandom = (f) => { random = f; }; // tests only

export class GameError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const fail = (status, code, message) => { throw new GameError(status, code, message); };

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function newCode() {
  const bytes = randomBytes(5);
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}
export const newToken = () => randomBytes(16).toString('hex');

const other = (t) => (t === 'A' ? 'B' : 'A');
const cleanName = (s, fallback) => {
  const v = String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 24);
  return v || fallback;
};

export function createRoom({ hostName, teamNames = {}, bonusMode = 'add', answerSeconds, auction = false, predictions = true, cards = true, traps = true, finale = 'none' }, now = Date.now()) {
  if (!['none', 'monster', 'escape', 'random'].includes(finale)) fail(400, 'bad_finale', 'finale must be none, monster, escape or random');
  if (!['add', 'deduct'].includes(bonusMode)) fail(400, 'bad_bonus_mode', 'bonusMode must be add or deduct');
  const secs = answerSeconds === undefined ? RULES.defaultAnswerSeconds : Number(answerSeconds);
  if (!Number.isInteger(secs) || secs < 10 || secs > 120) fail(400, 'bad_timer', 'answerSeconds must be 10-120');
  const hostToken = newToken();
  const mkTeam = (name) => ({ name, score: 0, categories: [], redCardUsed: false, blockedTurns: 0, cards: [], streak: 0 });
  return {
    code: newCode(),
    createdAt: now,
    updatedAt: now,
    version: 1,
    phase: 'lobby', // lobby -> picking -> playing -> finished
    config: { bonusMode, answerSeconds: secs, auction: !!auction, predictions: predictions !== false, cards: cards !== false, traps: traps !== false, finale },
    finale: null,
    traps: [],
    teams: {
      A: mkTeam(cleanName(teamNames.A, 'الفريق الأول')),
      B: mkTeam(cleanName(teamNames.B, 'الفريق الثاني')),
    },
    // The host is the big-screen "display": it belongs to no team and acts for whichever team is on turn.
    players: { [hostToken]: { name: cleanName(hostName, 'الشاشة'), team: null, isHost: true } },
    board: [],
    turn: null,
    current: null,
    log: [],
    hostToken,
  };
}

function bump(room, now, entry) {
  room.version += 1;
  room.updatedAt = now;
  if (entry) {
    room.log.push({ t: now, ...entry });
    if (room.log.length > 200) room.log.shift();
  }
}

export function playerOf(room, token) {
  const p = token && room.players[token];
  if (!p) fail(401, 'unauthorized', 'Unknown player token');
  return p;
}

export function join(room, { name, team }, now = Date.now()) {
  if (room.phase === 'finished') fail(409, 'finished', 'Game already finished');
  if (!['A', 'B'].includes(team)) fail(400, 'bad_team', 'team must be A or B');
  if (Object.keys(room.players).length >= 20) fail(409, 'room_full', 'Room is full (20 players)');
  const token = newToken();
  room.players[token] = { name: cleanName(name, 'لاعب'), team, isHost: false };
  if (room.phase === 'lobby') room.phase = 'picking';
  bump(room, now, { type: 'join', team, name: room.players[token].name });
  return token;
}

// Team a caller acts for: phones are bound to a team; the display acts for `fallback`.
function actingTeam(p, fallback) {
  const t = p.team ?? fallback;
  if (!['A', 'B'].includes(t)) fail(400, 'bad_team', 'team must be A or B');
  return t;
}

export function chooseCategories(room, token, categories, now = Date.now(), teamArg) {
  const p = playerOf(room, token);
  const team = actingTeam(p, teamArg);
  if (room.phase === 'lobby') {
    // Host may pick before an opponent joins; moving to "picking" keeps the flow simple.
    room.phase = 'picking';
  }
  if (room.phase !== 'picking') fail(409, 'wrong_phase', 'Categories can only be chosen before the game starts');
  if (!Array.isArray(categories) || categories.length !== RULES.categoriesPerTeam) {
    fail(400, 'bad_categories', `Choose exactly ${RULES.categoriesPerTeam} categories`);
  }
  if (new Set(categories).size !== categories.length) fail(400, 'dup_categories', 'Duplicate categories');
  for (const id of categories) if (!getCategory(id)) fail(400, 'unknown_category', `Unknown category: ${id}`);
  const rival = room.teams[other(team)];
  const clash = categories.find((c) => rival.categories.includes(c));
  if (clash) fail(409, 'category_taken', `Category already chosen by the other team: ${clash}`);
  room.teams[team].categories = [...categories];
  bump(room, now, { type: 'categories', team });
  if (room.teams.A.categories.length === 3 && room.teams.B.categories.length === 3) startGame(room, now);
}

function startGame(room, now) {
  const ids = [...room.teams.A.categories, ...room.teams.B.categories];
  room.board = ids.flatMap((cid) => {
    const cat = getCategory(cid);
    return cat.questions.map((qq, i) => ({
      id: `${cid}:${i}`, category: cid, points: qq.points,
      text: qq.text, options: qq.options, a: qq.a, img: qq.img ?? null, hints: qq.hints ?? null,
      state: 'open', result: null,
    }));
  });
  room.phase = 'playing';
  room.turn = 'A';
  room.current = null;
  bump(room, now, { type: 'start' });
}

// Fill in fields added after a room was created (rooms are persisted across restarts).
function normalize(room) {
  room.config.auction ??= false; room.config.predictions ??= true; room.config.cards ??= true; room.config.traps ??= false; room.config.finale ??= 'none'; room.finale ??= null; room.traps ??= [];
  for (const t of Object.values(room.teams)) { t.cards ??= []; t.streak ??= 0; }
  for (const b of room.board) b.hints ??= null;
  const c = room.current;
  if (c) {
    c.status ??= 'answering'; c.predictions ??= {}; c.removed ??= []; c.bids ??= { A: null, B: null };
    c.bid ??= 0; c.doubled ??= false; c.steal ??= false; c.pickedBy ??= c.team; c.startedAt ??= c.deadline - room.config.answerSeconds * 1000;
  }
}

// Resolve expired timers lazily; call before every read/write.
export function tick(room, now = Date.now()) {
  normalize(room);
  if (room.phase === 'finale') return finaleTick(room, now);
  const c = room.current;
  if (room.phase !== 'playing' || !c || now <= c.deadline) return false;
  if (c.status === 'bidding') startAnswering(room, now);
  else resolve(room, null, now, true);
  return true;
}

const questionOf = (room) => room.board.find((x) => x.id === room.current.questionId);

export function pickQuestion(room, token, questionId, now = Date.now()) {
  tick(room, now);
  const p = playerOf(room, token);
  if (room.phase !== 'playing') fail(409, 'wrong_phase', 'Game is not in play');
  const team = actingTeam(p, room.turn);
  if (team !== room.turn) fail(403, 'not_your_turn', 'It is not your team\'s turn');
  if (room.current) fail(409, 'question_active', 'A question is already active');
  const qq = room.board.find((x) => x.id === questionId);
  if (!qq) fail(404, 'unknown_question', 'No such question');
  if (qq.state !== 'open') fail(409, 'already_taken', 'Question already played');
  qq.state = 'active';
  const auction = room.config.auction && qq.points === 600 && !qq.hints;
  room.current = {
    questionId, team, pickedBy: team, status: auction ? 'bidding' : 'answering',
    startedAt: now, deadline: now + (auction ? RULES.bidSeconds : room.config.answerSeconds) * 1000,
    bids: { A: null, B: null }, bid: 0, steal: false, doubled: false, removed: [], predictions: {},
  };
  bump(room, now, { type: 'pick', team, questionId, auction });
}

// ---- secret auction: both teams bid before the question text is revealed
export function placeBid(room, token, amount, now = Date.now(), teamArg) {
  tick(room, now);
  const p = playerOf(room, token);
  const c = room.current;
  if (room.phase !== 'playing' || !c || c.status !== 'bidding') fail(409, 'not_bidding', 'No auction is open');
  const team = actingTeam(p, teamArg);
  if (!Number.isInteger(amount) || amount < 0 || amount > room.teams[team].score) {
    fail(400, 'bad_bid', 'Bid must be a whole number from 0 up to your score');
  }
  c.bids[team] = amount;
  bump(room, now, { type: 'bid', team });
  if (c.bids.A !== null && c.bids.B !== null) startAnswering(room, now);
}

function startAnswering(room, now) {
  const c = room.current;
  const a = c.bids.A ?? 0, b = c.bids.B ?? 0;
  const winner = a === b ? c.pickedBy : (a > b ? 'A' : 'B');
  c.bids = { A: a, B: b };
  c.team = winner; c.bid = c.bids[winner]; c.status = 'answering';
  c.startedAt = now; c.deadline = now + room.config.answerSeconds * 1000;
  bump(room, now, { type: 'auction_won', team: winner, bid: c.bid });
}

// ---- hint ladder: hints open up over time; payout shrinks with every hint
function hintsShown(room, now) {
  const qq = questionOf(room), c = room.current;
  if (!qq.hints) return 0;
  const step = (room.config.answerSeconds * 1000) / RULES.hintSteps;
  return Math.min(qq.hints.length, 1 + Math.floor(Math.max(0, now - c.startedAt) / step));
}

export function submitAnswer(room, token, choice, now = Date.now()) {
  tick(room, now);
  const p = playerOf(room, token);
  if (room.phase !== 'playing') fail(409, 'wrong_phase', 'Game is not in play');
  const c = room.current;
  if (!c || c.status !== 'answering') fail(409, 'no_active_question', 'No active question (it may have timed out)');
  if (actingTeam(p, c.team) !== c.team) fail(403, 'not_your_turn', 'Only the answering team can answer');
  const qq = questionOf(room);
  if (!Number.isInteger(choice) || choice < 0 || choice >= qq.options.length || c.removed.includes(choice)) {
    fail(400, 'bad_choice', 'choice must be a valid option index');
  }
  return resolve(room, choice, now, false);
}

function lose(room, team, amount) {
  // A shield absorbs one loss event completely.
  if (amount <= 0) return 0;
  const t = room.teams[team];
  const i = t.cards.indexOf('shield');
  if (i >= 0) { t.cards.splice(i, 1); return 0; }
  const taken = Math.min(t.score, amount);
  t.score -= taken;
  return taken;
}

function grantCard(room, team) {
  if (!room.config.cards) return null;
  const card = CARDS[Math.floor(random() * CARDS.length)];
  room.teams[team].cards.push(card);
  return card;
}

function resolve(room, choice, now, timedOut) {
  const c = room.current;
  const qq = questionOf(room);
  const team = c.team, rival = other(team), t = room.teams[team];
  const correct = !timedOut && choice === qq.a;

  let base = c.steal ? Math.floor(qq.points / 2) : qq.points;
  if (qq.hints) base = Math.round(base * (RULES.hintSteps + 1 - hintsShown(room, now)) / RULES.hintSteps);
  const mult = c.doubled ? 2 : 1;

  let bonus = 0, delta = 0, lost = 0, card = null;
  if (correct) {
    delta = base * mult + c.bid;
    t.score += delta;
    if (qq.points === 600 && !c.steal) {
      if (room.config.bonusMode === 'add') { t.score += RULES.bonusPoints; bonus = RULES.bonusPoints; delta += bonus; }
      else { bonus = -lose(room, rival, RULES.bonusPoints); }
    }
    t.streak += 1;
    if (t.streak >= RULES.streakForCard) { card = grantCard(room, team); t.streak = 0; }
  } else {
    lost = lose(room, team, c.bid + (c.doubled ? base * 2 : 0));
    delta = lost ? -lost : 0;
    t.streak = 0;
    // A lost auction question is offered to the other team at half value.
    if (room.config.auction && qq.points === 600 && !qq.hints && !c.steal) {
      room.current = { ...c, team: rival, steal: true, bid: 0, doubled: false, removed: [], predictions: {},
        startedAt: now, deadline: now + room.config.answerSeconds * 1000 };
      bump(room, now, { type: 'passed', from: team, to: rival, lost });
      return { correct: false, timedOut, bonus: 0, passed: true, lost };
    }
  }

  // Waiting team's prediction ("will they get it right?").
  let prediction = null;
  if (room.config.predictions) {
    const votes = Object.entries(c.predictions).filter(([tok]) => room.players[tok]?.team === rival).map(([, v]) => v);
    const yes = votes.filter(Boolean).length, no = votes.length - yes;
    if (votes.length && yes !== no) {
      const ok = (yes > no) === correct;
      if (ok) room.teams[rival].score += RULES.predictionPoints;
      prediction = { team: rival, correct: ok, points: ok ? RULES.predictionPoints : 0 };
    }
  }

  // A trap set by the rival on this cell: a miss costs double the cell value, a hit earns a dodge bonus.
  let trap = null;
  const ti = room.traps.findIndex((x) => x.cell === qq.id);
  if (ti >= 0) {
    const tr = room.traps.splice(ti, 1)[0];
    if (tr.owner !== team) {
      if (correct) { t.score += RULES.trapBonus; delta += RULES.trapBonus; trap = { owner: tr.owner, hit: false, points: RULES.trapBonus }; }
      else { const l = lose(room, team, qq.points * 2); delta -= l; trap = { owner: tr.owner, hit: true, points: l ? -l : 0 }; }
    }
  }

  qq.state = 'taken';
  qq.result = { team, correct, timedOut, choice, bonus, delta, bid: c.bid, steal: c.steal, doubled: c.doubled, prediction, card, trap };
  room.current = null;

  // Next turn alternates from whoever picked; a red-carded team is skipped.
  const picker = c.pickedBy;
  let next = other(picker);
  if (room.teams[next].blockedTurns > 0) {
    room.teams[next].blockedTurns -= 1;
    next = picker;
  }
  room.turn = next;

  if (room.board.every((x) => x.state === 'taken')) {
    room.turn = null;
    if (room.config.finale !== 'none') startFinale(room, now); else room.phase = 'finished';
  }
  bump(room, now, { type: 'answer', team, questionId: qq.id, correct, timedOut, bonus, delta });
  return { correct, timedOut, bonus, answer: qq.a, delta, prediction, card, trap };
}

// ---- traps: hide a mine under an open cell on your own turn
export function setTrap(room, token, questionId, now = Date.now(), teamArg) {
  tick(room, now);
  const p = playerOf(room, token);
  if (!room.config.traps) fail(409, 'disabled', 'Traps are off in this room');
  if (room.phase !== 'playing' || room.current) fail(409, 'bad_timing', 'Set traps on your own turn, before picking a question');
  const team = actingTeam(p, teamArg ?? room.turn);
  if (team !== room.turn) fail(403, 'not_your_turn', 'It is not your team\'s turn');
  const qq = room.board.find((x) => x.id === questionId);
  if (!qq || qq.state !== 'open') fail(409, 'bad_cell', 'Pick an open cell');
  if (room.traps.some((x) => x.cell === questionId)) fail(409, 'already_trapped', 'That cell already has a trap');
  if (room.traps.filter((x) => x.owner === team).length >= RULES.trapsPerTeam) fail(409, 'no_traps_left', 'No traps left');
  room.traps.push({ cell: questionId, owner: team });
  bump(room, now, { type: 'trap', team });
}

// ---- spectator prediction: the team that is NOT answering guesses right/wrong
export function predict(room, token, guess, now = Date.now()) {
  tick(room, now);
  const p = playerOf(room, token);
  const c = room.current;
  if (!room.config.predictions) fail(409, 'disabled', 'Predictions are off in this room');
  if (room.phase !== 'playing' || !c || c.status !== 'answering') fail(409, 'no_active_question', 'Nothing to predict right now');
  if (!p.team || p.team === c.team) fail(403, 'not_waiting', 'Only the waiting team predicts');
  if (typeof guess !== 'boolean') fail(400, 'bad_guess', 'guess must be true or false');
  c.predictions[token] = guess;
  bump(room, now, { type: 'predict', team: p.team });
}

// ---- power cards
export function playCard(room, token, card, now = Date.now(), teamArg) {
  tick(room, now);
  const p = playerOf(room, token);
  if (!room.config.cards) fail(409, 'disabled', 'Cards are off in this room');
  if (room.phase !== 'playing') fail(409, 'wrong_phase', 'Game is not in play');
  if (!CARDS.includes(card)) fail(400, 'bad_card', 'Unknown card');
  if (card === 'shield') fail(409, 'shield_automatic', 'The shield is used automatically when you would lose points');
  const c = room.current;
  const fallback = card === 'steal' && c ? other(c.team) : (c?.team ?? room.turn);
  const team = actingTeam(p, teamArg ?? fallback);
  const t = room.teams[team];
  if (!t.cards.includes(card)) fail(409, 'no_such_card', 'Your team does not hold this card');
  const answering = c && c.status === 'answering';

  if (card === 'swap') {
    if (c || team !== room.turn) fail(409, 'bad_timing', 'Swap scores on your own turn, before picking a question');
    const r = room.teams[other(team)];
    [t.score, r.score] = [r.score, t.score];
  } else if (card === 'steal') {
    if (!answering || c.team === team || c.stolen) fail(409, 'bad_timing', 'Steal an active question from the other team');
    c.team = team; c.stolen = true; c.predictions = {}; c.doubled = false; c.removed = [];
    c.deadline = now + room.config.answerSeconds * 1000;
  } else {
    if (!answering || c.team !== team) fail(409, 'bad_timing', 'Play this card on your own active question');
    if (card === 'double') { if (c.doubled) fail(409, 'already_played', 'Already doubled'); c.doubled = true; }
    if (card === 'time') c.deadline += RULES.timeCardSeconds * 1000;
    if (card === 'remove2') {
      if (c.removed.length) fail(409, 'already_played', 'Already used');
      const qq = questionOf(room);
      const wrong = qq.options.map((_, i) => i).filter((i) => i !== qq.a).sort(() => random() - 0.5);
      c.removed = wrong.slice(0, 2);
    }
  }
  t.cards.splice(t.cards.indexOf(card), 1);
  bump(room, now, { type: 'card', team, card });
}

export function useRedCard(room, token, now = Date.now()) {
  tick(room, now);
  const p = playerOf(room, token);
  if (room.phase !== 'playing') fail(409, 'wrong_phase', 'Game is not in play');
  const team = actingTeam(p, room.turn);
  if (team !== room.turn) fail(403, 'not_your_turn', 'It is not your team\'s turn');
  if (room.current) fail(409, 'question_active', 'Play the red card before picking a question');
  const me = room.teams[team];
  const rival = room.teams[other(team)];
  if (me.redCardUsed) fail(409, 'red_card_used', 'Red card already used');
  if (rival.blockedTurns > 0) fail(409, 'already_blocked', 'Opponent is already blocked');
  me.redCardUsed = true;
  rival.blockedTurns = RULES.redCardBlockedTurns;
  bump(room, now, { type: 'red_card', team });
}


// ============================================================ finale: monster / escape room
const shuffle = (arr) => arr.map((x) => [random(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);

function startFinale(room, now) {
  const kind = room.config.finale === 'random' ? (random() < 0.5 ? 'monster' : 'escape') : room.config.finale;
  room.phase = 'finale';
  if (kind === 'monster') {
    const used = new Set(room.board.map((b) => b.category));
    const pool = shuffle(CATEGORIES.filter((c) => !used.has(c.id) && c.id !== 'ladder').flatMap((c) => c.questions.filter((x) => !x.img && !x.hints)));
    const qs = pool.slice(0, RULES.monsterRounds).map((x) => ({ text: x.text, options: x.options, a: x.a, points: x.points }));
    room.finale = { type: 'monster', hp: RULES.monsterHp, maxHp: RULES.monsterHp, round: 0, qs, current: null, events: [], killedBy: null, won: false };
    monsterRound(room, now);
  } else {
    const picked = shuffle(DIGIT_QUESTIONS).slice(0, 4);
    room.finale = {
      type: 'escape', qs: picked.map((x) => ({ text: x.text, options: x.options, a: x.a })),
      digits: picked.map((x) => x.options[x.a]), progress: { A: 0, B: 0 }, cooldownUntil: { A: 0, B: 0 },
      deadline: now + RULES.escapeSeconds * 1000, opened: null,
    };
  }
  bump(room, now, { type: 'finale', kind });
}

function finishGame(room, now) {
  room.phase = 'finished'; room.turn = null; room.current = null;
  bump(room, now, { type: 'finished' });
}

function monsterRound(room, now) {
  const f = room.finale;
  if (f.round >= f.qs.length) { f.over = true; finishGame(room, now); return; }
  f.current = { idx: f.round, deadline: now + room.config.answerSeconds * 1000, answered: { A: false, B: false } };
}

function monsterHit(room, team, correct, now) {
  const f = room.finale, q = f.qs[f.current.idx];
  if (correct) {
    const dmg = q.points / 2;
    f.hp = Math.max(0, f.hp - dmg);
    f.events.push({ team, correct: true, amount: dmg });
    if (f.hp === 0) {
      f.won = true; f.killedBy = team;
      for (const t of Object.values(room.teams)) t.score += RULES.monsterBonus;
      room.teams[team].score += RULES.monsterBonus; // the killing blow earns a second bonus
      f.current = null; finishGame(room, now);
      return true;
    }
  } else {
    const stolen = lose(room, team, RULES.monsterSteal);
    f.hp = Math.min(f.maxHp, f.hp + stolen);
    f.events.push({ team, correct: false, amount: stolen });
  }
  if (f.events.length > 12) f.events.shift();
  return false;
}

function monsterAdvanceIfDone(room, now) {
  const f = room.finale;
  if (f.current && f.current.answered.A && f.current.answered.B) { f.round += 1; monsterRound(room, now); }
}

function finaleTick(room, now) {
  const f = room.finale;
  if (!f) return false;
  if (f.type === 'escape') {
    if (!f.opened && now > f.deadline) { finishGame(room, now); return true; }
    return false;
  }
  if (f.current && now > f.current.deadline) {
    for (const t of ['A', 'B']) {
      if (!f.current.answered[t]) { f.current.answered[t] = true; if (monsterHit(room, t, false, now)) return true; }
    }
    f.round += 1; monsterRound(room, now);
    bump(room, now, { type: 'monster_round' });
    return true;
  }
  return false;
}

export function finaleAnswer(room, token, choice, now = Date.now(), teamArg) {
  tick(room, now);
  const p = playerOf(room, token);
  if (room.phase !== 'finale') fail(409, 'wrong_phase', 'No finale is running');
  const team = actingTeam(p, teamArg);
  const f = room.finale;
  if (f.type === 'monster') {
    if (!f.current) fail(409, 'no_active_question', 'No monster question right now');
    if (f.current.answered[team]) fail(409, 'already_answered', 'Your team already answered this round');
    const q = f.qs[f.current.idx];
    if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) fail(400, 'bad_choice', 'choice must be a valid option index');
    f.current.answered[team] = true;
    const correct = choice === q.a;
    const killed = monsterHit(room, team, correct, now);
    if (!killed) monsterAdvanceIfDone(room, now);
    bump(room, now, { type: 'monster_hit', team, correct });
    return { correct, hp: f.hp, killed };
  }
  // escape room
  if (f.opened) fail(409, 'already_open', 'The box is already open');
  if (now < f.cooldownUntil[team]) fail(409, 'cooldown', 'Your team is locked out for a few seconds');
  const q = f.qs[f.progress[team]];
  if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) fail(400, 'bad_choice', 'choice must be a valid option index');
  const correct = choice === q.a;
  if (correct) {
    f.progress[team] += 1;
    if (f.progress[team] >= f.qs.length) { f.opened = team; room.teams[team].score += RULES.escapeBonus; finishGame(room, now); }
  } else {
    f.cooldownUntil[team] = now + RULES.escapeCooldownMs;
  }
  bump(room, now, { type: 'escape_answer', team, correct });
  return { correct, progress: f.progress[team], opened: f.opened === team };
}

function finaleView(room, viewer, now) {
  const f = room.finale;
  if (!f) return null;
  if (f.type === 'monster') {
    const cur = f.current ? f.qs[f.current.idx] : null;
    return {
      type: 'monster', hp: f.hp, maxHp: f.maxHp, round: f.round, rounds: f.qs.length, won: f.won, killedBy: f.killedBy,
      deadline: f.current?.deadline ?? null, answered: f.current?.answered ?? { A: false, B: false },
      question: cur ? { text: cur.text, options: cur.options, points: cur.points } : null, events: f.events.slice(-6),
    };
  }
  const myT = viewer?.team;
  const mine = myT && f.progress[myT] < f.qs.length && !f.opened ? f.qs[f.progress[myT]] : null;
  return {
    type: 'escape', deadline: f.deadline, progress: f.progress, opened: f.opened, cooldownUntil: f.cooldownUntil,
    total: f.qs.length, revealed: { A: f.digits.slice(0, f.progress.A), B: f.digits.slice(0, f.progress.B) },
    code: f.opened ? f.digits : null,
    question: mine ? { text: mine.text, options: mine.options } : null,
  };
}

// What a given viewer is allowed to see. Correct answers are never exposed for unplayed questions.
export function publicView(room, token, now = Date.now()) {
  normalize(room);
  const viewer = token && room.players[token];
  const rc = room.current;
  const cur = rc && room.board.find((x) => x.id === rc.questionId);
  return {
    code: room.code,
    version: room.version,
    phase: room.phase,
    config: room.config,
    you: viewer ? { name: viewer.name, team: viewer.team, isHost: viewer.isHost } : null,
    turn: room.turn,
    serverTime: now,
    teams: Object.fromEntries(Object.entries(room.teams).map(([k, t]) => [k, {
      name: t.name, score: t.score, categories: t.categories,
      redCardAvailable: !t.redCardUsed, blockedTurns: t.blockedTurns, cards: t.cards, streak: t.streak,
      trapsLeft: RULES.trapsPerTeam - room.traps.filter((x) => x.owner === k).length,
    }])),
    finale: finaleView(room, viewer, now),
    myTraps: viewer?.team ? room.traps.filter((x) => x.owner === viewer.team).map((x) => x.cell) : [],
    players: Object.values(room.players).filter((x) => x.team).map((x) => ({ name: x.name, team: x.team })),
    board: room.board.map((x) => ({
      id: x.id, category: x.category, points: x.points, state: x.state,
      result: x.result ? { ...x.result, answer: x.a } : null,
    })),
    current: cur ? currentView(room, rc, cur, token, now) : null,
    winner: room.phase === 'finished'
      ? (room.teams.A.score === room.teams.B.score ? 'tie' : (room.teams.A.score > room.teams.B.score ? 'A' : 'B'))
      : null,
    log: room.log.slice(-30),
  };
}

// Question content stays hidden while bidding; hints are revealed one at a time.
function currentView(room, c, q, token, now) {
  const base = {
    questionId: q.id, team: c.team, pickedBy: c.pickedBy, status: c.status, deadline: c.deadline,
    points: c.steal ? Math.floor(q.points / 2) : q.points, steal: c.steal,
  };
  if (c.status === 'bidding') {
    return { ...base, bidsIn: { A: c.bids.A !== null, B: c.bids.B !== null }, text: null, options: null, img: null };
  }
  const shown = q.hints ? hintsShown(room, now) : 0;
  const mine = token ? c.predictions[token] : undefined;
  return {
    ...base, text: q.text, options: q.options, img: q.img ?? null,
    nextHintAt: q.hints && shown < q.hints.length ? c.startedAt + ((room.config.answerSeconds * 1000) / RULES.hintSteps) * shown : null,
    bid: c.bid, doubled: c.doubled, removed: c.removed, stolen: !!c.stolen,
    hints: q.hints ? q.hints.slice(0, shown) : null, hintsTotal: q.hints?.length ?? 0,
    prize: q.hints ? Math.round(base.points * (RULES.hintSteps + 1 - shown) / RULES.hintSteps) : base.points,
    yourPrediction: typeof mine === 'boolean' ? mine : null,
  };
}

export { CATEGORIES };
