import qrcode from '/vendor/qrcode.mjs';

export const nf = new Intl.NumberFormat('ar-u-nu-latn');
export const LETTERS = ['أ', 'ب', 'ج', 'د'];

export const h = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e[k] = v;
  }
  e.append(...kids.flat().filter((x) => x != null && x !== false));
  return e;
};

export const device = localStorage.getItem('dev') || (() => {
  const v = crypto.randomUUID(); localStorage.setItem('dev', v); return v;
})();

export async function api(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(path, {
    method,
    headers: {
      'X-Device-Id': device,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.message || 'خطأ'), { code: data.error, status: r.status });
  return data;
}

const MSG = {
  weekly_limit: 'وصلت الحد الأسبوعي للباقة.',
  room_not_found: 'ما لقينا هالغرفة — تأكد من الكود.',
  category_taken: 'الفريق الثاني أخذ هالفئة.',
  not_your_turn: 'مو دور فريقك.',
  rate_limited: 'طلبات كثيرة، انتظر شوي.',
  finished: 'اللعبة انتهت.',
  not_bidding: 'المزاد انتهى.',
  bad_bid: 'الرهان من ٠ إلى نقاطكم الحالية.',
  not_waiting: 'التوقع للفريق المنتظر فقط.',
  no_such_card: 'فريقكم ما عنده هالكرت.',
  bad_timing: 'مو وقت هالكرت.',
  already_played: 'استخدمتوا هالكرت على هالسؤال.',
  shield_automatic: 'الدرع يشتغل لحاله لما تخسرون نقاط.',
  no_active_question: 'ما في سؤال مفتوح الحين.',
  bad_choice: 'هالخيار غير متاح.',
};
export const say = (e) => MSG[e.code] || e.message;

// Live updates over SSE, with a polling fallback for proxies that buffer event streams
// (e.g. tunnels). Both paths feed onState; stale versions are dropped.
export function connect(code, token, onState) {
  let version = 0;
  const deliver = (s) => { if (s.version === version) return; version = s.version; onState(s); };
  const es = new EventSource(`/api/rooms/${code}/events?token=${token}`);
  es.addEventListener('state', (ev) => deliver(JSON.parse(ev.data)));
  let lastSse = 0;
  es.addEventListener('state', () => { lastSse = Date.now(); });
  const poll = setInterval(async () => {
    if (Date.now() - lastSse < 4000) return; // SSE is healthy
    try {
      const r = await fetch(`/api/rooms/${code}`, { headers: { Authorization: `Bearer ${token}` } });
      if (r.ok) deliver(await r.json());
      else if (r.status === 404 || r.status === 401) es.onGone?.();
    } catch { /* offline: try again next tick */ }
  }, 1500);
  const close = es.close.bind(es);
  es.close = () => { clearInterval(poll); close(); };
  return es;
}

// Compare two states and describe the question that just got resolved (for the reveal).
export function resolvedBetween(prevCurrent, next) {
  if (!prevCurrent || next.current) return null;
  const cell = next.board.find((x) => x.id === prevCurrent.questionId);
  if (!cell?.result) return null;
  const rival = cell.result.team === 'A' ? 'B' : 'A';
  return { question: prevCurrent, result: cell.result, team: cell.result.team, teamName: next.teams[cell.result.team].name, teamNameRival: next.teams[rival].name };
}

export function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount(), q = 2;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${n + q * 2} ${n + q * 2}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'رمز QR للانضمام');
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + q} ${r + q}h1v1h-1z`;
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d); path.setAttribute('fill', '#17130e');
  svg.append(path);
  return svg;
}

export function toaster(el) {
  let t;
  return (text) => {
    el.textContent = text; el.classList.add('show');
    clearTimeout(t); t = setTimeout(() => el.classList.remove('show'), 3800);
  };
}

export const CARD_INFO = {
  double: { name: 'الجوكر المزدوج', hint: 'نقاط السؤال ×٢ (والخسارة ×٢)' },
  shield: { name: 'الدرع', hint: 'يمنع خسارة نقاط مرة وحدة تلقائياً' },
  remove2: { name: 'حذف اثنين', hint: 'يحذف إجابتين غلط' },
  steal: { name: 'سرقة السؤال', hint: 'تجاوبون بدالهم بنص القيمة' },
  time: { name: '٣٠ ثانية زيادة', hint: 'وقت إضافي على السؤال' },
  swap: { name: 'قلب الطاولة', hint: 'تبدّلون النقاط مع المنافس في دوركم' },
};
// Which cards make sense right now for `team` (used to enable the buttons).
export function cardUsable(s, team, card) {
  const c = s.current, answering = c && c.status === 'answering';
  if (s.phase !== 'playing') return false;
  if (card === 'shield') return false;
  if (card === 'swap') return !c && s.turn === team;
  if (card === 'steal') return !!answering && c.team !== team && !c.stolen;
  if (!answering || c.team !== team) return false;
  if (card === 'double') return !c.doubled;
  if (card === 'remove2') return !c.removed.length;
  return true;
}

export function outcomeText(r) {
  const res = r.result;
  const ans = r.question.options ? r.question.options[res.answer] : '';
  if (res.timedOut) return { ok: false, text: `انتهى الوقت!${ans ? ` الإجابة: ${ans}` : ''}${res.bid ? ` · خسروا رهانهم ${nf.format(res.bid)}` : ''}` };
  const sign = (n) => `${n > 0 ? '+' : ''}${nf.format(n)}`;
  const extra = [
    res.bonus ? `مكافأة ${sign(res.bonus)}` : '',
    res.bid && res.correct ? `رهان +${nf.format(res.bid)}` : '',
    res.doubled ? 'مضاعف ×٢' : '',
    res.steal ? 'فرصة ثانية' : '',
    res.card ? `كسبوا كرت: ${CARD_INFO[res.card]?.name ?? ''}` : '',
    res.trap ? (res.trap.hit ? (res.trap.points ? `وقعوا بالفخ ${nf.format(res.trap.points)}` : 'وقعوا بالفخ لكن الدرع حماهم') : `عدّوا الفخ +${res.trap.points}`) : '',
    res.prediction?.points ? `${r.teamNameRival ?? 'المنتظرين'} توقعوا صح +${res.prediction.points}` : '',
  ].filter(Boolean);
  const tail = extra.length ? ` · ${extra.join(' · ')}` : '';
  return res.correct
    ? { ok: true, text: `${r.teamName} أصابوا! ${ans}${tail}` }
    : { ok: false, text: `${r.teamName} أخطأوا. الإجابة: ${ans}${res.delta < 0 ? ` · خسروا ${nf.format(-res.delta)}` : ''}${tail}` };
}

// Hints open with time but the server only pushes on state changes: refetch right when the next one opens.
export function hintRefresh(s, token, apply) {
  const at = s.current?.nextHintAt;
  if (!at) return null;
  const ms = at - (s.serverTime + (Date.now() - s.recv)) + 150;
  return setTimeout(() => { api(`/api/rooms/${s.code}`, { token }).then(apply).catch(() => {}); }, Math.max(100, ms));
}

// Category icon from the sprite (/icons.svg). Falls back to the general icon for unknown ids.
const ICON_ALIAS = { lie: 'general', emoji: 'movies', dialect: 'arabic', egypt: 'landmarks' };
export function icon(id, cls = '') {
  id = ICON_ALIAS[id] ?? id;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', `ico ${cls}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `/icons.svg#i-${id}`);
  svg.append(use);
  return svg;
}

// ---- finale helpers (monster + escape room), shared by the big screen and the phones
export const hpBar = (f) => h('div', { class: 'hp', role: 'img', 'aria-label': `صحة الوحش ${f.hp} من ${f.maxHp}` },
  h('i', { style: '' }), h('b', {}, `${nf.format(f.hp)} / ${nf.format(f.maxHp)}`));
export function setHp(el, f) { el.querySelector('i').style.width = `${Math.round((f.hp / f.maxHp) * 100)}%`; }
export const codeSlots = (digits, total) => h('div', { class: 'code-slots' },
  Array.from({ length: total }, (_, i) => h('span', { class: `slot${digits[i] ? ' on' : ''}` }, digits[i] ?? '؟')));
export function startClock(el, s, deadline, total) {
  const tick = () => {
    const left = deadline - (s.serverTime + (Date.now() - s.recv));
    el.firstChild.style.transform = `scaleX(${Math.max(0, Math.min(1, left / total))})`;
    el.classList.toggle('low', left < 8000);
  };
  tick();
  return setInterval(tick, 100);
}
export function finaleNote(s) {
  const f = s.finale;
  if (!f) return '';
  if (f.type === 'monster') return f.won ? `قتلتوا الوحش! ${s.teams[f.killedBy].name} وجّهوا الضربة الأخيرة` : f.hp > 0 && s.phase === 'finished' ? 'الوحش نجا!' : '';
  return f.opened ? `${s.teams[f.opened].name} فتحوا الصندوق! الكود ${f.code.join(' ')}` : s.phase === 'finished' ? 'انتهى الوقت وما انفتح الصندوق' : '';
}
