import { h, api, icon } from '/common.js';

document.getElementById('join').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = document.getElementById('code').value.trim().toUpperCase();
  if (code) location.href = `/join.html?code=${encodeURIComponent(code)}`;
});

api('/api/categories').then((list) => {
  document.getElementById('cats').replaceChildren(...list.map((c) => h('span', { class: c.priceBHD ? 'p' : '' }, icon(c.id), c.name)));
}).catch(() => {});

[['st1', 'movies'], ['st2', 'space'], ['st3', 'games']].forEach(([id, ic]) => document.getElementById(id).append(icon(ic)));
