import { h, api, icon, nf, LETTERS, say, connect, resolvedBetween, outcomeText, toaster } from '/common.js';

const app = document.getElementById('app');
const toast = toaster(document.getElementById('toast'));
const params = new URLSearchParams(location.search);

let session = JSON.parse(sessionStorage.getItem('majlis-pad') || 'null'); // {code, token, team}
let state = null, cats = [], picks = [], lastCurrent = null, reveal = null, revealTimer = null, clockTimer = null, error = '', es = null;

const catName = (id) => cats.find((c) => c.id === id)?.name ?? id;

function enter(next) {
  session = next;
  sessionStorage.setItem('majlis-pad', JSON.stringify(session));
  error = '';
  es?.close();
  es = connect(session.code, session.token, onState);
  es.onerror = () => { if (!state) leave(); };
}
function leave() {
  es?.close(); session = null; state = null; lastCurrent = null;
  sessionStorage.removeItem('majlis-pad'); render();
}

function onState(s) {
  const r = resolvedBetween(lastCurrent, s);
  if (r) {
    reveal = r;
    const o = outcomeText(r);
    toast(o.text);
    if (navigator.vibrate) navigator.vibrate(r.team === session.team && r.result.correct ? [80] : [40, 40, 40]);
    clearTimeout(revealTimer);
    revealTimer = setTimeout(() => { reveal = null; render(); }, 4200);
  }
  lastCurrent = s.current;
  s.recv = Date.now();
  state = s;
  render();
}

const act = (p) => p.catch((e) => { error = say(e); toast(error); render(); });

// ---------------------------------------------------------------- views
function joinForm() {
  const name = h('input', { placeholder: 'اسمك', maxLength: 24, value: localStorage.getItem('majlis-name') || '', autocomplete: 'nickname' });
  const code = h('input', { placeholder: 'كود الغرفة', maxLength: 8, dir: 'ltr', value: (params.get('code') || '').toUpperCase(), autocapitalize: 'characters' });
  const team = h('select', {}, h('option', { value: 'A', selected: params.get('team') !== 'B' }, 'الفريق الأول'), h('option', { value: 'B', selected: params.get('team') === 'B' }, 'الفريق الثاني'));
  const go = () => {
    localStorage.setItem('majlis-name', name.value);
    const c = code.value.trim().toUpperCase();
    act(api(`/api/rooms/${c}/join`, { method: 'POST', body: { name: name.value, team: team.value } })
      .then((r) => enter({ code: c, token: r.token, team: team.value })));
  };
  return h('div', {},
    h('div', { class: 'bar' }, h('b', {}, 'المجلس'), h('span', {}, 'جوالك')),
    h('div', { class: 'pad' }, h('div', { class: 'ticket' },
      h('h2', {}, 'ادخل اللعبة'),
      h('div', { class: 'field' }, h('span', {}, 'اسمك'), name),
      h('div', { class: 'field' }, h('span', {}, 'كود الغرفة'), code),
      h('div', { class: 'field' }, h('span', {}, 'فريقك'), team),
      h('button', { class: 'btn big', onclick: go }, 'ادخل'),
      h('p', { class: 'err' }, error))));
}

function header(s) {
  const me = session.team;
  return [
    h('div', { class: 'hdr' }, h('span', { class: `chip ${me}` }, `فريقك: ${s.teams[me].name}`), h('span', { class: 'muted' }, s.you?.name ?? '')),
    h('div', { class: 'scores' }, ['A', 'B'].map((t) => h('div', { class: `plate ${t}${s.turn === t ? ' on' : ''}` },
      h('span', { class: 'nm' }, s.teams[t].name), h('span', { class: 'sc' }, nf.format(s.teams[t].score)),
      s.teams[t].blockedTurns ? h('small', {}, h('span', { class: 'flag' }, `ممنوع ${s.teams[t].blockedTurns}`)) : null))),
  ];
}

function picking(s) {
  const me = session.team, rival = me === 'A' ? 'B' : 'A';
  const mine = s.teams[me].categories;
  if (mine.length === 3) {
    return h('div', { class: 'panel' }, h('h3', {}, 'فئاتكم جاهزة'),
      h('p', {}, mine.map(catName).join(' · ')),
      h('p', { class: 'muted' }, 'بانتظار الفريق الثاني… شوي ونبدأ.'));
  }
  const toggle = (id) => { picks = picks.includes(id) ? picks.filter((x) => x !== id) : picks.length < 3 ? [...picks, id] : picks; render(); };
  const confirmPick = () => act(api(`/api/rooms/${s.code}/categories`, { method: 'POST', token: session.token, body: { categories: picks } }).then((r) => { picks = []; onState(r.state); }));
  return h('div', { class: 'panel' }, h('h3', {}, 'اختاروا ٣ فئات لفريقكم'),
    h('div', { class: 'shelf' }, cats.map((c) => {
      const lost = s.teams[rival].categories.includes(c.id);
      return h('button', { class: `cat${picks.includes(c.id) ? ` pick ${me}` : ''}`, disabled: lost, onclick: () => toggle(c.id) }, icon(c.id), c.name);
    })),
    h('p', {}, h('button', { class: 'btn red', disabled: picks.length !== 3, onclick: confirmPick }, `ثبّت (${picks.length}/٣)`)),
    h('p', { class: 'err' }, error));
}

function question(s) {
  clearInterval(clockTimer);
  const c = s.current, mine = c.team === session.team;
  const clock = h('div', { class: 'clock' }, h('i'));
  const total = s.config.answerSeconds * 1000;
  const tick = () => {
    const left = c.deadline - (s.serverTime + (Date.now() - s.recv));
    clock.firstChild.style.transform = `scaleX(${Math.max(0, Math.min(1, left / total))})`;
    clock.classList.toggle('low', left < 8000);
  };
  tick(); clockTimer = setInterval(tick, 100);
  const answer = (i) => act(api(`/api/rooms/${s.code}/answer`, { method: 'POST', token: session.token, body: { choice: i } }));
  return h('div', { class: 'stage' },
    h('div', { class: 'meta' }, h('span', { class: 'who' }, icon(c.questionId.split(':')[0]), mine ? 'جاوبوا!' : `${s.teams[c.team].name} يجاوبون`), h('span', { class: 'pts' }, nf.format(c.points))),
    h('div', { class: 'q' }, c.text), c.img ? h('img', { class: 'qimg', src: c.img, alt: 'صورة السؤال' }) : null, clock,
    h('div', { class: 'opts' }, c.options.map((o, i) => h('button', { class: 'opt', disabled: !mine, onclick: (e) => { e.currentTarget.disabled = true; answer(i); } }, h('span', { class: 'ltr' }, LETTERS[i]), o))));
}

function myTurnBoard(s) {
  const cols = [...s.teams.A.categories, ...s.teams.B.categories];
  const pick = (id) => act(api(`/api/rooms/${s.code}/pick`, { method: 'POST', token: session.token, body: { questionId: id } }));
  const me = s.teams[session.team], rival = s.teams[session.team === 'A' ? 'B' : 'A'];
  const canRed = me.redCardAvailable && rival.blockedTurns === 0;
  const red = () => act(api(`/api/rooms/${s.code}/redcard`, { method: 'POST', token: session.token }).then(() => toast('الكرت الأحمر! المنافس يخسر دورين')));
  return h('div', { class: 'panel' }, h('h3', {}, 'دوركم! اختاروا سؤالاً'),
    h('div', { class: 'mini board' },
      cols.map((id, i) => h('div', { class: `bh ${i < 3 ? 'A' : 'B'}` }, icon(id), catName(id))),
      [0, 1, 2, 3, 4, 5].flatMap((row) => cols.map((id) => {
        const q = s.board.find((x) => x.id === `${id}:${row}`);
        if (q.state !== 'open') return h('button', { class: `cell taken ${q.result?.correct ? 'ok' : 'no'}`, disabled: true }, q.result ? (q.result.correct ? '✓' : '✗') : '…');
        return h('button', { class: 'cell', onclick: () => pick(q.id) }, nf.format(q.points));
      }))),
    h('p', {}, h('button', { class: 'btn red', disabled: !canRed, onclick: red }, me.redCardAvailable ? 'الكرت الأحمر' : 'الكرت مستخدم')));
}

function playing(s) {
  if (s.current) return question(s);
  clearInterval(clockTimer);
  const myTurn = s.turn === session.team;
  const note = reveal ? h('div', { class: 'panel' }, h('h3', {}, outcomeText(reveal).text)) : null;
  return h('div', {}, note,
    myTurn ? myTurnBoard(s) : h('div', { class: 'panel' }, h('h3', {}, `دور ${s.teams[s.turn].name}`), h('p', { class: 'muted' }, 'استعدوا… الدور جاي عليكم.')));
}

function finished(s) {
  const w = s.winner;
  return h('div', { class: 'winner' }, h('h2', {}, w === 'tie' ? 'تعادل!' : w === session.team ? 'فزتوا!' : `فاز ${s.teams[w].name}`),
    h('p', {}, h('button', { class: 'btn dark', onclick: leave }, 'جولة جديدة')));
}

function render() {
  clearInterval(clockTimer);
  if (!session || !state) { app.replaceChildren(joinForm()); return; }
  const s = state;
  const body = s.phase === 'finished' ? finished(s) : s.phase === 'playing' ? playing(s) : picking(s);
  app.replaceChildren(h('div', { class: 'bar' }, h('b', {}, 'المجلس'), h('span', { class: 'code' }, s.code)), h('div', { class: 'pad' }, ...header(s), body));
}

// ---------------------------------------------------------------- boot
api('/api/categories').then((c) => {
  cats = c;
  const wanted = (params.get('code') || '').toUpperCase();
  if (session && (!wanted || wanted === session.code)) enter(session); else { session = null; render(); }
});
