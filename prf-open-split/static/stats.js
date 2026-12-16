"use strict";
// Stats page: how often each code is given at Pre, Post and Delay-post (read only).
//
// The coders' codes are combined by set union: an answer has a code if ANY coder gave it.
// With question "either", a participant has a code at a time step if either of their answers
// (goodatml or discipline) at that time step has it.
//
// Who counts: participants passing the filters that at least one coder coded (gave any code).
// At each time step, the denominator is those of them who answered (the question) then; with
// "only participants who answered at all three time steps", the same people are used at each.

const S = { data: null, byCoder: [], coded: [], themeColors: new Map(), codes: [], sel: null };

const TIMES_SHORT = { "1-Pre": "Pre", "2-Post": "Post", "3-DelayPost": "Delay-post" };

function codeKey(h) {
  return h.code === S.data.proposeCode ? S.data.proposeLabel : h.code;
}

function prepare() {
  const withProps = $("#opt-proposals").checked;
  S.byCoder = S.data.coders.map((coder) => {
    const m = new Map();  // pid -> field -> Set(code)
    for (const h of coder.highlights) {
      if (h.code === S.data.proposeCode && !withProps) continue;
      if (!m.has(h.participant_id)) m.set(h.participant_id, new Map());
      const f = m.get(h.participant_id);
      if (!f.has(h.field)) f.set(h.field, new Set());
      f.get(h.field).add(codeKey(h));
    }
    return m;
  });
  S.coded = new Set(S.data.coders.flatMap((c) => c.highlights.map((h) => h.participant_id)));
  const used = new Set();
  S.byCoder.forEach((m) => m.forEach((f) => f.forEach((s) => s.forEach((c) => used.add(c)))));
  const book = S.data.codebook.map((c) => c.code);
  S.codes = [...book, ...[...used].filter((c) => !book.includes(c)).sort()];
}

const questionsFor = (q) => (q === "either" ? S.data.questions : [q]);

function answered(p, q, t) {
  return questionsFor(q).some((qq) => ((p.responses[qq] || {})[t] || "").trim());
}

/** Union over coders (and, for "either", over both questions) of the codes on p's answer(s). */
function unionCodes(pid, q, t) {
  const out = new Set();
  for (const qq of questionsFor(q)) {
    for (const m of S.byCoder) {
      const s = (m.get(pid) || new Map()).get(`${qq}|${t}`);
      if (s) s.forEach((c) => out.add(c));
    }
  }
  return out;
}

/** Participants counted: filtered, coded by anyone, and (option) answered at every time step. */
function population(q) {
  const same = $("#opt-same").checked;
  return filterParticipants(S.data.participants)
    .filter((p) => S.coded.has(p.id))
    .filter((p) => !same || S.data.times.every((t) => answered(p, q, t)));
}

function groupsShown() {
  return $("#opt-split").checked ? ["A", "B"] : ["all"];
}

const inGroup = (p, g) => g === "all" || p.group === g;
const groupLabel = (g) => (g === "all" ? "All participants" : `Group ${g}`);

function colorOf(code) {
  if (code === S.data.proposeLabel) return PROPOSAL_COLOR;
  const theme = (S.data.codebook.find((c) => c.code === code) || {}).theme;
  return S.themeColors.get(theme) || OTHER_COLOR;
}

// ------------------------------------------------------------ table

function render() {
  if (!S.data) return;
  prepare();
  const q = $("#opt-question").value;
  const pop = population(q);
  const groups = groupsShown();
  const times = S.data.times;

  // members[g][t]: participants answering at t; has[g][t]: Map(code -> [participants]).
  const members = {}, has = {};
  for (const g of groups) {
    members[g] = {};
    has[g] = {};
    for (const t of times) {
      members[g][t] = pop.filter((p) => inGroup(p, g) && answered(p, q, t));
      const m = new Map();
      for (const p of members[g][t]) {
        for (const code of unionCodes(p.id, q, t)) {
          if (!m.has(code)) m.set(code, []);
          m.get(code).push(p);
        }
      }
      has[g][t] = m;
    }
  }

  const other = pop.filter((p) => p.group !== "A" && p.group !== "B").length;
  $("#population").textContent = `${pop.length} participants counted (coded by at least one coder` +
    ($("#opt-same").checked ? ", answered at all three time steps" : "") + ")." +
    (groups[0] !== "all" && other ? ` ${other} with no A/B group are left out of the A/B columns.` : "");

  const showZero = $("#opt-zero").checked;
  const codes = S.codes.filter((code) => showZero ||
    groups.some((g) => times.some((t) => has[g][t].has(code))));
  const themeOf = new Map(S.data.codebook.map((c) => [c.code, c.theme]));

  const share = (g, t, code) => {
    const n = members[g][t].length;
    return n ? (has[g][t].get(code) || []).length / n : null;
  };

  const rows = codes.map((code) => {
    const cells = [
      el("span", { title: themeOf.get(code) || (code === S.data.proposeLabel ? "proposals" : "not in codebook") },
        themeDot(colorOf(code)), code),
    ];
    const keys = [code];
    groups.forEach((g, gi) => {
      for (const t of times) {
        const list = has[g][t].get(code) || [];
        const n = members[g][t].length;
        const sh = share(g, t, code);
        const active = S.sel && S.sel.code === code && S.sel.t === t && S.sel.g === g;
        cells.push({ td: el("td", {
          class: "freq" + (gi > 0 && t === times[0] ? " group-start" : "") + (list.length ? "" : " zero") + (active ? " active" : ""),
          style: sh ? `--w:${Math.round(sh * 100)}%` : "",
          title: `${code} · ${groupLabel(g)} · ${TIMES_SHORT[t]}: ${list.length} of ${n} participants who answered` +
            (list.length ? "\nClick to see them" : ""),
          onclick: list.length ? () => select(code, t, g) : null,
        }, el("span", { class: "freq-n" }, String(list.length)), el("span", { class: "freq-p" }, ` ${pct(sh)}`)) });
        keys.push(sh);
      }
      for (const [t1, t0] of [["2-Post", "1-Pre"], ["3-DelayPost", "1-Pre"]]) {
        const a = share(g, t1, code), b = share(g, t0, code);
        const d = a == null || b == null ? null : (a - b) * 100;
        cells.push({ td: el("td", { class: "delta" + (d == null ? "" : d > 0 ? " up" : d < 0 ? " down" : "") },
          d == null ? "–" : `${d > 0 ? "+" : ""}${Math.round(d)}`) });
        keys.push(d);
      }
    });
    return { cells, keys };
  });

  const perGroup = ["Pre", "Post", "Delay-post", "Δ Post−Pre", "Δ Delay−Pre"].map((h) =>
    h.startsWith("Δ") ? el("span", { title: "change in percentage points" }, h) : el("span", { class: `time-pill ${timeClassOf(h)}` }, h));
  const head = ["code", ...groups.flatMap(() => perGroup.map((n) => n.cloneNode(true)))];
  const groupRow = el("tr", { class: "group-head" }, el("th", {}, ""),
    ...groups.map((g, gi) => el("th", { colspan: String(times.length + 2), class: gi > 0 ? "group-start" : "" },
      `${groupLabel(g)} — n answered: ` + times.map((t) => `${TIMES_SHORT[t]} ${members[g][t].length}`).join(" · "))));

  const qLabel = q === "either" ? "goodatml or discipline (union)" : q;
  $("#freq").replaceChildren(
    el("h2", {}, "Code frequencies ", el("small", {}, `${qLabel} · ${filterSummary()}`)),
    el("p", { class: "small" },
      "A participant has a code at a time step if any coder gave it (set union). % = of the participants who answered " +
      "at that time step. Δ = change in percentage points. Click a heading to sort, a count to see those answers."),
    codes.length
      ? table(head, rows, { sortId: `freq-${groups.length}`, defaultSort: { col: 1, dir: -1 }, headRows: [groupRow], className: "freq-table" })
      : el("p", { class: "empty" }, "No codes for these participants."));
}

function timeClassOf(label) {
  return label === "Pre" ? "t-pre" : label === "Post" ? "t-post" : "t-delay";
}

function filterSummary() {
  const site = $("#filter-site").value;
  const groups = [...document.querySelectorAll(".group-filter input:checked")].map((i) => i.value);
  const search = $("#filter-search").value.trim();
  return `${site || "all sites"} · ${groups.length === 2 ? "groups A + B" : groups.length ? `group ${groups[0]}` : "no group ticked"}` +
    (search ? ` · id contains “${search}”` : "");
}

// ------------------------------------------------------------ detail

function select(code, t, g) {
  S.sel = { code, t, g };
  render();
  renderDetail();
}

function renderDetail() {
  const box = $("#detail");
  if (!S.sel) { box.replaceChildren(el("p", { class: "empty" }, "Click a count to see those participants' answers.")); return; }
  const { code, t, g } = S.sel;
  const q = $("#opt-question").value;
  const people = population(q).filter((p) => inGroup(p, g) && answered(p, q, t) && unionCodes(p.id, q, t).has(code));
  const [strong, tint] = colorOf(code);
  box.replaceChildren(
    el("h2", {}, el("span", { class: "ann-code", style: `--strong:${strong};--tint:${tint}` }, code), " ",
      el("span", { class: `time-pill ${timeClassOf(TIMES_SHORT[t])}` }, TIMES_SHORT[t])),
    el("p", { class: "small" }, `${groupLabel(g)} · ${people.length} participants · highlighted: the text any coder coded “${code}”`),
    ...people.map((p) => el("div", { class: "detail-person" },
      el("div", { class: "detail-head" }, el("strong", {}, p.id), ` ${p.site} · group ${p.group || "?"}`),
      ...questionsFor(q).map((qq) => {
        const text = (p.responses[qq] || {})[t] || "";
        if (!text.trim()) return null;
        const field = `${qq}|${t}`;
        const by = [];
        const items = [];
        S.data.coders.forEach((coder, ci) => {
          const hs = coder.highlights.filter((h) => h.participant_id === p.id && h.field === field && codeKey(h) === code);
          if (hs.length) by.push(coder.name);
          for (const h of hs) {
            const r = resolveAnchor(text, h);
            if (r) items.push({ id: `${ci}-${h.annotation_id}`, s: r[0], e: r[1], tint, label: `${coder.name}: ${code}` });
          }
        });
        const textEl = el("div", { class: "text compact" });
        renderSpans(textEl, text, items);
        return el("div", { class: "detail-answer" },
          el("div", { class: "small" }, `${qq}${by.length ? ` — coded by ${by.join(", ")}` : " — not coded with this code"}`),
          textEl);
      }))));
}

// ------------------------------------------------------------ loading

async function load() {
  setStatus("Loading…");
  try {
    S.data = await loadCompareFiles($("#compare-form"));
  } catch (e) {
    setStatus(e.message, true);
    return;
  }
  S.themeColors = buildThemeColors(S.data.codebook);
  S.sel = null;
  fillSiteFilter(S.data.participants);
  setStatus(`Loaded ${S.data.coders.length} coders, ${S.data.participants.length} participants`);
  render();
  renderDetail();
}

(async function init() {
  const form = $("#compare-form");
  addBrowseButton(form.elements.data, "the participant data CSV");
  addBrowseButton(form.elements.codebook, "the codebook CSV");
  fillCompareForm(form, await api("GET", "/api/compare/last-session"));
  form.addEventListener("submit", (ev) => { ev.preventDefault(); load(); });
  const rerender = () => { render(); renderDetail(); };
  bindFilters(rerender);
  for (const id of ["#opt-question", "#opt-split", "#opt-same", "#opt-zero", "#opt-proposals"]) {
    $(id).addEventListener("change", rerender);
  }
  load();
})().catch((e) => setStatus(e.message, true));
