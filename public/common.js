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
};
export const say = (e) => MSG[e.code] || e.message;

// Live updates over SSE; EventSource reconnects by itself.
export function connect(code, token, onState) {
  const es = new EventSource(`/api/rooms/${code}/events?token=${token}`);
  es.addEventListener('state', (ev) => onState(JSON.parse(ev.data)));
  return es;
}

// Compare two states and describe the question that just got resolved (for the reveal).
export function resolvedBetween(prevCurrent, next) {
  if (!prevCurrent || next.current) return null;
  const cell = next.board.find((x) => x.id === prevCurrent.questionId);
  if (!cell?.result) return null;
  return { question: prevCurrent, result: cell.result, team: cell.result.team, teamName: next.teams[cell.result.team].name };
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

export function outcomeText(r) {
  const ans = r.question.options[r.result.answer];
  if (r.result.timedOut) return { ok: false, text: `انتهى الوقت! الإجابة: ${ans}` };
  const bonus = r.result.bonus ? ` · مكافأة ${r.result.bonus > 0 ? '+' : ''}${nf.format(r.result.bonus)}` : '';
  return r.result.correct
    ? { ok: true, text: `${r.teamName} أصابوا! ${ans}${bonus}` }
    : { ok: false, text: `${r.teamName} أخطأوا. الإجابة: ${ans}` };
}

// Category icon from the sprite (/icons.svg). Falls back to the general icon for unknown ids.
export function icon(id, cls = '') {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', `ico ${cls}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `/icons.svg#i-${id}`);
  svg.append(use);
  return svg;
}
