// Pure game engine: no I/O, no timers. All time is passed in so it is fully testable.
import { randomBytes } from 'node:crypto';
import { CATEGORIES, getCategory } from './questions.js';

export const RULES = Object.freeze({
  categoriesPerTeam: 3,
  tiers: [200, 400, 600],
  questionsPerTier: 2, // per category
  bonusPoints: 400,
  redCardBlockedTurns: 2,
  defaultAnswerSeconds: 30,
  maxBasePoints: 14400, // 6 categories x (2*200 + 2*400 + 2*600)
});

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

export function createRoom({ hostName, teamNames = {}, bonusMode = 'add', answerSeconds }, now = Date.now()) {
  if (!['add', 'deduct'].includes(bonusMode)) fail(400, 'bad_bonus_mode', 'bonusMode must be add or deduct');
  const secs = answerSeconds === undefined ? RULES.defaultAnswerSeconds : Number(answerSeconds);
  if (!Number.isInteger(secs) || secs < 10 || secs > 120) fail(400, 'bad_timer', 'answerSeconds must be 10-120');
  const hostToken = newToken();
  const mkTeam = (name) => ({ name, score: 0, categories: [], redCardUsed: false, blockedTurns: 0 });
  return {
    code: newCode(),
    createdAt: now,
    updatedAt: now,
    version: 1,
    phase: 'lobby', // lobby -> picking -> playing -> finished
    config: { bonusMode, answerSeconds: secs },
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
      text: qq.text, options: qq.options, a: qq.a, img: qq.img ?? null,
      state: 'open', result: null,
    }));
  });
  room.phase = 'playing';
  room.turn = 'A';
  room.current = null;
  bump(room, now, { type: 'start' });
}

// Resolve an expired question lazily; call before every read/write.
export function tick(room, now = Date.now()) {
  const c = room.current;
  if (room.phase === 'playing' && c && now > c.deadline) {
    resolve(room, c.team, null, now, true);
    return true;
  }
  return false;
}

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
  room.current = { questionId, team, deadline: now + room.config.answerSeconds * 1000 };
  bump(room, now, { type: 'pick', team, questionId });
}

export function submitAnswer(room, token, choice, now = Date.now()) {
  tick(room, now);
  const p = playerOf(room, token);
  if (room.phase !== 'playing') fail(409, 'wrong_phase', 'Game is not in play');
  const c = room.current;
  if (!c) fail(409, 'no_active_question', 'No active question (it may have timed out)');
  if (actingTeam(p, c.team) !== c.team) fail(403, 'not_your_turn', 'Only the answering team can answer');
  const qq = room.board.find((x) => x.id === c.questionId);
  if (!Number.isInteger(choice) || choice < 0 || choice >= qq.options.length) {
    fail(400, 'bad_choice', 'choice must be a valid option index');
  }
  return resolve(room, c.team, choice, now, false);
}

function resolve(room, team, choice, now, timedOut) {
  const qq = room.board.find((x) => x.id === room.current.questionId);
  const correct = !timedOut && choice === qq.a;
  const rival = other(team);
  let bonus = 0;
  if (correct) {
    room.teams[team].score += qq.points;
    if (qq.points === 600) {
      if (room.config.bonusMode === 'add') {
        room.teams[team].score += RULES.bonusPoints;
        bonus = RULES.bonusPoints;
      } else {
        const before = room.teams[rival].score;
        room.teams[rival].score = Math.max(0, before - RULES.bonusPoints);
        bonus = -(before - room.teams[rival].score);
      }
    }
  }
  qq.state = 'taken';
  qq.result = { team, correct, timedOut, choice, bonus };
  room.current = null;

  // Next turn: alternate, but skip a team that is blocked by a red card.
  let next = rival;
  if (room.teams[next].blockedTurns > 0) {
    room.teams[next].blockedTurns -= 1;
    next = team;
  }
  room.turn = next;

  if (room.board.every((x) => x.state === 'taken')) {
    room.phase = 'finished';
    room.turn = null;
  }
  bump(room, now, { type: 'answer', team, questionId: qq.id, correct, timedOut, bonus });
  return { correct, timedOut, bonus, answer: qq.a };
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

// What a given viewer is allowed to see. Correct answers are never exposed for unplayed questions.
export function publicView(room, token, now = Date.now()) {
  const viewer = token && room.players[token];
  const cur = room.current && room.board.find((x) => x.id === room.current.questionId);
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
      redCardAvailable: !t.redCardUsed, blockedTurns: t.blockedTurns,
    }])),
    players: Object.values(room.players).filter((x) => x.team).map((x) => ({ name: x.name, team: x.team })),
    board: room.board.map((x) => ({
      id: x.id, category: x.category, points: x.points, state: x.state,
      result: x.result ? { ...x.result, answer: x.a } : null,
    })),
    current: cur ? {
      questionId: cur.id, team: room.current.team, deadline: room.current.deadline,
      text: cur.text, options: cur.options, points: cur.points, img: cur.img ?? null,
    } : null,
    winner: room.phase === 'finished'
      ? (room.teams.A.score === room.teams.B.score ? 'tie' : (room.teams.A.score > room.teams.B.score ? 'A' : 'B'))
      : null,
    log: room.log.slice(-30),
  };
}

export { CATEGORIES };
