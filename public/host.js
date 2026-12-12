import { h, api, icon, nf, LETTERS, say, connect, resolvedBetween, outcomeText, qrSvg, CARD_INFO, cardUsable, hintRefresh, hpBar, setHp, codeSlots, startClock, finaleNote } from '/common.js';

const app = document.getElementById('app');
let session = JSON.parse(localStorage.getItem('majlis-host') || 'null'); // {code, token}
let state = null, cats = [], info = { lanUrls: [], publicUrl: null };
let activeTeam = 'A', picks = { A: [], B: [] };
let lastCurrent = null, reveal = null, revealTimer = null, clockTimer = null, screenAnswer = false, error = '';
let es = null, hintTimer = null;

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
  es.onGone = () => leave(); // room vanished (server restart / expiry)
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
  if (!s.current || s.current.options) lastCurrent = s.current; // keep the last revealable question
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
  const onOff = (on) => h('select', {}, h('option', { value: 'on', selected: on }, 'شغّال'), h('option', { value: 'off', selected: !on }, 'مطفي'));
  const auction = onOff(false), predictions = onOff(true), cards = onOff(true), traps = onOff(true);
  const finale = h('select', {}, ...[['none', 'بدون'], ['monster', 'الوحش (الكل ضد وحش)'], ['escape', 'غرفة الهروب'], ['random', 'عشوائي']].map(([v, t]) => h('option', { value: v }, t)));
  const go = () => act(api('/api/rooms', { method: 'POST', body: {
    hostName: 'الشاشة', teamNames: { A: tA.value, B: tB.value }, bonusMode: bonus.value, answerSeconds: Number(secs.value),
    auction: auction.value === 'on', predictions: predictions.value === 'on', cards: cards.value === 'on', traps: traps.value === 'on', finale: finale.value,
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
        h('div', { class: 'field' }, h('span', {}, 'المزاد السري على أسئلة الـ٦٠٠'), auction),
        h('div', { class: 'field' }, h('span', {}, 'تحدي التوقع (الفريق المنتظر يتوقع)'), predictions),
        h('div', { class: 'field' }, h('span', {}, 'كروت القوة (٣ إجابات صح ورا بعض)'), cards),
        h('div', { class: 'field' }, h('span', {}, 'الفخاخ (فخّان لكل فريق على خانات الخصم)'), traps),
        h('div', { class: 'field' }, h('span', {}, 'الجولة الختامية بعد اللوحة'), finale),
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
    h('small', {}, red(t)),
    s.config.cards ? cardRow(s, t) : null)));
}

function cardRow(s, t) {
  const tm = s.teams[t];
  const play = (card) => act(api(`/api/rooms/${s.code}/card`, { method: 'POST', token: session.token, body: { card, team: t } }).then((r) => onState(r.state)));
  return h('div', { class: 'cardrow' },
    tm.cards.map((c) => h('button', { class: 'gcard', title: CARD_INFO[c].hint, disabled: !cardUsable(s, t, c), onclick: () => play(c) }, CARD_INFO[c].name)),
    h('span', { class: 'streak', title: 'إجابات صح ورا بعض' }, [0, 1, 2].map((i) => h('i', { class: i < tm.streak ? 'on' : '' }))));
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

const BID_MS = 15000;

function stage(s) {
  clearInterval(clockTimer);
  const c = s.current;
  if (!c && !reveal) return null;
  const bidding = c?.status === 'bidding';
  const q = c || reveal.question;
  const clock = h('div', { class: 'clock' }, h('i'));
  const bar = clock.firstChild;
  if (c) {
    const total = bidding ? BID_MS : s.config.answerSeconds * 1000;
    const tick = () => {
      const left = c.deadline - (s.serverTime + (Date.now() - s.recv));
      bar.style.transform = `scaleX(${Math.max(0, Math.min(1, left / total))})`;
      clock.classList.toggle('low', left < 8000);
    };
    tick(); clockTimer = setInterval(tick, 100);
  }
  const answer = (i) => act(api(`/api/rooms/${s.code}/answer`, { method: 'POST', token: session.token, body: { choice: i } }).then((r) => onState(r.state)));
  const phones = (t) => s.players.filter((p) => p.team === t).length;
  // A team with no phones joined can answer on the big screen.
  const noPhones = c && !bidding ? phones(c.team) === 0 : false;
  const out = reveal && !c ? outcomeText(reveal) : null;
  const catId = q.questionId.split(':')[0];
  const pts = nf.format(q.points ?? s.board.find((x) => x.id === q.questionId)?.points ?? '');
  const head = h('div', { class: 'meta' },
    h('span', { class: 'who' }, icon(catId), c ? (bidding ? 'مزاد سري' : `دور ${s.teams[c.team].name}`) : reveal.teamName),
    h('span', { class: 'pts' }, c && c.prize != null && c.prize !== c.points ? `${nf.format(c.prize)} ← ${pts}` : pts));

  if (bidding) {
    return h('section', { class: 'stage' }, head,
      h('div', { class: 'q' }, 'اكتبوا رهانكم من الجوال — السؤال يطلع بعد المزاد'),
      h('div', { class: 'bids' }, ['A', 'B'].map((t) => h('div', { class: `bid ${t}${c.bidsIn[t] ? ' in' : ''}` },
        h('b', {}, s.teams[t].name), c.bidsIn[t] ? 'رهن ✓' : 'يفكّر…',
        phones(t) === 0 ? bidBox(s, t) : null))),
      clock);
  }

  const badges = c ? [
    c.bid ? `رهان ${nf.format(c.bid)}` : '', c.doubled ? 'جوكر ×٢' : '', c.steal ? 'فرصة ثانية — نص القيمة' : '', c.stolen ? 'سرقوا السؤال' : '',
  ].filter(Boolean) : [];
  return h('section', { class: 'stage' }, head,
    badges.length ? h('div', { class: 'badges' }, badges.map((b) => h('span', { class: 'badge' }, b))) : null,
    h('div', { class: 'q' }, q.text),
    q.img ? h('img', { class: 'qimg', src: q.img, alt: 'صورة السؤال' }) : null,
    c?.hints ? h('ol', { class: 'hints' }, c.hints.map((t) => h('li', {}, t)),
      h('li', { class: 'more' }, `تلميحات ${c.hints.length}/${c.hintsTotal} — كل ما تأخرتوا نقصت الجائزة`)) : null,
    c ? clock : null,
    h('div', { class: 'opts' }, q.options.map((o, i) => {
      const cls = reveal && !c ? (i === reveal.result.answer ? ' right' : ' wrong') : (c?.removed.includes(i) ? ' gone' : '');
      return h('button', { class: `opt${cls}`, disabled: !c || c.removed.includes(i) || !(screenAnswer || noPhones), onclick: () => answer(i) }, h('span', { class: 'ltr' }, LETTERS[i]), o);
    })),
    out ? h('div', { class: `reveal ${out.ok ? 'ok' : 'no'}` }, out.text) : null,
    c && !noPhones ? h('p', { class: 'muted' }, h('button', { class: 'btn dark', onclick: () => { screenAnswer = !screenAnswer; render(); } }, screenAnswer ? 'الإجابة من الجوال' : 'بدون جوال؟ جاوبوا من الشاشة')) : null);
}

function bidBox(s, t) {
  const input = h('input', { type: 'number', min: 0, max: s.teams[t].score, value: 0, inputMode: 'numeric' });
  return h('div', { class: 'bidbox' }, input, h('button', { class: 'btn', onclick: () => act(api(`/api/rooms/${s.code}/bid`, { method: 'POST', token: session.token, body: { amount: Number(input.value), team: t } }).then((r) => onState(r.state))) }, 'ثبّت'));
}

function finaleScreen(s) {
  const f = s.finale;
  const clock = h('div', { class: 'clock' }, h('i'));
  if (f.type === 'monster') {
    const bar = hpBar(f); setHp(bar, f);
    if (f.deadline) clockTimer = startClock(clock, s, f.deadline, s.config.answerSeconds * 1000);
    return h('main', { class: 'wrap' }, plates(s),
      h('section', { class: 'stage monster' },
        h('div', { class: 'meta' }, h('span', { class: 'who' }, 'الوحش! كل الفرق ضده'), h('span', { class: 'pts' }, `الجولة ${nf.format(f.round + 1)} من ${nf.format(f.rounds)}`)),
        bar,
        f.question ? [
          h('div', { class: 'q' }, f.question.text),
          clock,
          h('div', { class: 'opts' }, f.question.options.map((o, i) => h('div', { class: 'opt', role: 'listitem' }, h('span', { class: 'ltr' }, LETTERS[i]), o))),
          h('div', { class: 'bids' }, ['A', 'B'].map((t) => h('div', { class: `bid ${t}${f.answered[t] ? ' in' : ''}` }, h('b', {}, s.teams[t].name), f.answered[t] ? 'جاوبوا ✓' : 'يفكّرون…'))),
          h('p', { class: 'muted' }, `صح = ضربة ${nf.format(f.question.points / 2)} · غلط = الوحش يسرق ١٠٠ ويعالج نفسه`),
        ] : null,
        h('ul', { class: 'events' }, f.events.slice().reverse().map((e) => h('li', { class: e.correct ? 'ok' : 'no' },
          `${s.teams[e.team].name}: ${e.correct ? `ضربة -${nf.format(e.amount)}` : `الوحش سرق ${nf.format(e.amount)}`}`)))));
  }
  clockTimer = startClock(clock, s, f.deadline, 150000);
  return h('main', { class: 'wrap' }, plates(s),
    h('section', { class: 'stage escape' },
      h('div', { class: 'meta' }, h('span', { class: 'who' }, 'غرفة الهروب'), h('span', { class: 'pts' }, '١٠٠٠')),
      h('div', { class: 'q' }, 'افتحوا الصندوق! أجيبوا ٤ أسئلة من جوالاتكم — كل جواب يكشف رقماً من الكود'),
      clock,
      h('div', { class: 'bids' }, ['A', 'B'].map((t) => h('div', { class: `bid ${t}` },
        h('b', {}, s.teams[t].name), codeSlots(f.revealed[t], f.total), `${f.progress[t]} / ${f.total}`)))));
}

function playing(s) {
  return h('main', { class: 'wrap' }, plates(s),
    stage(s) ?? h('p', { class: 'muted' }, `دور ${s.teams[s.turn].name} — يختارون سؤالاً من جوالهم أو من الشاشة`),
    board(s), h('p', { class: 'err' }, error));
}

function finished(s) {
  const w = s.winner;
  return h('main', { class: 'wrap' }, plates(s),
    h('div', { class: 'winner' }, h('h2', {}, w === 'tie' ? 'تعادل!' : `الفوز لـ ${s.teams[w].name}`), h('p', {}, finaleNote(s)),
      h('p', {}, h('button', { class: 'btn dark big', onclick: leave }, 'جولة جديدة'))),
    board(s));
}

function render() {
  clearInterval(clockTimer); clearTimeout(hintTimer);
  if (!session || !state) { app.replaceChildren(setup()); return; }
  const s = state;
  hintTimer = hintRefresh(s, session.token, (n) => { n.recv = Date.now(); state = n; render(); });
  const body = s.phase === 'finished' ? finished(s) : s.phase === 'finale' ? finaleScreen(s) : s.phase === 'playing' ? playing(s) : lobby(s);
  app.replaceChildren(topBar(), body);
}

// ---------------------------------------------------------------- boot
Promise.all([api('/api/categories'), api('/api/info')]).then(([c, i]) => {
  cats = c; info = i;
  if (session) enter(session.code, session.token); else render();
});
