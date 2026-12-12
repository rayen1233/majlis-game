import { h, api, icon, nf, LETTERS, say, connect, resolvedBetween, outcomeText, toaster, CARD_INFO, cardUsable, hintRefresh, hpBar, setHp, codeSlots, startClock, finaleNote } from '/common.js';

const app = document.getElementById('app');
const toast = toaster(document.getElementById('toast'));
const params = new URLSearchParams(location.search);

let session = JSON.parse(sessionStorage.getItem('majlis-pad') || 'null'); // {code, token, team}
let state = null, cats = [], picks = [], lastCurrent = null, reveal = null, revealTimer = null, clockTimer = null, hintTimer = null, myBid = null, trapMode = false, error = '', es = null;

const catName = (id) => cats.find((c) => c.id === id)?.name ?? id;

function enter(next) {
  session = next;
  sessionStorage.setItem('majlis-pad', JSON.stringify(session));
  error = '';
  es?.close();
  es = connect(session.code, session.token, onState);
  es.onGone = () => leave();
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
  if (!s.current || s.current.options) lastCurrent = s.current; // keep the last revealable question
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
    s.phase === 'playing' && s.config.cards ? cardsRow(s) : null,
  ];
}

function cardsRow(s) {
  const me = session.team, tm = s.teams[me];
  const play = (card) => act(api(`/api/rooms/${s.code}/card`, { method: 'POST', token: session.token, body: { card } })
    .then((r) => { toast(`استخدمتوا: ${CARD_INFO[card].name}`); if (r.state) onState(r.state); }));
  return h('div', { class: 'cardrow' },
    tm.cards.length ? tm.cards.map((c) => h('button', { class: 'gcard', title: CARD_INFO[c].hint, disabled: !cardUsable(s, me, c), onclick: () => play(c) },
      CARD_INFO[c].name, h('small', {}, CARD_INFO[c].hint))) : h('span', { class: 'muted' }, 'ما عندكم كروت — ٣ إجابات صح ورا بعض تعطيكم كرت'),
    h('span', { class: 'streak', title: 'إجابات صح ورا بعض' }, [0, 1, 2].map((i) => h('i', { class: i < tm.streak ? 'on' : '' }))));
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

const BID_MS = 15000;

function clockFor(s, c, total) {
  const clock = h('div', { class: 'clock' }, h('i'));
  const tick = () => {
    const left = c.deadline - (s.serverTime + (Date.now() - s.recv));
    clock.firstChild.style.transform = `scaleX(${Math.max(0, Math.min(1, left / total))})`;
    clock.classList.toggle('low', left < 8000);
  };
  tick(); clockTimer = setInterval(tick, 100);
  return clock;
}

function biddingView(s) {
  const c = s.current, me = session.team, score = s.teams[me].score;
  const done = myBid?.questionId === c.questionId ? myBid.amount : null;
  const input = h('input', { type: 'number', min: 0, max: score, value: 0, inputMode: 'numeric', dir: 'ltr' });
  const quick = (label, v) => h('button', { class: 'btn dark', onclick: () => { input.value = Math.min(score, Math.max(0, Math.floor(v))); } }, label);
  const send = () => {
    const amount = Number(input.value);
    act(api(`/api/rooms/${s.code}/bid`, { method: 'POST', token: session.token, body: { amount } })
      .then((r) => { myBid = { questionId: c.questionId, amount }; toast('تم تثبيت الرهان'); if (r.state) onState(r.state); else render(); }));
  };
  return h('div', { class: 'stage' },
    h('div', { class: 'meta' }, h('span', { class: 'who' }, icon(c.questionId.split(':')[0]), 'مزاد سري'), h('span', { class: 'pts' }, nf.format(c.points))),
    h('div', { class: 'q' }, 'كم ترهنون؟'),
    h('p', { class: 'muted' }, 'اللي يرهن أكثر يجاوب. صح: تاخذون النقاط + رهانكم. غلط: تخسرون الرهان والسؤال يروح للمنافس بنص القيمة.'),
    done === null ? h('div', { class: 'bidbox' },
      h('p', {}, `رصيدكم: ${nf.format(score)}`), input,
      h('div', { class: 'quick' }, quick('٠', 0), quick('٢٥٪', score * 0.25), quick('٥٠٪', score * 0.5), quick('الكل', score)),
      h('button', { class: 'btn big', onclick: send }, 'ثبّت الرهان'))
      : h('p', { class: 'reveal ok' }, `رهنتوا ${nf.format(done)} — بانتظار المنافس`),
    clockFor(s, c, BID_MS));
}

function question(s) {
  clearInterval(clockTimer);
  const c = s.current;
  if (c.status === 'bidding') return biddingView(s);
  const me = session.team, mine = c.team === me;
  const answer = (i) => act(api(`/api/rooms/${s.code}/answer`, { method: 'POST', token: session.token, body: { choice: i } }));
  const predict = (guess) => act(api(`/api/rooms/${s.code}/predict`, { method: 'POST', token: session.token, body: { guess } })
    .then((r) => { toast('تم تسجيل توقعكم'); if (r.state) onState(r.state); }));
  const badges = [c.bid ? `رهان ${nf.format(c.bid)}` : '', c.doubled ? 'جوكر ×٢' : '', c.steal ? 'فرصة ثانية — نص القيمة' : '', c.stolen ? 'سرقوا السؤال' : ''].filter(Boolean);
  const pts = c.prize != null && c.prize !== c.points ? `${nf.format(c.prize)} ← ${nf.format(c.points)}` : nf.format(c.points);
  return h('div', { class: 'stage' },
    h('div', { class: 'meta' }, h('span', { class: 'who' }, icon(c.questionId.split(':')[0]), mine ? 'جاوبوا!' : `${s.teams[c.team].name} يجاوبون`), h('span', { class: 'pts' }, pts)),
    badges.length ? h('div', { class: 'badges' }, badges.map((b) => h('span', { class: 'badge' }, b))) : null,
    h('div', { class: 'q' }, c.text), c.img ? h('img', { class: 'qimg', src: c.img, alt: 'صورة السؤال' }) : null,
    c.hints ? h('ol', { class: 'hints' }, c.hints.map((t) => h('li', {}, t)), h('li', { class: 'more' }, `تلميحات ${c.hints.length}/${c.hintsTotal} — كل ما تأخرتوا نقصت الجائزة`)) : null,
    clockFor(s, c, s.config.answerSeconds * 1000),
    h('div', { class: 'opts' }, c.options.map((o, i) => h('button', { class: `opt${c.removed.includes(i) ? ' gone' : ''}`, disabled: !mine || c.removed.includes(i),
      onclick: (e) => { e.currentTarget.disabled = true; answer(i); } }, h('span', { class: 'ltr' }, LETTERS[i]), o))),
    !mine && s.config.predictions ? h('div', { class: 'predict' },
      h('p', {}, c.yourPrediction === null ? 'توقعوا: هل يجاوبون صح؟ (+١٠٠ إذا أصبتوا)' : `توقعكم: ${c.yourPrediction ? 'صح' : 'غلط'} — تقدرون تغيّرونه`),
      h('div', { class: 'quick' },
        h('button', { class: `btn${c.yourPrediction === true ? '' : ' dark'}`, onclick: () => predict(true) }, 'يجاوبون صح'),
        h('button', { class: `btn red${c.yourPrediction === false ? '' : ''}`, onclick: () => predict(false) }, 'راح يغلطون'))) : null);
}

function myTurnBoard(s) {
  const cols = [...s.teams.A.categories, ...s.teams.B.categories];
  const me = s.teams[session.team], rival = s.teams[session.team === 'A' ? 'B' : 'A'];
  if (!s.config.traps || me.trapsLeft <= 0) trapMode = false;
  const pick = (id) => act(api(`/api/rooms/${s.code}/pick`, { method: 'POST', token: session.token, body: { questionId: id } }));
  const trap = (id) => act(api(`/api/rooms/${s.code}/trap`, { method: 'POST', token: session.token, body: { questionId: id } })
    .then((r) => { toast('انزرع الفخ!'); trapMode = false; if (r.state) onState(r.state); }));
  const canRed = me.redCardAvailable && rival.blockedTurns === 0;
  const red = () => act(api(`/api/rooms/${s.code}/redcard`, { method: 'POST', token: session.token }).then(() => toast('الكرت الأحمر! المنافس يخسر دورين')));
  return h('div', { class: 'panel' }, h('h3', {}, trapMode ? 'اختاروا خانة للفخ' : 'دوركم! اختاروا سؤالاً'),
    h('div', { class: `mini board${trapMode ? ' trapping' : ''}` },
      cols.map((id, i) => h('div', { class: `bh ${i < 3 ? 'A' : 'B'}` }, icon(id), catName(id))),
      [0, 1, 2, 3, 4, 5].flatMap((row) => cols.map((id) => {
        const q = s.board.find((x) => x.id === `${id}:${row}`);
        if (q.state !== 'open') return h('button', { class: `cell taken ${q.result?.correct ? 'ok' : 'no'}`, disabled: true }, q.result ? (q.result.correct ? '✓' : '✗') : '…');
        const mine = s.myTraps.includes(q.id);
        return h('button', { class: `cell${mine ? ' trapped' : ''}`, disabled: trapMode && mine, onclick: () => (trapMode ? trap(q.id) : pick(q.id)) },
          mine ? '⚠' : nf.format(q.points));
      }))),
    h('p', {}, h('button', { class: 'btn red', disabled: !canRed, onclick: red }, me.redCardAvailable ? 'الكرت الأحمر' : 'الكرت مستخدم'),
      s.config.traps ? h('button', { class: `btn${trapMode ? ' dark' : ''}`, disabled: me.trapsLeft <= 0, onclick: () => { trapMode = !trapMode; render(); } },
        trapMode ? 'إلغاء الفخ' : `ازرع فخ (${me.trapsLeft})`) : null));
}

function playing(s) {
  if (s.current) return question(s);
  clearInterval(clockTimer);
  const myTurn = s.turn === session.team;
  const note = reveal ? h('div', { class: 'panel' }, h('h3', {}, outcomeText(reveal).text)) : null;
  return h('div', {}, note,
    myTurn ? myTurnBoard(s) : h('div', { class: 'panel' }, h('h3', {}, `دور ${s.teams[s.turn].name}`), h('p', { class: 'muted' }, 'استعدوا… الدور جاي عليكم.')));
}

function finalePhone(s) {
  const f = s.finale, me = session.team;
  const answer = (i) => act(api(`/api/rooms/${s.code}/finale`, { method: 'POST', token: session.token, body: { choice: i } })
    .then((r) => { if (r.state) onState(r.state); }));
  const clock = h('div', { class: 'clock' }, h('i'));
  if (f.type === 'monster') {
    const bar = hpBar(f); setHp(bar, f);
    if (f.deadline) clockTimer = startClock(clock, s, f.deadline, s.config.answerSeconds * 1000);
    const done = f.answered[me];
    return h('div', { class: 'stage monster' },
      h('div', { class: 'meta' }, h('span', { class: 'who' }, 'الوحش!'), h('span', { class: 'pts' }, `الجولة ${nf.format(f.round + 1)} من ${nf.format(f.rounds)}`)), bar,
      f.question ? [h('div', { class: 'q' }, f.question.text), clock,
        h('div', { class: 'opts' }, f.question.options.map((o, i) => h('button', { class: 'opt', disabled: done, onclick: (e) => { e.currentTarget.disabled = true; answer(i); } }, h('span', { class: 'ltr' }, LETTERS[i]), o))),
        h('p', { class: 'muted' }, done ? 'جاوبتم — بانتظار الباقين' : `صح = ضربة ${nf.format(f.question.points / 2)} · غلط = الوحش يسرق ١٠٠`)] : null);
  }
  clockTimer = startClock(clock, s, f.deadline, 150000);
  const wait = Math.max(0, f.cooldownUntil[me] - (s.serverTime + (Date.now() - s.recv)));
  if (wait > 0) hintTimer = setTimeout(render, wait + 100);
  return h('div', { class: 'stage escape' },
    h('div', { class: 'meta' }, h('span', { class: 'who' }, 'غرفة الهروب'), h('span', { class: 'pts' }, '١٠٠٠')),
    h('p', { class: 'muted' }, 'كل جواب صح يكشف رقماً من كود الصندوق. أول فريق يكمل ٤ يفتحه!'),
    codeSlots(f.revealed[me], f.total), clock,
    f.question ? [h('div', { class: 'q' }, f.question.text),
      wait > 0 ? h('p', { class: 'reveal no' }, 'غلطتم! انتظروا شوي…') : null,
      h('div', { class: 'opts' }, f.question.options.map((o, i) => h('button', { class: 'opt', disabled: wait > 0, onclick: (e) => { e.currentTarget.disabled = true; answer(i); } }, h('span', { class: 'ltr' }, LETTERS[i]), o)))] : null);
}

function finished(s) {
  const w = s.winner;
  return h('div', { class: 'winner' }, h('h2', {}, w === 'tie' ? 'تعادل!' : w === session.team ? 'فزتوا!' : `فاز ${s.teams[w].name}`), h('p', {}, finaleNote(s)),
    h('p', {}, h('button', { class: 'btn dark', onclick: leave }, 'جولة جديدة')));
}

function render() {
  clearInterval(clockTimer); clearTimeout(hintTimer);
  if (!session || !state) { app.replaceChildren(joinForm()); return; }
  const s = state;
  hintTimer = hintRefresh(s, session.token, (n) => { n.recv = Date.now(); state = n; render(); });
  const body = s.phase === 'finished' ? finished(s) : s.phase === 'finale' ? finalePhone(s) : s.phase === 'playing' ? playing(s) : picking(s);
  app.replaceChildren(h('div', { class: 'bar' }, h('b', {}, 'المجلس'), h('span', { class: 'code' }, s.code)), h('div', { class: 'pad' }, ...header(s), body));
}

// ---------------------------------------------------------------- boot
api('/api/categories').then((c) => {
  cats = c;
  const wanted = (params.get('code') || '').toUpperCase();
  if (session && (!wanted || wanted === session.code)) enter(session); else { session = null; render(); }
});
