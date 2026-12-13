"use strict";
// Verify page (spec.txt, VERIFYING +/-/=): run the checks in checks.js on each coder's own codes
// and list the conflicts and the −X that would be auto-added. Read-only; uses the analysis files.

const V = {
  data: null,
  participants: new Map(),
  results: [],          // [{pid, ci, type: "conflict" | "auto", question, transition, code, text}]
  hiddenCoders: new Set(),
};
const KIND_LABEL = {
  "two-modifiers": "two modifiers", "not-before": "not before", "return-to-pre": "return-to-pre",
};

async function init() {
  bindEvents();
  const opened = await openingSnapshot();
  if (!opened) return;
  applySnapshot(opened.snap);
  if (opened.fresh) setStatus(...loadedMessage(opened.snap, V.recoded));
}

async function loadFromForm() {
  try {
    applySnapshot(await loadFilesFromForm());
    setStatus(...loadedMessage(V.data, V.recoded));
  } catch (e) {
    setStatus(e.message, true);
  }
}

function applySnapshot(snap) {
  V.data = snap;
  V.participants = new Map(snap.participants.map((p) => [p.id, p]));
  // Same code merges and pattern-code rules as the analysis page.
  V.recoded = normalizeCodes(snap.coders, snap.codebook, snap.codeMerges || {}, snap.proposeCode);
  const isPattern = patternTester(snap.codebook);
  V.results = [];
  snap.coders.forEach((coder, ci) => {
    for (const [pid, anns] of byParticipant(coder.annotations.filter((a) => !a._auto))) {
      const p = V.participants.get(pid);
      if (!p) continue;
      const r = checkParticipant(anns, snap.questions, (q) => answeredDelay(p, q), isPattern);
      for (const c of r.conflicts) V.results.push({ pid, ci, type: "conflict", ...c, label: KIND_LABEL[c.kind], text: c.message });
      for (const i of r.inferred) V.results.push({ pid, ci, type: "auto", ...i, label: `−${i.code}`, text: i.reason });
    }
  });
  fillSiteFilter(snap.participants);
  renderCoderToggles();
  render();
}

function renderCoderToggles() {
  $("#coder-toggles").replaceChildren(...V.data.coders.map((c, ci) => {
    const box = el("input", { type: "checkbox" });
    box.checked = !V.hiddenCoders.has(ci);
    box.addEventListener("change", () => {
      if (box.checked) V.hiddenCoders.delete(ci); else V.hiddenCoders.add(ci);
      render();
    });
    return el("label", { class: "small", title: c.path }, box, " ", coderChip(ci));
  }));
}

function coderChip(ci) {
  const [strong, tint] = coderColor(ci);
  return el("span", { class: "coder-chip small", style: `--strong:${strong};--tint:${tint}` }, V.data.coders[ci].name);
}

function render() {
  if (!V.data) return;
  const ps = filterParticipants(V.data.participants);
  const showC = $("#show-conflicts").checked, showA = $("#show-auto").checked;
  const shown = V.results.filter((r) => !V.hiddenCoders.has(r.ci) &&
    ((r.type === "conflict" && showC) || (r.type === "auto" && showA)));
  const byPid = new Map();
  for (const r of shown) {
    if (!byPid.has(r.pid)) byPid.set(r.pid, []);
    byPid.get(r.pid).push(r);
  }

  const ids = new Set(ps.map((p) => p.id));
  const count = (ci, type) => shown.filter((r) => r.ci === ci && r.type === type && ids.has(r.pid)).length;
  const perCoder = V.data.coders.map((_, ci) => ({ c: count(ci, "conflict"), a: count(ci, "auto") }));
  $("#v-summary").replaceChildren(...V.data.coders.map((_, ci) => V.hiddenCoders.has(ci) ? null
    : el("span", { style: "margin-right:14px" }, coderChip(ci), ` ${perCoder[ci].c} conflict(s), ${perCoder[ci].a} auto −`)));

  const order = (r) => [NOTE_ORDER.indexOf(r.transition), r.ci, r.type === "conflict" ? 0 : 1];
  const cmp = (x, y) => { const a = order(x), b = order(y); return a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || x.code.localeCompare(y.code); };
  const blocks = ps.filter((p) => byPid.has(p.id)).map((p) => el("div", { class: "v-part" },
    el("div", { class: "v-part-head" }, el("strong", {}, p.id), el("span", { class: "where" }, ` ${p.site}, group ${p.group || "?"}`)),
    ...byPid.get(p.id).sort(cmp).map((r) => el("div", { class: `v-row ${r.type}` },
      coderChip(r.ci),
      el("span", { class: "where" }, r.question + (r.transition.endsWith("_pd") ? " →delay" : " pre→post")),
      el("span", { class: "v-kind" }, r.type === "conflict" ? `⚠ ${r.label}` : r.label),
      el("span", {}, r.text)))));
  $("#v-list").replaceChildren(...(blocks.length ? blocks
    : [el("p", { class: "empty" }, "Nothing to show for the selected participants and coders.")]));
}

function bindEvents() {
  setupFilesForm(loadFromForm);
  $("#filter-site").addEventListener("change", render);
  $("#filter-search").addEventListener("input", render);
  document.querySelectorAll(".group-filter input").forEach((i) => i.addEventListener("change", render));
  $("#show-conflicts").addEventListener("change", render);
  $("#show-auto").addEventListener("change", render);
}

init().catch((e) => setStatus(e.message, true));
