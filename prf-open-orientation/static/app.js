// Coding page: code each word of a participant's goodatml / discipline answers as
// model / apply / both / neither. Every change is saved to the coder's JSON right away.

let D = null;            // snapshot from /api/load
let byId = {};           // participant id -> participant
let wordCache = {};      // response key -> words
let currentId = null;
let pending = null;      // {key, start, end}: the selected words
let passesFilter = () => true;

const $ = (id) => document.getElementById(id);
const statusEl = $('status');

function setStatus(msg, isError) {
  statusEl.textContent = msg;
  statusEl.className = isError ? 'error' : '';
}

function keyOf(pid, q, t) { return `${pid}|${q}|${t}`; }

function answersOf(p) {
  const out = [];
  for (const q of D.questions) {
    for (const t of D.times) {
      const text = p.responses[q][t] || '';
      if (text.trim()) out.push({ key: keyOf(p.id, q, t), q, t, text });
    }
  }
  return out;
}

function wordsFor(key, text) {
  if (!wordCache[key]) wordCache[key] = wordsOf(text);
  return wordCache[key];
}

function codesFor(key, text) {
  return wordCodes(text, D.responses[key] || [], wordsFor(key, text));
}

function progress(p) {
  let words = 0, open = 0;
  for (const a of answersOf(p)) {
    const codes = codesFor(a.key, a.text);
    words += codes.length;
    open += codes.filter((c) => !c || c === MIXED).length;
  }
  return { words, open, stale: answersOf(p).filter((a) => D.stale.includes(a.key)).length };
}

// ---------------------------------------------------------------- participant list

function visibleParticipants() {
  return D.participants.filter((p) => passesFilter(p));
}

function renderList() {
  const el = $('plist');
  el.innerHTML = '';
  const vis = visibleParticipants();
  const summary = document.createElement('div');
  summary.className = 'list-summary';
  const done = vis.filter((p) => progress(p).open === 0).length;
  summary.textContent = `${vis.length} participants · ${done} fully coded`;
  el.appendChild(summary);
  for (const p of vis) {
    const pr = progress(p);
    const item = document.createElement('div');
    item.className = 'row-item' + (p.id === currentId ? ' active' : '');
    item.dataset.id = p.id;
    item.innerHTML = `<span>${escapeHtml(p.id)} <small>${escapeHtml(p.site)}</small></span>`;
    const icon = document.createElement('span');
    if (pr.stale) { icon.className = 'icon warn'; icon.textContent = '⚠ text changed'; }
    else if (pr.open === 0) { icon.className = 'icon complete'; icon.textContent = '✓'; }
    else { icon.className = 'icon incomplete'; icon.textContent = `${pr.open}/${pr.words}`; icon.title = 'words not coded yet'; }
    item.appendChild(icon);
    item.addEventListener('click', () => selectParticipant(p.id));
    el.appendChild(item);
  }
}

function updateListItem(pid) {
  // Cheap enough to re-render the whole list; keeps the summary line right too.
  const scroll = $('plist').scrollTop;
  renderList();
  $('plist').scrollTop = scroll;
}

// ---------------------------------------------------------------- answers

function selectParticipant(pid) {
  currentId = pid;
  pending = null;
  renderList();
  const active = $('plist').querySelector('.row-item.active');
  if (active) active.scrollIntoView({ block: 'nearest' });
  renderParticipant();
}

function renderParticipant() {
  const p = byId[currentId];
  const answersEl = $('answers');
  answersEl.innerHTML = '';
  if (!p) {
    $('pmeta').textContent = '';
    $('comment-wrap').hidden = true;
    return;
  }
  renderMeta();
  for (const q of D.questions) {
    const block = document.createElement('div');
    block.className = 'question';
    block.innerHTML = `<h2>${escapeHtml(q)}</h2>`;
    const grid = document.createElement('div');
    grid.className = 'times';
    for (const t of D.times) {
      const text = p.responses[q][t] || '';
      const col = document.createElement('div');
      col.className = 'answer';
      col.innerHTML = `<div class="answer-label">${TIME_LABELS[t] || t}</div>`;
      if (!text.trim()) {
        col.innerHTML += '<div class="no-answer">(no answer)</div>';
      } else {
        const key = keyOf(p.id, q, t);
        if (D.stale.includes(key)) {
          col.innerHTML += `<div class="stale">This answer's text changed since it was coded, so the
            highlights may be off by a few characters. Recoding any words here clears this warning.</div>`;
        }
        const disp = document.createElement('div');
        disp.className = 'text-display';
        disp.dataset.key = key;
        renderWords(disp, text, wordsFor(key, text), codesFor(key, text));
        col.appendChild(disp);
      }
      grid.appendChild(col);
    }
    block.appendChild(grid);
    answersEl.appendChild(block);
  }
  $('comment-wrap').hidden = false;
  $('comment-box').value = (D.comments || {})[p.id] || '';
}

function rerenderAnswer(key) {
  const disp = $('answers').querySelector(`.text-display[data-key="${CSS.escape(key)}"]`);
  const [pid, q, t] = key.split('|');
  const text = byId[pid].responses[q][t];
  if (disp) renderWords(disp, text, wordsFor(key, text), codesFor(key, text));
  const stale = disp && disp.parentElement.querySelector('.stale');
  if (stale && !D.stale.includes(key)) stale.remove();
  renderMeta();
}

function renderMeta() {
  const p = byId[currentId];
  const pr = progress(p);
  $('pmeta').innerHTML = `<strong>${escapeHtml(p.id)}</strong> · ${escapeHtml(p.site)} · group ${escapeHtml(p.group || '?')}
    — ${pr.open ? `${pr.open} of ${pr.words} words not coded yet` : `all ${pr.words} words coded`}`;
}

// ---------------------------------------------------------------- selecting and coding

function captureSelection() {
  const sel = window.getSelection();
  pending = null;
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
  const a = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
  const disp = a && a.closest('.text-display');
  if (!disp || !disp.contains(sel.focusNode)) return;
  let start = textOffset(disp, sel.anchorNode, sel.anchorOffset);
  let end = textOffset(disp, sel.focusNode, sel.focusOffset);
  if (start > end) [start, end] = [end, start];
  if (start < end) pending = { key: disp.dataset.key, start, end };
}

async function applyCode(code) {
  if (!pending) {
    setStatus('Select some words first');
    return;
  }
  const { key, start, end } = pending;
  const [pid, q, t] = key.split('|');
  const text = byId[pid].responses[q][t];
  const words = wordsFor(key, text);
  const codes = codesFor(key, text);
  let touched = 0;
  words.forEach((w, i) => {
    if (w.start < end && w.end > start) { codes[i] = code; touched++; }
  });
  if (!touched) return;
  const before = D.responses[key];
  D.responses[key] = spansFromWordCodes(words, codes);
  pending = null;
  window.getSelection().removeAllRanges();
  D.stale = D.stale.filter((k) => k !== key);
  rerenderAnswer(key);
  updateListItem(pid);
  setStatus('Saving…');
  try {
    const r = await api('/api/spans', { key, spans: D.responses[key] });
    D.responses[key] = r.spans;
    setStatus('Saved ✓');
  } catch (e) {
    D.responses[key] = before;
    rerenderAnswer(key);
    updateListItem(pid);
    setStatus(`Not saved: ${e.message}`, true);
  }
}

function renderCodeButtons() {
  const el = $('code-buttons');
  el.innerHTML = '';
  ORIENT_KEYS.forEach((k, i) => {
    const b = document.createElement('button');
    b.className = 'code-btn';
    b.style.background = ORIENT[k].color;
    b.innerHTML = `${ORIENT[k].label} <kbd>${i + 1}</kbd>`;
    b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the text selection
    b.addEventListener('click', () => applyCode(k));
    el.appendChild(b);
  });
  const clear = document.createElement('button');
  clear.className = 'code-btn clear-btn';
  clear.innerHTML = 'Clear <kbd>0</kbd>';
  clear.addEventListener('mousedown', (e) => e.preventDefault());
  clear.addEventListener('click', () => applyCode(null));
  el.appendChild(clear);
}

function moveParticipant(step) {
  const vis = visibleParticipants();
  if (!vis.length) return;
  const i = vis.findIndex((p) => p.id === currentId);
  const next = vis[Math.min(vis.length - 1, Math.max(0, i + step))];
  if (next) selectParticipant(next.id);
}

document.addEventListener('mouseup', (e) => {
  if (e.target.closest && e.target.closest('#answers')) captureSelection();
});

document.addEventListener('keydown', (e) => {
  if (!D || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest('input, textarea, select')) return;
  if (e.key >= '1' && e.key <= '4') applyCode(ORIENT_KEYS[Number(e.key) - 1]);
  else if (e.key === '0' || e.key === 'Backspace' || e.key === 'Delete') { if (pending) { e.preventDefault(); applyCode(null); } }
  else if (e.key === 'j') moveParticipant(1);
  else if (e.key === 'k') moveParticipant(-1);
});

let commentTimer = null;
$('comment-box').addEventListener('input', () => {
  const pid = currentId;
  const value = $('comment-box').value;
  D.comments[pid] = value;
  clearTimeout(commentTimer);
  commentTimer = setTimeout(async () => {
    try {
      await api('/api/comment', { participant: pid, comment: value });
      setStatus('Saved ✓');
    } catch (e) {
      setStatus(`Comment not saved: ${e.message}`, true);
    }
  }, 600);
});

// ---------------------------------------------------------------- loading

async function load() {
  setStatus('Loading…');
  try {
    D = await api('/api/load', { data: $('p-data').value, coding: $('p-coding').value, seed: $('p-seed').value });
  } catch (e) {
    setStatus(e.message, true);
    return;
  }
  byId = Object.fromEntries(D.participants.map((p) => [p.id, p]));
  wordCache = {};
  passesFilter = setupFilters($('filters'), D.participants, renderList);
  const seeded = D.seededFrom ? ` (started from seed ${D.seededFrom.split('/').pop()})` : '';
  setStatus(`Loaded ${D.participants.length} participants${seeded}`);
  const keep = currentId && byId[currentId] ? currentId : (D.participants[0] || {}).id;
  selectParticipant(keep);
}

$('load-btn').addEventListener('click', load);

(async function init() {
  renderCodeButtons();
  const paths = await api('/api/last-session');
  $('p-data').value = paths.data || '';
  $('p-coding').value = paths.coding || '';
  $('p-seed').value = paths.seed || '';
  if (paths.data && paths.coding) load();
})();
