// Shared by the coding page (app.js) and the IRR page (irr.js).
//
// Offsets are JavaScript string positions (UTF-16), as stored in the coding JSON.
// A word is a run of non-whitespace characters (same rule as orientation_common.py).

const ORIENT = {
  model: { label: 'Model', color: '#ffd166' },
  apply: { label: 'Apply', color: '#06d6a0' },
  both: { label: 'Both', color: '#6fa8dc' },
  neither: { label: 'Neither', color: '#ef8da6' },
};
const ORIENT_KEYS = ['model', 'apply', 'both', 'neither'];
const TIME_LABELS = { '1-Pre': 'Pre', '2-Post': 'Post', '3-DelayPost': 'Delay-post' };
const MIXED = 'mixed';

function wordsOf(text) {
  const out = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(text))) out.push({ start: m.index, end: m.index + m[0].length });
  return out;
}

// Per word: null (uncoded), a code, or MIXED (spans with different codes touch the word).
function wordCodes(text, spans, words) {
  words = words || wordsOf(text);
  const sorted = (spans || []).slice().sort((a, b) => a.start - b.start);
  return words.map((w) => {
    const codes = new Set();
    for (const sp of sorted) {
      if (sp.start >= w.end) break;
      if (sp.end > w.start) codes.add(sp.code);
    }
    if (codes.size === 0) return null;
    return codes.size === 1 ? [...codes][0] : MIXED;
  });
}

// Spans from per-word codes: consecutive words with the same code become one span.
function spansFromWordCodes(words, codes) {
  const spans = [];
  let prev = null;
  words.forEach((w, i) => {
    const c = codes[i];
    if (c && c !== MIXED && c === prev) spans[spans.length - 1].end = w.end;
    else if (c && c !== MIXED) spans.push({ start: w.start, end: w.end, code: c });
    prev = c && c !== MIXED ? c : null;
  });
  return spans;
}

// Render text into el, word by word. Every character of text ends up in el, in order, so that
// selection offsets (see textOffset) are positions in text.
// opts.mark(i) -> extra class name for word i (e.g. a disagreement).
function renderWords(el, text, words, codes, opts = {}) {
  el.innerHTML = '';
  let pos = 0;
  words.forEach((w, i) => {
    if (w.start > pos) {
      const gap = document.createElement('span');
      gap.textContent = text.slice(pos, w.start);
      const c = codes[i];
      if (i > 0 && c && c !== MIXED && c === codes[i - 1]) {
        gap.style.background = ORIENT[c].color;
      }
      el.appendChild(gap);
    }
    const span = document.createElement('span');
    span.textContent = text.slice(w.start, w.end);
    span.dataset.word = i;
    const c = codes[i];
    if (c === MIXED) span.className = 'w mixed';
    else if (c) { span.className = 'w coded'; span.style.background = ORIENT[c].color; }
    else span.className = 'w uncoded';
    const extra = opts.mark && opts.mark(i);
    if (extra) span.classList.add(extra);
    if (opts.title) span.title = opts.title(i) || '';
    el.appendChild(span);
    pos = w.end;
  });
  if (pos < text.length) el.appendChild(document.createTextNode(text.slice(pos)));
}

function textOffset(container, node, offset) {
  const range = document.createRange();
  range.selectNodeContents(container);
  range.setEnd(node, offset);
  return range.toString().length;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function api(url, body) {
  const resp = await fetch(url, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || `request failed (${resp.status})`);
  return data;
}

// Participant filters shared by both pages: site select, A/B checkboxes, search box.
function setupFilters(root, participants, onChange) {
  const sites = [...new Set(participants.map((p) => p.site).filter(Boolean))].sort();
  const groups = [...new Set(participants.map((p) => p.group).filter(Boolean))].sort();
  root.innerHTML = `
    <input type="search" class="f-search" placeholder="Search id…">
    <select class="f-site"><option value="">All sites</option>
      ${sites.map((s) => `<option>${escapeHtml(s)}</option>`).join('')}</select>
    <span class="f-groups">${groups.map((g) =>
      `<label><input type="checkbox" value="${escapeHtml(g)}" checked> ${escapeHtml(g)}</label>`).join(' ')}</span>`;
  root.querySelectorAll('input, select').forEach((el) => el.addEventListener('input', onChange));
  return (p) => {
    const q = root.querySelector('.f-search').value.trim().toLowerCase();
    const site = root.querySelector('.f-site').value;
    const on = [...root.querySelectorAll('.f-groups input:checked')].map((i) => i.value);
    return (!q || p.id.toLowerCase().includes(q)) && (!site || p.site === site)
      && (!p.group || !groups.length || on.includes(p.group));
  };
}
