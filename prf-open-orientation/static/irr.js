// IRR page: compare two coders' coding JSON files word by word, for the ticked IDs.
//
// Unit: one word of one answer (goodatml or discipline, any time point). A word counts only if
// BOTH coders gave it exactly one code; words left uncoded (or given two codes) by either coder
// are left out and counted separately. Answers whose text changed since either coder coded them
// are left out too (their offsets may no longer line up with the words).

let D = null;
let byId = {};
let selected = new Set();
let detailId = null;
let passesFilter = () => true;
let perResponse = {};   // key -> {pid, q, t, text, words, codes: [c1codes, c2codes], stale}

const $ = (id) => document.getElementById(id);
const STORE_KEY = 'prf-orientation-irr-ids';

function setStatus(msg, isError) {
  $('status').textContent = msg;
  $('status').className = isError ? 'error' : '';
}

function saveSelection() {
  localStorage.setItem(STORE_KEY, JSON.stringify([...selected]));
}

// ---------------------------------------------------------------- statistics

function newTally() {
  const m = {};
  for (const a of ORIENT_KEYS) { m[a] = {}; for (const b of ORIENT_KEYS) m[a][b] = 0; }
  return { m, n: 0, onlyA: 0, onlyB: 0, none: 0, mixed: 0 };
}

function addWord(tally, a, b) {
  if (a === MIXED || b === MIXED) tally.mixed++;
  else if (a && b) { tally.m[a][b]++; tally.n++; }
  else if (a) tally.onlyA++;
  else if (b) tally.onlyB++;
  else tally.none++;
}

// Cohen's kappa and percent agreement from a tally (null when undefined).
function kappaOf(t) {
  if (!t.n) return { po: null, kappa: null };
  let agree = 0, pe = 0;
  for (const a of ORIENT_KEYS) {
    agree += t.m[a][a];
    const rowA = ORIENT_KEYS.reduce((s, b) => s + t.m[a][b], 0);
    const colA = ORIENT_KEYS.reduce((s, b) => s + t.m[b][a], 0);
    pe += (rowA / t.n) * (colA / t.n);
  }
  const po = agree / t.n;
  return { po, pe, agree, kappa: pe === 1 ? null : (po - pe) / (1 - pe) };
}

function fmtK(k) { return k === null || k === undefined ? '—' : k.toFixed(2); }
function fmtP(p) { return p === null || p === undefined ? '—' : `${(100 * p).toFixed(1)}%`; }

// ---------------------------------------------------------------- data

function prepare() {
  perResponse = {};
  const [c1, c2] = D.coders;
  for (const p of D.participants) {
    for (const q of D.questions) {
      for (const t of D.times) {
        const text = p.responses[q][t] || '';
        if (!text.trim()) continue;
        const key = `${p.id}|${q}|${t}`;
        const words = wordsOf(text);
        perResponse[key] = {
          pid: p.id, q, t, text, words,
          codes: [wordCodes(text, c1.responses[key] || [], words), wordCodes(text, c2.responses[key] || [], words)],
          stale: c1.stale.includes(key) || c2.stale.includes(key),
        };
      }
    }
  }
}

function responsesOf(pid) {
  return Object.values(perResponse).filter((r) => r.pid === pid);
}

function coverage(pid, coder) {
  let words = 0, coded = 0;
  for (const r of responsesOf(pid)) {
    words += r.words.length;
    coded += r.codes[coder].filter((c) => c && c !== MIXED).length;
  }
  return words ? coded / words : 0;
}

function tallyFor(pids, pred = () => true) {
  const t = newTally();
  t.staleKeys = [];
  for (const pid of pids) {
    for (const r of responsesOf(pid)) {
      if (!pred(r)) continue;
      if (r.stale) { t.staleKeys.push(`${r.pid} ${r.q} ${TIME_LABELS[r.t]}`); continue; }
      r.words.forEach((_, i) => addWord(t, r.codes[0][i], r.codes[1][i]));
    }
  }
  return t;
}

// ---------------------------------------------------------------- ID list

function renderIdList() {
  const el = $('idlist');
  el.innerHTML = '';
  const vis = D.participants.filter((p) => passesFilter(p));
  const head = document.createElement('div');
  head.className = 'list-summary';
  head.textContent = `${selected.size} ticked · ${vis.length} shown`;
  el.appendChild(head);
  for (const p of vis) {
    const row = document.createElement('label');
    row.className = 'row-item id-row' + (p.id === detailId ? ' active' : '');
    const a = coverage(p.id, 0), b = coverage(p.id, 1);
    row.innerHTML = `<input type="checkbox" ${selected.has(p.id) ? 'checked' : ''}>
      <span class="id-name">${escapeHtml(p.id)}</span>
      <span class="cov" title="share of words coded by Coder 1 / Coder 2">${Math.round(100 * a)}% / ${Math.round(100 * b)}%</span>`;
    row.querySelector('input').addEventListener('change', (e) => {
      if (e.target.checked) selected.add(p.id); else selected.delete(p.id);
      saveSelection();
      renderAll();
    });
    el.appendChild(row);
  }
}

function tick(pred, on) {
  for (const p of D.participants.filter((p) => passesFilter(p) && pred(p))) {
    if (on) selected.add(p.id); else selected.delete(p.id);
  }
  saveSelection();
  renderAll();
}

$('tick-shown').addEventListener('click', () => tick(() => true, true));
$('untick-shown').addEventListener('click', () => tick(() => true, false));
$('tick-both').addEventListener('click', () => tick((p) => coverage(p.id, 0) > 0 && coverage(p.id, 1) > 0, true));
$('use-pasted').addEventListener('click', () => {
  const ids = $('paste-ids').value.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  const known = ids.filter((id) => byId[id]);
  const unknown = ids.filter((id) => !byId[id]);
  selected = new Set(known);
  saveSelection();
  $('paste-report').textContent = `${known.length} IDs ticked` +
    (unknown.length ? `; not in the data: ${unknown.join(', ')}` : '');
  renderAll();
});

// ---------------------------------------------------------------- results

function renderSummary(pids) {
  const t = tallyFor(pids);
  const k = kappaOf(t);
  const excluded = t.onlyA + t.onlyB + t.none + t.mixed;
  $('intro').hidden = pids.length > 0;
  if (!pids.length) { $('summary').innerHTML = ''; $('tables').innerHTML = ''; return; }
  $('summary').innerHTML = `
    <div class="cards">
      <div class="card"><div class="big">${fmtK(k.kappa)}</div>Cohen's κ</div>
      <div class="card"><div class="big">${fmtP(k.po)}</div>agreement</div>
      <div class="card"><div class="big">${t.n}</div>words compared</div>
      <div class="card"><div class="big">${pids.length}</div>IDs</div>
    </div>
    <p class="small">Left out: ${excluded} words — coded by Coder 1 only: ${t.onlyA}, by Coder 2 only: ${t.onlyB},
      by neither: ${t.none}, given two codes by one coder: ${t.mixed}.
      ${t.staleKeys.length ? `<br><span class="error">Also left out, because the answer's text changed since it was
      coded: ${t.staleKeys.map(escapeHtml).join('; ')}.</span>` : ''}</p>`;

  // Confusion matrix
  const rowsum = (a) => ORIENT_KEYS.reduce((s, b) => s + t.m[a][b], 0);
  const colsum = (b) => ORIENT_KEYS.reduce((s, a) => s + t.m[a][b], 0);
  let html = `<h3>Confusion matrix <small>(rows: ${escapeHtml(D.coders[0].name)}, columns: ${escapeHtml(D.coders[1].name)})</small></h3>
    <table class="matrix"><tr><th></th>${ORIENT_KEYS.map((b) => `<th>${ORIENT[b].label}</th>`).join('')}<th>total</th></tr>`;
  for (const a of ORIENT_KEYS) {
    html += `<tr><th>${ORIENT[a].label}</th>${ORIENT_KEYS.map((b) =>
      `<td class="${a === b ? 'diag' : (t.m[a][b] ? 'off' : '')}">${t.m[a][b]}</td>`).join('')}<td class="tot">${rowsum(a)}</td></tr>`;
  }
  html += `<tr><th>total</th>${ORIENT_KEYS.map((b) => `<td class="tot">${colsum(b)}</td>`).join('')}<td class="tot">${t.n}</td></tr></table>`;

  // Per code
  html += `<h3>Per code</h3><table class="stats"><tr><th>code</th><th>Coder 1</th><th>Coder 2</th><th>both</th>
    <th title="2 × both ÷ (Coder 1 + Coder 2)">specific agreement</th></tr>`;
  for (const c of ORIENT_KEYS) {
    const a = rowsum(c), b = colsum(c), both = t.m[c][c];
    html += `<tr><td><span class="swatch" style="background:${ORIENT[c].color}"></span>${ORIENT[c].label}</td>
      <td>${a}</td><td>${b}</td><td>${both}</td><td>${a + b ? fmtP((2 * both) / (a + b)) : '—'}</td></tr>`;
  }
  html += '</table>';

  // By question
  html += `<h3>By question</h3><table class="stats"><tr><th>question</th><th>κ</th><th>agreement</th><th>words</th></tr>`;
  for (const q of D.questions) {
    const tq = tallyFor(pids, (r) => r.q === q);
    const kq = kappaOf(tq);
    html += `<tr><td>${escapeHtml(q)}</td><td>${fmtK(kq.kappa)}</td><td>${fmtP(kq.po)}</td><td>${tq.n}</td></tr>`;
  }
  html += '</table>';

  // Per participant
  const rows = pids.map((pid) => {
    const tp = tallyFor([pid]);
    return { pid, t: tp, k: kappaOf(tp) };
  }).sort((x, y) => (x.k.po ?? 2) - (y.k.po ?? 2) || x.pid.localeCompare(y.pid));
  html += `<h3>Per participant <small>(lowest agreement first; click to see both codings)</small></h3>
    <table class="stats clickable"><tr><th>id</th><th>words</th><th>agreement</th><th>κ</th><th>left out</th></tr>`;
  for (const r of rows) {
    const left = r.t.onlyA + r.t.onlyB + r.t.none + r.t.mixed;
    html += `<tr data-id="${escapeHtml(r.pid)}" class="${r.pid === detailId ? 'active' : ''}"><td>${escapeHtml(r.pid)}</td><td>${r.t.n}</td>
      <td>${fmtP(r.k.po)}</td><td>${fmtK(r.k.kappa)}</td><td>${left}${r.t.staleKeys.length ? ' ⚠' : ''}</td></tr>`;
  }
  html += '</table>';
  $('tables').innerHTML = html;
  $('tables').querySelectorAll('tr[data-id]').forEach((tr) =>
    tr.addEventListener('click', () => { detailId = tr.dataset.id; renderAll(); $('detail').scrollIntoView({ behavior: 'smooth' }); }));
}

function describe(c) { return c === MIXED ? 'two codes' : (c ? ORIENT[c].label : 'uncoded'); }

function renderDetail() {
  const el = $('detail');
  el.innerHTML = '';
  if (!detailId || !byId[detailId]) return;
  const p = byId[detailId];
  el.innerHTML = `<h3>${escapeHtml(p.id)} <small>${escapeHtml(p.site)} · group ${escapeHtml(p.group || '?')}
    — red outline: the coders disagree; dotted: only one coder coded it</small></h3>
    <div class="legend">${ORIENT_KEYS.map((k) => `<span><span class="swatch" style="background:${ORIENT[k].color}"></span>${ORIENT[k].label}</span>`).join(' ')}</div>`;
  for (const q of D.questions) {
    const block = document.createElement('div');
    block.className = 'question';
    block.innerHTML = `<h2>${escapeHtml(q)}</h2>`;
    for (const t of D.times) {
      const r = perResponse[`${p.id}|${q}|${t}`];
      if (!r) continue;
      const wrap = document.createElement('div');
      wrap.className = 'irr-answer';
      wrap.innerHTML = `<div class="answer-label">${TIME_LABELS[t]}${r.stale ? ' <span class="error">(text changed since coded: left out)</span>' : ''}</div>`;
      const mark = (i) => {
        const a = r.codes[0][i], b = r.codes[1][i];
        if (a && b && a !== b) return 'disagree';
        if (!!a !== !!b) return 'one-sided';
        return '';
      };
      const title = (i) => `Coder 1: ${describe(r.codes[0][i])} · Coder 2: ${describe(r.codes[1][i])}`;
      [0, 1].forEach((ci) => {
        const line = document.createElement('div');
        line.className = 'coder-line';
        line.innerHTML = `<span class="coder-tag" title="${escapeHtml(D.coders[ci].file)}">Coder ${ci + 1}</span>`;
        const disp = document.createElement('div');
        disp.className = 'text-display compact';
        renderWords(disp, r.text, r.words, r.codes[ci], { mark, title });
        line.appendChild(disp);
        wrap.appendChild(line);
      });
      block.appendChild(wrap);
    }
    el.appendChild(block);
  }
}

function renderAll() {
  const pids = D.participants.map((p) => p.id).filter((id) => selected.has(id));
  renderIdList();
  renderSummary(pids);
  renderDetail();
}

// ---------------------------------------------------------------- loading

async function load() {
  setStatus('Loading…');
  try {
    D = await api('/api/irr/load', { data: $('p-data').value, a: $('p-a').value, b: $('p-b').value });
  } catch (e) {
    setStatus(e.message, true);
    return;
  }
  byId = Object.fromEntries(D.participants.map((p) => [p.id, p]));
  D.coders[0].name = `Coder 1 (${D.coders[0].file})`;
  D.coders[1].name = `Coder 2 (${D.coders[1].file})`;
  prepare();
  try { selected = new Set(JSON.parse(localStorage.getItem(STORE_KEY) || '[]').filter((id) => byId[id])); }
  catch (e) { selected = new Set(); }
  passesFilter = setupFilters($('filters'), D.participants, renderIdList);
  setStatus(`Loaded ${D.participants.length} participants`);
  renderAll();
}

$('load-btn').addEventListener('click', load);

(async function init() {
  const paths = await api('/api/irr/last-session');
  $('p-data').value = paths.data || '';
  $('p-a').value = paths.a || '';
  $('p-b').value = paths.b || '';
  if (paths.data && paths.a && paths.b) load();
})();
