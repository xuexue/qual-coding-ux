"use strict";
// Coding page: prf-open's concept codes without +/-/=, highlighted on each answer separately.

const S = {
  data: null,           // snapshot from the server
  pid: null,
  selection: null,      // {field, start, end, text}
  closedThemes: new Set(),
  themeColors: new Map(),
};

function colorFor(h) {
  if (h.code === S.data.proposeCode) return PROPOSAL_COLOR;
  if (!S.codeSet.has(h.code)) return OTHER_COLOR;
  return S.themeColors.get(S.themeOf.get(h.code)) || OTHER_COLOR;
}

const labelOf = (h) => (h.code === S.data.proposeCode ? S.data.proposeLabel : h.code);

// ------------------------------------------------------------ loading

function formValues(form) {
  return Object.fromEntries([...form.elements].filter((e) => e.name).map((e) => [e.name, e.value]));
}

function fillForms(paths) {
  for (const input of $("#load-form").querySelectorAll("input")) {
    if (paths && paths[input.name]) { input.value = paths[input.name]; showPathEnd(input); }
  }
}

function applySnapshot(snap) {
  S.data = snap;
  S.themeColors = buildThemeColors(snap.codebook);
  S.codeSet = new Set(snap.codebook.map((c) => c.code));
  S.themeOf = new Map(snap.codebook.map((c) => [c.code, c.theme]));
  if (!snap.participants.find((p) => p.id === S.pid)) S.pid = (snap.participants[0] || {}).id || null;
  fillSiteFilter(snap.participants);
  fillForms(snap.paths);
  renderAll();
}

async function onLoad(ev) {
  ev.preventDefault();
  try {
    const snap = await api("POST", "/api/load", formValues($("#load-form")));
    applySnapshot(snap);
    setStatus(`Loaded ${snap.participants.length} participants, ${snap.highlights.length} highlights.` +
      (snap.notice ? ` ${snap.notice}` : ""));
  } catch (e) {
    setStatus(e.message, true);
  }
}

// ------------------------------------------------------------ rendering

function renderAll() {
  renderParticipants();
  renderResponses();
  renderCodebook();
  renderProposals();
  renderImportInfo();
}

function highlightsFor(pid) {
  return S.data ? S.data.highlights.filter((h) => h.participant_id === pid) : [];
}

function answersOf(p) {
  const out = [];
  for (const q of S.data.questions) {
    for (const t of S.data.times) {
      const text = (p.responses[q] || {})[t] || "";
      if (text.trim()) out.push({ field: `${q}|${t}`, q, t, text });
    }
  }
  return out;
}

function renderParticipants() {
  const list = $("#participant-list");
  if (!S.data) return;
  const items = filterParticipants(S.data.participants).map((p) => {
    const hs = highlightsFor(p.id);
    const answers = answersOf(p);
    const coded = answers.filter((a) => hs.some((h) => h.field === a.field)).length;
    return el("li", { class: p.id === S.pid ? "selected" : "", onclick: () => selectParticipant(p.id) },
      el("span", { class: "pid" }, p.id),
      el("span", { class: "badges" },
        el("span", { class: "badge" + (coded === answers.length ? " done" : ""), title: "answers with at least one code" },
          `${coded}/${answers.length}`),
        el("span", { class: "badge" + (hs.length ? " done" : ""), title: "highlights" }, `${hs.length}c`)));
  });
  list.replaceChildren(...items);
  if (!items.length) list.append(el("li", { class: "empty" }, "No participants match."));
}

function selectParticipant(pid) {
  S.pid = pid;
  S.selection = null;
  closeCodePopup();
  renderAll();
  const sel = $("#participant-list li.selected");
  if (sel) sel.scrollIntoView({ block: "nearest" });
}

function currentParticipant() {
  return S.data && S.data.participants.find((p) => p.id === S.pid);
}

function renderResponses() {
  const box = $("#responses");
  const p = currentParticipant();
  $("#current-pid").textContent = p ? `— ${p.id} (${p.site}, group ${p.group || "?"})` : "";
  if (!p) {
    box.replaceChildren(el("p", { class: "empty" }, S.data ? "Select a participant." : "Load a split JSON (made by import_split.py)."));
    return;
  }
  const hs = highlightsFor(p.id);
  box.replaceChildren(...S.data.questions.map((q) => {
    const times = S.data.times.filter((t) => ((p.responses[q] || {})[t] || "").trim());
    return el("div", { class: "question" },
      el("h3", {}, q),
      ...(times.length ? times : [null]).map((t) => {
        if (t === null) return el("p", { class: "empty" }, "No responses.");
        const field = `${q}|${t}`;
        const text = p.responses[q][t];
        const mine = hs.filter((h) => h.field === field);
        const textEl = el("div", { class: "text codable", dataset: { field } });
        renderSpans(textEl, text, spanItems(text, mine), S.selection && S.selection.field === field ? S.selection : null);
        return el("div", { class: "response" },
          el("div", { class: "time" }, TIME_LABELS[t] || t), textEl, highlightList(mine));
      }),
      notesBox(p.id, q));
  }));
}

/** Highlights as renderSpans items; re-anchors highlights whose text moved. */
function spanItems(text, hs) {
  const items = [];
  for (const h of hs) {
    const r = resolveAnchor(text, h);
    h._stale = !r;
    if (!r) continue;
    if (r[0] !== h.start) {
      h.start = r[0]; h.end = r[1];
      api("PATCH", `/api/highlights/${h.annotation_id}`, { start: r[0], end: r[1] }).catch(() => {});
    }
    items.push({ id: h.annotation_id, s: r[0], e: r[1], tint: colorFor(h)[1],
      proposal: h.code === S.data.proposeCode, label: labelOf(h) + (h.comment ? ` — ${h.comment}` : "") });
  }
  return items;
}

function originText(h) {
  if (!h.imported_from || !h.imported_from.length) return "";
  return "imported from prf-open: " + h.imported_from.map((o) =>
    `${(o.full_code || "").replace(/^-/, "−")}${o.transition ? ` (${o.transition})` : ""}`).join(", ");
}

function impliedByText(h) {
  const parent = S.data.highlights.find((o) => o.annotation_id === h.implied_by);
  return parent ? ` by ${labelOf(parent)}` : "";
}

const NOTE_LABELS = { pp: "Pre → Post", pd: "Pre/Post → Delay-post" };

/** The notes on one question (imported from prf-open by import_split.py), editable; saved to
 *  the split JSON when the box loses focus, or after a pause in typing. */
function notesBox(pid, q) {
  if (!S.data.notes) S.data.notes = {};
  return el("div", { class: "notes" },
    el("div", { class: "notes-head" }, "notes"),
    ...Object.entries(NOTE_LABELS).map(([k, label]) => {
      const key = `${q}_${k}`;
      const ta = el("textarea", { class: "note-text", rows: "2", placeholder: "(no note)" });
      ta.value = (S.data.notes[pid] || {})[key] || "";
      const fit = () => { ta.style.height = "auto"; ta.style.height = `${ta.scrollHeight + 2}px`; };
      let timer = null, saved = ta.value;
      const save = async () => {
        clearTimeout(timer);
        const value = ta.value;
        if (value === saved) return;
        try {
          await api("POST", "/api/notes", { participant: pid, key, value });
          saved = value;
          const entry = S.data.notes[pid] || (S.data.notes[pid] = {});
          if (value.trim()) entry[key] = value; else delete entry[key];
          setStatus(`Saved note (${q}, ${label}).`);
        } catch (e) {
          setStatus("Failed to save note: " + e.message, true);
        }
      };
      ta.addEventListener("input", () => {
        // Keep the draft locally too, so a re-render (e.g. applying a code) doesn't lose it;
        // the pending save still goes out from this (possibly detached) box.
        const entry = S.data.notes[pid] || (S.data.notes[pid] = {});
        entry[key] = ta.value;
        fit(); clearTimeout(timer); timer = setTimeout(save, 800);
      });
      ta.addEventListener("blur", save);
      requestAnimationFrame(fit);
      return el("label", { class: "note" }, el("span", { class: "note-label" }, label), ta);
    }));
}

/** The codes on one answer, under it. */
function highlightList(hs) {
  if (!hs.length) return el("div", { class: "no-codes" }, "no codes");
  return el("ul", { class: "annotation-list" }, ...hs.map((h) => {
    const [strong, tint] = colorFor(h);
    return el("li", {
      class: h._stale ? "stale" : "",
      title: `“${h.text}”` + (originText(h) ? `\n${originText(h)}` : "") + (h._stale ? "\ntext no longer found" : ""),
      onmouseenter: () => flash(h.annotation_id, true),
      onmouseleave: () => flash(h.annotation_id, false),
    },
      el("strong", { class: "ann-code" + (h.code === S.data.proposeCode ? " proposal-code" : ""),
        style: `--strong:${strong};--tint:${tint}` }, labelOf(h)),
      h.source === "imported" ? el("span", { class: "origin" }, "imported") : null,
      h.source === "implied" ? el("span", { class: "origin", title: "added because another code on this text implies it" },
        "implied" + impliedByText(h)) : null,
      el("span", { class: "snippet" }, h.text),
      h.comment ? el("span", { class: "comment" }, h.comment) : null,
      el("button", { class: "del", title: "Remove", onclick: () => deleteHighlight(h.annotation_id) }, "×"));
  }));
}

function renderCodebook() {
  const box = $("#codebook");
  if (!S.data) return;
  const themes = new Map();
  for (const c of S.data.codebook) {
    if (!themes.has(c.theme)) themes.set(c.theme, []);
    themes.get(c.theme).push(c);
  }
  if (!themes.size) {
    box.replaceChildren(el("p", { class: "empty" }, "No codebook loaded."));
    return;
  }
  box.replaceChildren(...[...themes.entries()].map(([theme, codes]) => {
    const color = S.themeColors.get(theme) || OTHER_COLOR;
    const d = el("details", { class: "theme" },
      el("summary", {}, themeDot(color), theme || "(no theme)"),
      el("div", { class: "code-list" }, ...codes.map((c) => el("button", {
        class: "code-chip", style: `--strong:${color[0]};--tint:${color[1]}`, title: c.description || c.code,
        onclick: () => (S.selection ? applyCode(c) : setStatus("Highlight some text first.", true)),
      }, c.code))));
    d.open = !S.closedThemes.has(theme);
    d.addEventListener("toggle", () => { if (d.open) S.closedThemes.delete(theme); else S.closedThemes.add(theme); });
    return d;
  }));
}

function renderProposals() {
  const box = $("#proposals");
  const props = S.data ? S.data.highlights.filter((h) => h.code === S.data.proposeCode) : [];
  if (!props.length) { box.replaceChildren(); return; }
  box.replaceChildren(el("details", { class: "theme proposals", open: "" },
    el("summary", {}, "Proposed codes", el("span", { class: "count" }, ` ${props.length}`)),
    el("ul", { class: "proposal-list" }, ...props.map((h) => el("li", {
      class: h.participant_id === S.pid ? "current" : "",
      title: `“${h.text}”`, onclick: () => selectParticipant(h.participant_id),
    }, el("span", { class: "pid" }, h.participant_id), el("span", { class: "snippet" }, h.comment || h.text))))));
}

function renderImportInfo() {
  const box = $("#import-info");
  const imp = S.data && S.data.import;
  if (!imp) { box.replaceChildren(); return; }
  box.replaceChildren(el("details", { class: "theme import" },
    el("summary", {}, "Imported from prf-open"),
    el("div", { class: "small" }, `${imp.source.split("/").pop()} · ${imp.imported_at}`),
    el("table", { class: "stats" }, ...Object.entries(imp.stats).map(([k, v]) => el("tr", {}, el("td", {}, k), el("td", {}, String(v))))),
    Object.keys(imp.not_in_codebook || {}).length
      ? el("div", { class: "small" }, "Not in the codebook (kept, grey): " +
          Object.entries(imp.not_in_codebook).map(([c, n]) => `${c} (${n})`).join(", "))
      : null));
}

// ------------------------------------------------------------ coding

async function applyCode(code) {
  const sel = S.selection;
  if (!sel) { setStatus("Highlight some text first.", true); return; }
  let body;
  if (code === null) {
    const comment = prompt("Describe the proposed code (optional):", "");
    if (comment === null) return;
    body = { code: S.data.proposeCode, theme: "", comment };
  } else {
    body = { code: code.code, theme: code.theme };
  }
  try {
    const res = await api("POST", "/api/highlights", { ...body, ...sel, participant: S.pid });
    const [h, ...implied] = res.highlights;
    S.data.highlights.push(...res.highlights);
    S.selection = null;
    closeCodePopup();
    window.getSelection().removeAllRanges();
    renderAll();
    setStatus(`Applied ${labelOf(h)}` + (implied.length ? ` (and ${implied.map(labelOf).join(", ")}, implied)` : ""));
  } catch (e) {
    setStatus("Failed to save code: " + e.message, true);
  }
}

async function deleteHighlight(id) {
  try {
    const res = await api("DELETE", `/api/highlights/${id}`);
    const gone = new Set(res.deleted || [id]);
    S.data.highlights = S.data.highlights.filter((h) => !gone.has(h.annotation_id));
    S.data.highlights.push(...(res.added || []));
    renderAll();
    if ((res.added || []).length) {
      setStatus(`${res.added.map(labelOf).join(", ")} kept: it is implied by another code on this text.`);
    } else if (gone.size > 1) {
      setStatus(`Removed, with ${gone.size - 1} implied code(s).`);
    }
  } catch (e) {
    setStatus("Failed to delete: " + e.message, true);
  }
}

function offsetIn(container, node, offset) {
  const r = document.createRange();
  r.selectNodeContents(container);
  r.setEnd(node, offset);
  return r.toString().length;
}

function captureSelection() {
  if (!S.pid) return;
  const sel = window.getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return;
  const range = sel.getRangeAt(0);
  const host = (n) => (n.nodeType === 1 ? n : n.parentElement).closest(".codable");
  const c = host(range.startContainer);
  if (!c || c !== host(range.endContainer)) {
    if (c || host(range.endContainer)) setStatus("Select text within a single answer.", true);
    return;
  }
  let start = offsetIn(c, range.startContainer, range.startOffset);
  let end = offsetIn(c, range.endContainer, range.endOffset);
  const full = c.textContent;
  while (start < end && /\s/.test(full[start])) start++;
  while (end > start && /\s/.test(full[end - 1])) end--;
  if (start === end) return;
  S.selection = { field: c.dataset.field, start, end, text: full.slice(start, end) };
  const rect = range.getBoundingClientRect();
  sel.removeAllRanges();
  renderResponses();
  openCodePopup(rect);
}

function clearSelection() {
  S.selection = null;
  closeCodePopup();
  renderResponses();
}

// ------------------------------------------------------------ autocomplete popup

const popup = { el: null, input: null, list: null, items: [], active: 0 };

function codeCandidates(text) {
  const q = text.trim().toLowerCase();
  const out = [];
  S.data.codebook.forEach((c, i) => {
    const name = c.code.toLowerCase();
    let score;
    if (!q) score = 3;
    else if (name.startsWith(q)) score = 0;
    else if (name.split(/[-_\s]+/).some((w) => w.startsWith(q))) score = 1;
    else if (name.includes(q)) score = 2;
    else if (`${c.theme} ${c.description}`.toLowerCase().includes(q)) score = 4;
    else return;
    out.push({ c, score, i });
  });
  out.sort((a, b) => a.score - b.score || a.i - b.i);
  return [...out.slice(0, 40), { propose: true }];
}

function buildCodePopup() {
  popup.input = el("input", { placeholder: "Type a code… (↑↓, Enter, Esc)" });
  popup.list = el("ul");
  popup.el = el("div", { id: "code-popup", hidden: "" }, popup.input, popup.list);
  document.body.append(popup.el);
  popup.input.addEventListener("input", renderCodePopupList);
  popup.input.addEventListener("keydown", (ev) => {
    const n = popup.items.length;
    if (ev.key === "ArrowDown") { popup.active = (popup.active + 1) % n; renderActive(); }
    else if (ev.key === "ArrowUp") { popup.active = (popup.active - 1 + n) % n; renderActive(); }
    else if (ev.key === "Enter" || ev.key === "Tab") applyCandidate(popup.items[popup.active]);
    else if (ev.key === "Escape") clearSelection();
    else return;
    ev.preventDefault();
  });
  document.addEventListener("mousedown", (ev) => {
    if (!popup.el.hidden && !popup.el.contains(ev.target) && !ev.target.closest("#col-codes")) closeCodePopup();
  });
}

function openCodePopup(rect) {
  if (!popup.el) buildCodePopup();
  popup.input.value = "";
  popup.el.hidden = false;
  renderCodePopupList();
  const w = popup.el.offsetWidth, h = popup.el.offsetHeight;
  let top = rect.bottom + 4;
  if (top + h > window.innerHeight - 8) top = Math.max(8, rect.top - h - 4);
  popup.el.style.top = `${top}px`;
  popup.el.style.left = `${Math.min(Math.max(8, rect.left), window.innerWidth - w - 8)}px`;
  popup.input.focus({ preventScroll: true });
}

function closeCodePopup() {
  if (popup.el) popup.el.hidden = true;
}

function renderCodePopupList() {
  popup.items = codeCandidates(popup.input.value);
  popup.active = 0;
  popup.list.replaceChildren(...popup.items.map((it, idx) => {
    const li = it.propose
      ? el("li", { class: "propose" }, "＋ Propose new code")
      : el("li", { title: it.c.description },
          el("span", { class: "popup-code" }, themeDot(S.themeColors.get(it.c.theme) || OTHER_COLOR), el("strong", {}, it.c.code)),
          el("span", { class: "theme-hint" }, it.c.theme));
    li.addEventListener("mousedown", (ev) => { ev.preventDefault(); applyCandidate(it); });
    li.addEventListener("mousemove", () => { if (popup.active !== idx) { popup.active = idx; renderActive(); } });
    return li;
  }));
  renderActive();
}

function renderActive() {
  [...popup.list.children].forEach((li, i) => li.classList.toggle("active", i === popup.active));
  const li = popup.list.children[popup.active];
  if (li) li.scrollIntoView({ block: "nearest" });
}

function applyCandidate(it) {
  if (!it) return;
  applyCode(it.propose ? null : it.c);
}

// ------------------------------------------------------------ events

function moveParticipant(step) {
  const vis = filterParticipants(S.data.participants);
  if (!vis.length) return;
  const i = vis.findIndex((p) => p.id === S.pid);
  const next = vis[Math.min(vis.length - 1, Math.max(0, i + step))];
  if (next) selectParticipant(next.id);
}

async function init() {
  const snap = await api("GET", "/api/state");
  const last = await api("GET", "/api/last-session");
  fillForms(last);
  for (const input of $("#load-form").querySelectorAll("input")) {
    addBrowseButton(input, input.parentElement.title || input.name, input.name === "split");
  }
  $("#load-form").addEventListener("submit", onLoad);
  bindFilters(renderParticipants);
  document.addEventListener("mouseup", (ev) => {
    if (ev.target.closest(".codable")) setTimeout(captureSelection, 0);
  });
  document.addEventListener("keydown", (ev) => {
    if (!S.data || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (ev.target.closest("input, textarea, select")) return;
    if (ev.key === "j") moveParticipant(1);
    else if (ev.key === "k") moveParticipant(-1);
  });
  if (snap.paths.split) applySnapshot(snap);
}

init().catch((e) => setStatus(e.message, true));
