import { h, api, icon, nf, LETTERS, say, connect, resolvedBetween, outcomeText, qrSvg } from '/common.js';

const app = document.getElementById('app');
let session = JSON.parse(localStorage.getItem('majlis-host') || 'null'); // {code, token}
let state = null, cats = [], info = { lanUrls: [], publicUrl: null };
let activeTeam = 'A', picks = { A: [], B: [] };
let lastCurrent = null, reveal = null, revealTimer = null, clockTimer = null, screenAnswer = false, error = '';
let es = null;

const catName = (id) => cats.find((c) => c.id === id)?.name ?? id;

function baseUrl() {
  if (info.publicUrl) return info.publicUrl.replace(/\/$/, '');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  return local && info.lanUrls[0] ? info.lanUrls[0] : location.origin;
}
const joinUrl = (team) => `${baseUrl()}/join.html?code=${session.code}&team=${team}`;

function enter(code, token) {
  session = { code, token };
  localStorage.setItem('majlis-host', JSON.stringify(session));
  error = '';
  es?.close();
  es = connect(code, token, onState);
  es.onerror = () => { if (!state) leave(); }; // room vanished (server restart / expiry)
}

function leave() {
  es?.close(); session = null; state = null; lastCurrent = null; reveal = null;
  localStorage.removeItem('majlis-host');
  render();
}

function onState(s) {
  const r = resolvedBetween(lastCurrent, s);
  if (r) {
    reveal = r;
    clearTimeout(revealTimer);
    revealTimer = setTimeout(() => { reveal = null; render(); }, 4200);
  }
  lastCurrent = s.current;
  s.recv = Date.now();
  state = s;
  render();
}

const act = (p) => p.catch((e) => { error = say(e); render(); });

// ---------------------------------------------------------------- views
function setup() {
  const tA = h('input', { placeholder: 'الفريق الأول', maxLength: 24 });
  const tB = h('input', { placeholder: 'الفريق الثاني', maxLength: 24 });
  const bonus = h('select', {},
    h('option', { value: 'add' }, 'مكافأة +٤٠٠ للفريق'), h('option', { value: 'deduct' }, 'خصم ٤٠٠ من المنافس'));
  const secs = h('select', {}, ...[20, 30, 45, 60].map((n) => h('option', { value: n, selected: n === 30 }, `${n} ثانية`)));
  const go = () => act(api('/api/rooms', { method: 'POST', body: {
    hostName: 'الشاشة', teamNames: { A: tA.value, B: tB.value }, bonusMode: bonus.value, answerSeconds: Number(secs.value),
  } }).then((r) => enter(r.code, r.token)));
  return h('div', {},
    topBar(),
    h('main', { class: 'wrap' },
      h('div', { class: 'ticket' },
        h('h2', {}, 'جولة جديدة'),
        h('div', { class: 'field' }, h('span', {}, 'اسم الفريق الأول'), tA),
        h('div', { class: 'field' }, h('span', {}, 'اسم الفريق الثاني'), tB),
        h('div', { class: 'field' }, h('span', {}, 'قاعدة الـ٤٠٠ (بعد سؤال الـ٦٠٠)'), bonus),
        h('div', { class: 'field' }, h('span', {}, 'وقت الإجابة'), secs),
        h('button', { class: 'btn big', onclick: go }, 'افتح الغرفة'),
        h('p', { class: 'err' }, error))));
}

function topBar() {
  return h('div', { class: 'bar' }, h('b', {}, 'المجلس'),
    session ? h('span', {}, 'الكود ', h('span', { class: 'code' }, session.code)) : h('span', {}, 'شاشة اللعب'),
    session ? h('button', { class: 'btn dark', onclick: () => confirm('تنهي الجولة وترجع للبداية؟') && leave() }, 'إنهاء') : h('a', { href: '/' }, 'الرئيسية'));
}

function lobby(s) {
  const card = (t) => {
    const roster = s.players.filter((p) => p.team === t);
    return h('div', { class: `join-card ${t}` },
      h('div', { class: 'qr', 'aria-label': `QR ${s.teams[t].name}` }, qrSvg(joinUrl(t))),
      h('div', {},
        h('h2', {}, s.teams[t].name),
        h('p', { class: 'muted' }, 'امسحوا الرمز بالجوال وادخلوا فريقكم'),
        h('ul', { class: 'roster' }, roster.length ? roster.map((p) => h('li', {}, p.name)) : h('li', { class: 'muted' }, 'ما دخل أحد بعد')),
        h('p', { class: 'url' }, joinUrl(t))));
  };

  const taken = (id) => ['A', 'B'].find((t) => s.teams[t].categories.includes(id));
  const toggle = (id) => {
    if (s.teams[activeTeam].categories.length === 3) return;
    const list = picks[activeTeam];
    picks[activeTeam] = list.includes(id) ? list.filter((x) => x !== id) : list.length < 3 ? [...list, id] : list;
    render();
  };
  const confirmPick = (t) => act(api(`/api/rooms/${s.code}/categories`, { method: 'POST', token: session.token, body: { categories: picks[t], team: t } })
    .then((r) => { picks[t] = []; onState(r.state); }));

  const tab = (t) => h('button', { class: `btn${activeTeam === t ? '' : ' dark'}`, onclick: () => { activeTeam = t; render(); } },
    `فئات ${s.teams[t].name} (${s.teams[t].categories.length === 3 ? 'مثبّتة' : `${picks[t].length}/٣`})`);

  return h('main', { class: 'wrap' },
    h('div', { class: 'lobby' }, card('A'), card('B')),
    h('h2', { class: 'display' }, 'اختاروا الفئات'),
    h('p', { class: 'muted' }, 'كل فريق ٣ فئات. تختارونها من الجوال، أو من الشاشة هنا.'),
    h('div', { class: 'tabs' }, tab('A'), tab('B'),
      h('button', { class: 'btn red', disabled: picks[activeTeam].length !== 3 || s.teams[activeTeam].categories.length === 3, onclick: () => confirmPick(activeTeam) }, 'ثبّت الاختيار')),
    h('div', { class: 'shelf' }, cats.map((c) => {
      const t = taken(c.id);
      const mine = picks[activeTeam].includes(c.id);
      return h('button', { class: `cat${t ? ` ${t}` : ''}${mine ? ' pick' : ''}`, disabled: !!t && !mine && s.teams[activeTeam].categories.length === 3 || (t && t !== activeTeam),
        onclick: () => toggle(c.id) },
        icon(c.id), c.name, h('small', {}, c.priceBHD ? 'فئة مميزة · مجانية بالتجربة' : 'فئة أساسية'));
    })),
    h('p', { class: 'err' }, error));
}

function plates(s) {
  const turnTeam = s.turn;
  const red = (t) => {
    const tm = s.teams[t];
    if (s.phase !== 'playing') return null;
    const can = s.turn === t && !s.current && tm.redCardAvailable && s.teams[t === 'A' ? 'B' : 'A'].blockedTurns === 0;
    return tm.blockedTurns
      ? h('span', { class: 'flag' }, `ممنوع ${tm.blockedTurns}`)
      : h('button', { class: 'btn red', disabled: !can, onclick: () => act(api(`/api/rooms/${s.code}/redcard`, { method: 'POST', token: session.token }).then((r) => onState(r.state))) },
        tm.redCardAvailable ? 'الكرت الأحمر' : 'الكرت مستخدم');
  };
  return h('div', { class: 'teams' }, ['A', 'B'].map((t) => h('div', { class: `plate ${t}${turnTeam === t ? ' on' : ''}` },
    h('span', { class: 'nm' }, s.teams[t].name), h('span', { class: 'sc' }, nf.format(s.teams[t].score)),
    h('small', {}, red(t)))));
}

function board(s) {
  const cols = [...s.teams.A.categories, ...s.teams.B.categories];
  const can = s.phase === 'playing' && !s.current && !reveal;
  const pick = (id) => act(api(`/api/rooms/${s.code}/pick`, { method: 'POST', token: session.token, body: { questionId: id } }).then((r) => onState(r.state)));
  return h('div', { class: 'board' },
    cols.map((id, i) => h('div', { class: `bh ${i < 3 ? 'A' : 'B'}` }, icon(id), catName(id))),
    [0, 1, 2, 3, 4, 5].flatMap((row) => cols.map((id) => {
      const q = s.board.find((x) => x.id === `${id}:${row}`);
      if (q.state === 'taken') return h('button', { class: `cell taken ${q.result.correct ? 'ok' : 'no'}`, disabled: true }, q.result.correct ? '✓' : '✗');
      return h('button', { class: `cell${q.state === 'active' ? ' active' : ''}${can ? ' mine-turn' : ''}`, disabled: !can || q.state !== 'open', onclick: () => pick(q.id) }, nf.format(q.points));
    })));
}

function stage(s) {
  clearInterval(clockTimer);
  const c = s.current;
  if (!c && !reveal) return null;
  const q = c || reveal.question;
  const clock = h('div', { class: 'clock' }, h('i'));
  const bar = clock.firstChild;
  if (c) {
    const total = s.config.answerSeconds * 1000;
    const tick = () => {
      const left = c.deadline - (s.serverTime + (Date.now() - s.recv));
      bar.style.transform = `scaleX(${Math.max(0, Math.min(1, left / total))})`;
      clock.classList.toggle('low', left < 8000);
    };
    tick(); clockTimer = setInterval(tick, 100);
  }
  const answer = (i) => act(api(`/api/rooms/${s.code}/answer`, { method: 'POST', token: session.token, body: { choice: i } }).then((r) => onState(r.state)));
  const out = reveal && !c ? outcomeText(reveal) : null;
  return h('section', { class: 'stage' },
    h('div', { class: 'meta' }, h('span', { class: 'who' }, icon(q.questionId.split(':')[0]), c ? `دور ${s.teams[c.team].name}` : reveal.teamName), h('span', { class: 'pts' }, nf.format(q.points ?? s.board.find((x) => x.id === q.questionId)?.points ?? ''))),
    h('div', { class: 'q' }, q.text),
    q.img ? h('img', { class: 'qimg', src: q.img, alt: 'صورة السؤال' }) : null,
    c ? clock : null,
    h('div', { class: 'opts' }, q.options.map((o, i) => {
      const cls = reveal && !c ? (i === reveal.result.answer ? ' right' : ' wrong') : '';
      return h('button', { class: `opt${cls}`, disabled: !c || !screenAnswer, onclick: () => answer(i) }, h('span', { class: 'ltr' }, LETTERS[i]), o);
    })),
    out ? h('div', { class: `reveal ${out.ok ? 'ok' : 'no'}` }, out.text) : null,
    c ? h('p', { class: 'muted' }, h('button', { class: 'btn dark', onclick: () => { screenAnswer = !screenAnswer; render(); } }, screenAnswer ? 'الإجابة من الجوال' : 'بدون جوال؟ جاوبوا من الشاشة')) : null);
}

function playing(s) {
  return h('main', { class: 'wrap' }, plates(s),
    stage(s) ?? h('p', { class: 'muted' }, `دور ${s.teams[s.turn].name} — يختارون سؤالاً من جوالهم أو من الشاشة`),
    board(s), h('p', { class: 'err' }, error));
}

function finished(s) {
  const w = s.winner;
  return h('main', { class: 'wrap' }, plates(s),
    h('div', { class: 'winner' }, h('h2', {}, w === 'tie' ? 'تعادل!' : `الفوز لـ ${s.teams[w].name}`),
      h('p', {}, h('button', { class: 'btn dark big', onclick: leave }, 'جولة جديدة'))),
    board(s));
}

function render() {
  clearInterval(clockTimer);
  if (!session || !state) { app.replaceChildren(setup()); return; }
  const s = state;
  const body = s.phase === 'finished' ? finished(s) : s.phase === 'playing' ? playing(s) : lobby(s);
  app.replaceChildren(topBar(), body);
}

// ---------------------------------------------------------------- boot
Promise.all([api('/api/categories'), api('/api/info')]).then(([c, i]) => {
  cats = c; info = i;
  if (session) enter(session.code, session.token); else render();
});
