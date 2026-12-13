"use strict";
// Compare mode of the coding app (spec.txt, COMPARE MODE): the selected participant's codes, per
// transition, next to other coders' codes for the same participant. Other coders' files are
// read only; every change (copy a code, remove one of mine) goes through /api/annotations, i.e.
// into this coder's own highlights JSON and codes CSV. Uses S, annotationsFor, flash (app.js).

const C = {
  loaded: false,
  paths: [],
  coders: [],     // [{name, path, notes, annotations}] from /api/compare/load
  merges: {},     // CODE_MERGES from app.py: compared under the new name
  onlyDiff: localStorage.getItem("prf-compare-only-diff") === "1",
};
const ME_COLOR = ["#2d5d8a", "#d6e4f2"];
const OTHER_COLORS = [["#c45f00", "#fde0c2"], ["#2e8b57", "#cdeccf"], ["#7b4fb3", "#e2d5f3"],
  ["#b8396f", "#f8d3e3"], ["#11807f", "#c6ecec"]];
const otherColor = (i) => OTHER_COLORS[i % OTHER_COLORS.length];
const modText = (m) => (m === "-" ? "−" : m);

// ------------------------------------------------------------ loading

/** Load the other coders' files once (the last-used list, else the analysis page's coders). */
async function ensureCompareLoaded() {
  if (C.loaded || !S.data) return;
  let paths = null;
  try { paths = JSON.parse(localStorage.getItem("prf-compare-paths")); } catch { paths = null; }
  if (!Array.isArray(paths) || !paths.length) {
    try { paths = (await api("GET", "/api/compare/defaults")).paths; } catch { paths = []; }
  }
  await loadCompare(paths);
}

async function loadCompare(paths) {
  C.paths = paths;
  C.loaded = true;
  try {
    const r = await api("POST", "/api/compare/load", { paths });
    C.coders = r.coders;
    C.merges = r.codeMerges || {};
    localStorage.setItem("prf-compare-paths", JSON.stringify(paths));
    setStatus(`Comparing with ${r.coders.map((c) => c.name).join(", ") || "nobody"}` +
      (r.skipped.length ? " (your own highlights file is not compared with itself)" : ""));
  } catch (e) {
    C.coders = [];
    setStatus(e.message, true);
  }
  renderAll();
}

// ------------------------------------------------------------ comparing

function mergedCode(code) {
  const seen = new Set();
  while (C.merges[code] && !seen.has(code)) { seen.add(code); code = C.merges[code]; }
  return code;
}

/** {code, mod} an application is compared under: merged name; no modifier for pattern codes. */
function compareKey(a, isPattern) {
  if (a.code === S.data.proposeCode) return { code: S.data.proposeLabel, mod: "" };
  const code = mergedCode(a.code);
  return { code, mod: isPattern(code) ? "" : a.modifier };
}

/** Whether another coder (index into C.coders) coded this participant at all. */
function coderCoded(ci, pid) {
  return C.coders[ci].annotations.some((a) => a.participant_id === pid);
}

/**
 * Rows for one participant and transition, one per code (in codebook order): cols[0] is me,
 * cols[i + 1] is C.coders[i]; each col maps modifier -> [annotations].
 */
function compareRows(pid, tr) {
  const isPattern = patternTester(S.data.codebook);
  const rows = new Map();
  const add = (a, col) => {
    const { code, mod } = compareKey(a, isPattern);
    if (!rows.has(code)) rows.set(code, { code, theme: a.theme, cols: [0, ...C.coders].map(() => new Map()) });
    const m = rows.get(code).cols[col];
    if (!m.has(mod)) m.set(mod, []);
    m.get(mod).push(a);
  };
  annotationsFor(pid).filter((a) => a.transition === tr).forEach((a) => add(a, 0));
  C.coders.forEach((c, i) => c.annotations
    .filter((a) => a.participant_id === pid && a.transition === tr).forEach((a) => add(a, i + 1)));
  const order = new Map(S.data.codebook.map((c, i) => [c.code, i]));
  const rank = (r) => (order.has(r.code) ? order.get(r.code) : r.code === S.data.proposeLabel ? 1e9 : 1e8);
  return [...rows.values()].sort((x, y) => rank(x) - rank(y) || x.code.localeCompare(y.code));
}

/** Whether everyone who coded this participant gave the same modifiers for this row's code. */
function rowAgrees(row, pid) {
  const sig = (m) => [...m.keys()].map((k) => k || "✓").sort().join(",");  // pattern codes: "" modifier
  const mine = sig(row.cols[0]);
  return C.coders.every((_, i) => !coderCoded(i, pid) || sig(row.cols[i + 1]) === mine);
}

/** How many codes (over the four transitions) differ from the other coders, for the list badge. */
function compareDiffCount(pid) {
  if (!C.coders.some((_, i) => coderCoded(i, pid))) return null;
  return NOTE_ORDER.reduce((n, tr) => n + compareRows(pid, tr).filter((r) => !rowAgrees(r, pid)).length, 0);
}

// ------------------------------------------------------------ changing my own file

/** Give myself another coder's code: with my pending selection, their response highlight, or none. */
async function copyCode(coder, row, mod, anns, tr) {
  const theirs = anns.find((a) => a.source === "response") || anns[0];
  let where;
  if (S.selection) where = { ...S.selection };
  else if (theirs.source === "response") {
    where = { source: "response", field: theirs.field, start: theirs.start, end: theirs.end, text: theirs.text };
  } else {
    // Their highlight is on their own note (or has no text): keep the excerpt, without a highlight.
    where = { source: "copied", field: "", start: -1, end: -1, text: theirs.text || "" };
  }
  const cb = S.data.codebook.find((c) => c.code === row.code);
  const body = row.code === S.data.proposeLabel
    ? { code: S.data.proposeCode, theme: "", modifier: "", comment: theirs.comment || "" }
    : { code: row.code, theme: cb ? cb.theme : theirs.theme, modifier: cb && cb.kind === "pattern" ? "" : mod,
        comment: where.source === "copied" ? `excerpt from ${coder.name}'s note` : "" };
  try {
    const a = await api("POST", "/api/annotations", { ...body, ...where, participant: S.pid, transition: tr });
    S.data.annotations.push(a);
    S.selection = null;
    closeCodePopup();
    setStatus(`Added ${a.full_code}` + (where.source === "copied" ? " (no highlight)" : ""));
  } catch (e) {
    setStatus("Failed to add code: " + e.message, true);
  }
  renderAll();
}

/** Remove my applications of one code and modifier in one transition. */
async function removeMine(anns, label, tr) {
  if (!confirm(`Remove ${label} from ${S.data.noteColumns[tr]}? (${anns.length} highlight(s) in your file)`)) return;
  try {
    for (const a of anns) {
      await api("DELETE", `/api/annotations/${a.annotation_id}`);
      S.data.annotations = S.data.annotations.filter((x) => x.annotation_id !== a.annotation_id);
    }
    setStatus(`Removed ${label}`);
  } catch (e) {
    setStatus("Failed to remove: " + e.message, true);
  }
  renderAll();
}

// ------------------------------------------------------------ rendering

function renderCompare() {
  const box = $("#compare");
  if (!box || S.mode !== "compare" || !S.data) { if (box) box.replaceChildren(); return; }
  if (!C.loaded) { box.replaceChildren(el("p", { class: "empty" }, "Loading other coders…")); ensureCompareLoaded(); return; }
  box.replaceChildren(compareFilesForm(), ...compareBody());
}

function compareFilesForm() {
  const ta = el("textarea", { rows: 3, placeholder: "other_coder_highlights.json (one per line)" });
  ta.value = C.paths.join("\n");
  return el("details", { class: "compare-files", ...(C.coders.length ? {} : { open: "" }) },
    el("summary", {}, "Other coders: ", ...C.coders.map((c, i) => coderTag(c.name, otherColor(i)))),
    ta,
    el("div", {},
      el("button", { type: "button", onclick: () => loadCompare(ta.value.split("\n").map((s) => s.trim()).filter(Boolean)) }, "Load"),
      el("span", { class: "where" }, " Read only: changes are only ever made to your own file.")));
}

function coderTag(name, color) {
  return el("span", { class: "coder-tag", style: `--strong:${color[0]};--tint:${color[1]}` }, name);
}

function compareBody() {
  const p = currentParticipant();
  if (!p) return [el("p", { class: "empty" }, "Select a participant.")];
  if (!C.coders.length) return [el("p", { class: "empty" }, "No other coders loaded.")];
  const notCoded = C.coders.filter((_, i) => !coderCoded(i, p.id)).map((c) => c.name);
  const only = el("input", { type: "checkbox" });
  only.checked = C.onlyDiff;
  only.addEventListener("change", () => {
    C.onlyDiff = only.checked;
    localStorage.setItem("prf-compare-only-diff", only.checked ? "1" : "0");
    renderCompare();
  });
  const out = [
    el("div", { class: "compare-controls" }, el("label", { class: "small" }, only, " only differences")),
    el("p", { class: "where" }, "＋ copies a code into your file (with your selected text, if any, else their " +
      "highlight on the answer); × removes yours." +
      (notCoded.length ? ` Not coded by ${notCoded.join(", ")} (ignored).` : "")),
  ];
  for (const tr of NOTE_ORDER) out.push(compareSection(p, tr));
  return out;
}

function compareSection(p, tr) {
  const rows = compareRows(p.id, tr).filter((r) => !C.onlyDiff || !rowAgrees(r, p.id));
  const sec = el("div", { class: "compare-trans" }, el("h3", {}, S.data.noteColumns[tr]));
  if (!rows.length) {
    sec.append(el("p", { class: "empty" }, C.onlyDiff ? "No differences." : "No codes."));
  } else {
    sec.append(el("table", { class: "compare-table" },
      el("tr", {}, el("th", {}, ""), el("th", {}, coderTag("Me", ME_COLOR)),
        ...C.coders.map((c, i) => el("th", { class: coderCoded(i, p.id) ? "" : "not-coded" }, coderTag(c.name, otherColor(i))))),
      ...rows.map((r) => compareRow(p, tr, r))));
  }
  const notes = C.coders.map((c, i) => [c, i, ((c.notes[p.id] || {})[tr] || "").trim()]).filter((x) => x[2]);
  if (notes.length) {
    sec.append(el("details", { class: "their-notes" }, el("summary", {}, `Their notes (${notes.length})`),
      ...notes.map(([c, i, text]) => el("div", { class: "their-note" }, coderTag(c.name, otherColor(i)),
        theirNoteText(text, c.annotations.filter((a) => a.participant_id === p.id && a.source === "note" && a.field === tr), otherColor(i))))));
  }
  return sec;
}

function compareRow(p, tr, r) {
  const mods = (m) => [...m.keys()].sort();
  const label = (mod) => `${modText(mod)}${r.code}`;
  const mine = r.cols[0];
  const meCell = el("td", {}, ...mods(mine).map((mod) => el("span", { class: "cmp-chip me" }, modText(mod) || "✓",
    el("button", { type: "button", class: "del", title: `Remove ${label(mod)} from your file`,
      onclick: () => removeMine(mine.get(mod), label(mod), tr) }, "×"))));
  const otherCells = C.coders.map((c, i) => {
    const m = r.cols[i + 1];
    if (!coderCoded(i, p.id)) return el("td", { class: "not-coded" }, "–");
    return el("td", {}, ...mods(m).map((mod) => {
      const anns = m.get(mod);
      const title = anns.map((a) => `“${a.text}”` + (a.comment ? ` — ${a.comment}` : "")).join("\n");
      return el("span", { class: "cmp-chip", title },
        modText(mod) || "✓",
        mine.has(mod) ? null : el("button", { type: "button", class: "add", title: `Add ${label(mod)} to your file`,
          onclick: () => copyCode(c, r, mod, anns, tr) }, "＋"));
    }));
  });
  const myIds = [...mine.values()].flat().map((a) => a.annotation_id);
  return el("tr", {
    class: rowAgrees(r, p.id) ? "agree" : "differ",
    onmouseenter: () => myIds.forEach((id) => flash(id, true)),
    onmouseleave: () => myIds.forEach((id) => flash(id, false)),
  }, el("td", { class: "cmp-code", title: (S.data.codebook.find((c) => c.code === r.code) || {}).description || "" }, r.code),
  meCell, ...otherCells);
}

/** Another coder's note, with their highlights tinted (their codes on hover). */
function theirNoteText(text, anns, color) {
  const box = el("div", { class: "text" });
  const spans = anns.map((a) => { const r = resolveAnchor(text, a); return r && { s: r[0], e: r[1], a }; }).filter(Boolean);
  const cuts = [...new Set([0, text.length, ...spans.flatMap((x) => [x.s, x.e])])].sort((x, y) => x - y);
  for (let i = 0; i < cuts.length - 1; i++) {
    const piece = text.slice(cuts[i], cuts[i + 1]);
    const cover = spans.filter((x) => x.s <= cuts[i] && x.e >= cuts[i + 1]);
    box.append(cover.length
      ? el("span", { class: "their-hl", style: `background:${color[1]};border-bottom:2px solid ${color[0]}`,
          title: cover.map((x) => x.a.full_code).join("\n") }, piece)
      : document.createTextNode(piece));
  }
  return box;
}
