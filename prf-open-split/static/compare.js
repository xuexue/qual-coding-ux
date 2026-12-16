"use strict";
// Compare page: how much the coders' split JSON files agree (read only).
//
// Unit: one code on one answer (participant × question × time step), present or not.
// A coder counts for a participant only if they coded that participant (gave it at least one
// code); a participant is compared if at least two coders coded it ("only coded by every
// coder" narrows this to participants all coders coded).
//
// Measures:
//   positive agreement (Dice) = 2·both / (2·both + one only), pooled over every pair of coders
//     who coded the participant. Ignores the many codes nobody gave, so it is not inflated.
//   all agree = share of the codes given (by anyone) on an answer that every coder gave.
//   Cohen's κ per pair, and Fleiss' κ over the participants every coder coded, over all
//     answer × code units (codes in the codebook, plus any other code someone used).
//     Nothing is per word: the answer is the unit. Fleiss' κ is also given per code (unit: one
//     answer, gave that code or not) and per question × time step.

const C = { data: null, pid: null, byCoder: [], coded: [], themeColors: new Map(), codes: [], sorts: {} };

const fmt = (x, d = 2) => (x == null || Number.isNaN(x) ? "–" : x.toFixed(d));
const pct = (x) => (x == null || Number.isNaN(x) ? "–" : `${Math.round(x * 100)}%`);

function codeKey(h) {
  return h.code === C.data.proposeCode ? C.data.proposeLabel : h.code;
}

function prepare() {
  const withProps = $("#with-proposals").checked;
  C.byCoder = C.data.coders.map((coder) => {
    const m = new Map();  // pid -> field -> Set(code)
    for (const h of coder.highlights) {
      if (h.code === C.data.proposeCode && !withProps) continue;
      const f = (m.get(h.participant_id) || m.set(h.participant_id, new Map()).get(h.participant_id));
      (f.get(h.field) || f.set(h.field, new Set()).get(h.field)).add(codeKey(h));
    }
    return m;
  });
  // "Coded this participant": any highlight at all (proposals included), so that hiding
  // proposals does not change who is compared.
  C.coded = C.data.coders.map((coder) => new Set(coder.highlights.map((h) => h.participant_id)));
  const used = new Set();
  C.byCoder.forEach((m) => m.forEach((f) => f.forEach((s) => s.forEach((c) => used.add(c)))));
  const book = C.data.codebook.map((c) => c.code);
  C.codes = [...book, ...[...used].filter((c) => !book.includes(c)).sort()];
}

function ratersOf(pid) {
  return C.data.coders.map((_, i) => i).filter((i) => C.coded[i].has(pid));
}

function answersOf(p) {
  const out = [];
  for (const q of C.data.questions) {
    for (const t of C.data.times) {
      const text = (p.responses[q] || {})[t] || "";
      if (text.trim()) out.push({ field: `${q}|${t}`, q, t, text });
    }
  }
  return out;
}

function codesOf(ci, pid, field) {
  return (C.byCoder[ci].get(pid) || new Map()).get(field) || new Set();
}

/** Of these participants, those compared: coded by 2+ coders (or by all, if ticked). */
function comparedOf(list) {
  const n = C.data.coders.length;
  const need = $("#only-all").checked ? n : 2;
  return list.filter((p) => ratersOf(p.id).length >= need);
}

function comparedParticipants() {
  return comparedOf(filterParticipants(C.data.participants));
}

/** The current site / group / search filter, in words. */
function filterLabel() {
  const site = $("#filter-site").value;
  const groups = [...document.querySelectorAll(".group-filter input:checked")].map((i) => i.value);
  const q = $("#filter-search").value.trim();
  const g = groups.length === 2 ? "groups A + B" : groups.length === 1 ? `group ${groups[0]}` : "no group ticked";
  return `${site || "all sites"} · ${g}${q ? ` · id contains “${q}”` : ""}`;
}

/** Set the site and group filters (the search box is cleared) and show the summary. */
function setFilters(site, groups) {
  $("#filter-site").value = site;
  document.querySelectorAll(".group-filter input").forEach((i) => { i.checked = groups.includes(i.value); });
  $("#filter-search").value = "";
  C.pid = null;
  renderAll();
}

/**
 * Agreement for every site (all, then each) × group (A, B, A + B), whatever the current
 * filter; the search box is not applied. Clicking a cell sets the filters to it.
 */
function comboTable() {
  const sites = ["", ...new Set(C.data.participants.map((p) => p.site).filter(Boolean))].sort();
  const groupSets = [["A"], ["B"], ["A", "B"]];
  const curSite = $("#filter-site").value;
  const curGroups = [...document.querySelectorAll(".group-filter input:checked")].map((i) => i.value).sort().join("+");
  const cell = (site, groups) => {
    const list = C.data.participants.filter((p) => (!site || p.site === site) &&
      (groups.includes(p.group) || (p.group !== "A" && p.group !== "B")));
    const parts = comparedOf(list);
    const active = site === curSite && groups.join("+") === curGroups && !$("#filter-search").value.trim();
    if (!parts.length) {
      return el("td", { class: "combo empty-cell" + (active ? " active" : ""), title: "fewer than two coders coded anyone here",
        onclick: () => setFilters(site, groups) }, "–");
    }
    const t = tally(answerItems(parts));
    const fk = fleiss(parts);
    const pks = pairKappas(parts);
    return el("td", { class: "combo" + (active ? " active" : ""), onclick: () => setFilters(site, groups),
      title: `${parts.length} participants compared\nFleiss' κ ${fmt(fk.kappa)} (over ${fk.nP} coded by all coders)\n` +
        pairKappaTitle(pks) },
      el("span", { class: "badge " + (t.dice == null ? "" : diceClass(t.dice)) }, pct(t.dice)),
      el("span", { class: "combo-k" }, ` Cohen ${fmt(meanKappa(pks))} · Fleiss ${fmt(fk.kappa)}`),
      el("span", { class: "combo-n" }, ` n=${parts.length}`));
  };
  return el("table", { class: "stats combos" },
    el("tr", {}, el("th", {}, "site"), ...groupSets.map((g) => el("th", {}, g.join(" + ")))),
    ...sites.map((s) => el("tr", { class: s ? "" : "total" },
      el("td", {}, s || el("strong", {}, "all sites")), ...groupSets.map((g) => cell(s, g)))));
}

// ------------------------------------------------------------ measures

/** Pooled pairwise counts for some answers: {both, one, allAgree, given}. */
function tally(items) {
  const t = { both: 0, one: 0, allAgree: 0, given: 0 };
  for (const { pid, field, raters } of items) {
    const sets = raters.map((ci) => codesOf(ci, pid, field));
    const union = new Set(sets.flatMap((s) => [...s]));
    for (const code of union) {
      const k = sets.filter((s) => s.has(code)).length;
      const m = sets.length;
      t.both += (k * (k - 1)) / 2;
      t.one += k * (m - k);
      t.given += 1;
      if (k === m) t.allAgree += 1;
    }
  }
  t.dice = t.both + t.one ? (2 * t.both) / (2 * t.both + t.one) : null;
  t.all = t.given ? t.allAgree / t.given : null;
  return t;
}

/** Answer items ({pid, field, q, t, raters}) for some participants. */
function answerItems(participants) {
  const out = [];
  for (const p of participants) {
    const raters = ratersOf(p.id);
    for (const a of answersOf(p)) out.push({ pid: p.id, field: a.field, q: a.q, t: a.t, raters });
  }
  return out;
}

/**
 * Cohen's κ between coders i and j, over the participants both coded. Units: each answer
 * (optionally only those passing keep(answer)) × each code in codes; the rating is "gave the
 * code" or not. With one code, this is that code's κ with the answer as the unit.
 */
function cohen(i, j, participants, codes = C.codes, keep = () => true) {
  let n11 = 0, n10 = 0, n01 = 0, n00 = 0, nP = 0, nA = 0;
  for (const p of participants) {
    if (!C.coded[i].has(p.id) || !C.coded[j].has(p.id)) continue;
    nP++;
    for (const a of answersOf(p)) {
      if (!keep(a)) continue;
      nA++;
      const A = codesOf(i, p.id, a.field), B = codesOf(j, p.id, a.field);
      for (const code of codes) {
        const x = A.has(code), y = B.has(code);
        if (x && y) n11++; else if (x) n10++; else if (y) n01++; else n00++;
      }
    }
  }
  const n = n11 + n10 + n01 + n00;
  if (!n) return { nP, nA, n11, n10, n01 };
  const po = (n11 + n00) / n;
  const pa = (n11 + n10) / n, pb = (n11 + n01) / n;
  const pe = pa * pb + (1 - pa) * (1 - pb);
  return { nP, nA, n11, n10, n01, kappa: pe < 1 ? (po - pe) / (1 - pe) : null,
    dice: n11 + n10 + n01 ? (2 * n11) / (2 * n11 + n10 + n01) : null };
}

/** Every pair of coders, [i, j] with i < j. */
function coderPairs() {
  const out = [];
  const n = C.data.coders.length;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) out.push([i, j]);
  return out;
}

const pairLabel = ([i, j]) => `κ ${i + 1}–${j + 1}`;

/** Cohen's κ for every pair of coders: [{pair, kappa, nP, nA, ...}]. */
function pairKappas(participants, codes = C.codes, keep = () => true) {
  return coderPairs().map((pair) => ({ pair, ...cohen(pair[0], pair[1], participants, codes, keep) }));
}

/** Mean of the pairs' κ that could be computed (null if none). */
function meanKappa(pks) {
  const ks = pks.map((r) => r.kappa).filter((k) => k != null && !Number.isNaN(k));
  return ks.length ? ks.reduce((s, k) => s + k, 0) / ks.length : null;
}

/** Table cells: one Cohen's κ per pair ("–" if that pair did not both code anyone here). */
function pairKappaCells(pks) {
  return pks.map((r) => (r.nP ? fmt(r.kappa) : "–"));
}

/** Hover text listing each pair's Cohen's κ. */
function pairKappaTitle(pks) {
  return pks.map((r) => `Coder ${r.pair[0] + 1} – Coder ${r.pair[1] + 1}: Cohen's κ ${r.nP ? fmt(r.kappa) : "– (no participant coded by both)"}`).join("\n");
}

/**
 * Fleiss' κ over the participants every coder coded. Units: each answer (one participant ×
 * question × time step, optionally only those passing keep(answer)) × each code in codes; the
 * rating is "gave the code" or not. With one code, this is that code's κ with the answer as
 * the unit. Returns {nP, nA, kappa}.
 */
function fleiss(participants, codes = C.codes, keep = () => true) {
  const m = C.data.coders.length;
  const all = participants.filter((p) => ratersOf(p.id).length === m);
  let N = 0, sumP = 0, pos = 0, nA = 0;
  for (const p of all) {
    for (const a of answersOf(p)) {
      if (!keep(a)) continue;
      nA++;
      for (const code of codes) {
        const k = C.data.coders.reduce((s, _, ci) => s + (codesOf(ci, p.id, a.field).has(code) ? 1 : 0), 0);
        N++;
        pos += k;
        sumP += (k * (k - 1) + (m - k) * (m - k - 1)) / (m * (m - 1));
      }
    }
  }
  if (!N) return { nP: all.length, nA, kappa: null };
  const Pbar = sumP / N, p1 = pos / (N * m);
  const Pe = p1 * p1 + (1 - p1) * (1 - p1);
  return { nP: all.length, nA, kappa: Pe < 1 ? (Pbar - Pe) / (1 - Pe) : null };
}

// ------------------------------------------------------------ rendering

function renderParticipants() {
  const list = $("#participant-list");
  if (!C.data) return;
  const n = C.data.coders.length;
  const compared = new Set(comparedParticipants().map((p) => p.id));
  const items = filterParticipants(C.data.participants).map((p) => {
    const raters = ratersOf(p.id);
    const t = compared.has(p.id) ? tally(answerItems([p])) : null;
    return el("li", {
      class: (p.id === C.pid ? "selected" : "") + (compared.has(p.id) ? "" : " dim"),
      onclick: () => selectParticipant(p.id),
      title: raters.length ? `coded by ${raters.map((i) => C.data.coders[i].name).join(", ")}` : "no coder coded this participant",
    },
      el("span", { class: "pid" }, p.id),
      el("span", { class: "badges" },
        el("span", { class: "badge" + (raters.length === n ? " done" : "") }, `${raters.length}/${n}`),
        t && t.dice != null ? el("span", { class: "badge " + diceClass(t.dice), title: "positive agreement" }, pct(t.dice)) : null));
  });
  list.replaceChildren(...items);
  if (!items.length) list.append(el("li", { class: "empty" }, "No participants match."));
  $("#summary-btn").classList.toggle("active", !C.pid);
}

function diceClass(d) {
  return d >= 0.8 ? "good" : d >= 0.6 ? "ok" : "bad";
}

function selectParticipant(pid) {
  C.pid = pid;
  renderParticipants();
  if (pid) renderParticipant(); else renderSummary();
  $("#col-results").scrollTop = 0;
}

function card(label, value, sub) {
  return el("div", { class: "card" }, el("div", {}, label), el("div", { class: "big" }, value), sub ? el("div", { class: "small" }, sub) : null);
}

/**
 * A stats table. rows: [{cells, attrs?, keys?}].
 * With opts.sortId, clicking a heading sorts the rows by that column (again: reverse). Each row
 * then needs keys: one sort value per column (number, string, or null = always last). The
 * chosen column and direction are kept in C.sorts[opts.sortId] across redraws; opts.defaultSort
 * = {col, dir} applies until a heading is clicked.
 */
function table(head, rows, opts = {}) {
  const tbl = el("table", { class: "stats" + (opts.clickable ? " clickable" : "") + (opts.sortId ? " sortable" : "") });
  const trs = rows.map((r) => {
    const tr = el("tr", r.attrs || {}, ...r.cells.map((c) => el("td", {}, c)));
    tr._keys = r.keys || [];
    return tr;
  });
  if (!opts.sortId) {
    tbl.append(el("tr", {}, ...head.map((h) => el("th", {}, h))), ...trs);
    return tbl;
  }
  const headRow = el("tr", {});
  const draw = () => {
    const s = C.sorts[opts.sortId] || opts.defaultSort || { col: 0, dir: 1 };
    headRow.replaceChildren(...head.map((h, col) => el("th", {
      class: "sort-head" + (s.col === col ? " sorted" : ""),
      title: "Sort by this column (click again to reverse)",
      onclick: () => {
        C.sorts[opts.sortId] = { col, dir: s.col === col ? -s.dir : (typeof trs[0]?._keys[col] === "string" ? 1 : -1) };
        draw();
      },
    }, h, el("span", { class: "sort-mark" }, s.col === col ? (s.dir > 0 ? " ▲" : " ▼") : ""))));
    const sorted = trs.slice().sort((a, b) => {
      const x = a._keys[s.col], y = b._keys[s.col];
      const xn = x == null || Number.isNaN(x), yn = y == null || Number.isNaN(y);
      if (xn || yn) return xn - yn;  // missing values last, either direction
      const c = typeof x === "string" ? x.localeCompare(y) : x - y;
      return c * s.dir;
    });
    tbl.replaceChildren(headRow, ...sorted);
  };
  draw();
  return tbl;
}

function renderSummary() {
  const box = $("#results");
  const parts = comparedParticipants();
  const coders = C.data.coders;
  const shown = filterParticipants(C.data.participants);
  const head = [
    el("h2", {}, "Summary ", el("small", {}, filterLabel())),
    el("h3", {}, "Every site and group ",
      el("small", {}, "(positive agreement, Cohen's κ (mean of pairs; each pair on hover), Fleiss' κ, " +
        "participants compared; click a cell to filter)")),
    comboTable(),
    el("ul", { class: "small coder-files" }, ...coders.map((c, i) => el("li", {}, el("strong", {}, c.name),
      ` ${c.file} — coded ${shown.filter((p) => C.coded[i].has(p.id)).length} of the ${shown.length} participants shown`))),
  ];
  if (!parts.length) {
    box.replaceChildren(...head, el("p", { class: "empty" },
      $("#only-all").checked
        ? "No participant here was coded by every coder, so there is nothing to compare. Untick “only coded by every coder”, or pick another site or group."
        : "No participant here was coded by two or more coders, so there is nothing to compare. Pick another site or group."));
    return;
  }
  const items = answerItems(parts);
  const overall = tally(items);
  const fl = fleiss(parts);
  const allPairs = pairKappas(parts);

  // Pairwise.
  const pairRows = [];
  for (let i = 0; i < coders.length; i++) {
    for (let j = i + 1; j < coders.length; j++) {
      const r = cohen(i, j, parts);
      pairRows.push({ cells: [`${coders[i].name} – ${coders[j].name}`, String(r.nP), String(r.nA),
        String(r.n11), String(r.n10), String(r.n01), pct(r.dice), fmt(r.kappa)] });
    }
  }

  // By question / time step.
  const byRows = [];
  const timePill = (t) => el("span", { class: `time-pill ${timeClass(t)}` }, TIME_LABELS[t] || t);
  for (const q of C.data.questions) {
    C.data.times.forEach((t, i) => {
      const keep = (a) => a.q === q && a.t === t;
      const tt = tally(items.filter(keep));
      const fk = fleiss(parts, C.codes, keep);
      byRows.push({ attrs: { class: i === 0 ? "q-start" : null },
        cells: [i === 0 ? el("strong", {}, q) : "", timePill(t), String(tt.given), pct(tt.dice), pct(tt.all),
          ...pairKappaCells(pairKappas(parts, C.codes, keep)), fmt(fk.kappa), String(fk.nA)] });
    });
  }
  C.data.times.forEach((t, i) => {
    const keep = (a) => a.t === t;
    const tt = tally(items.filter(keep));
    const fk = fleiss(parts, C.codes, keep);
    byRows.push({ attrs: { class: "total" + (i === 0 ? " q-start" : "") },
      cells: [i === 0 ? "both questions" : "", timePill(t), String(tt.given), pct(tt.dice), pct(tt.all),
        ...pairKappaCells(pairKappas(parts, C.codes, keep)), fmt(fk.kappa), String(fk.nA)] });
  });
  const pairHeads = coderPairs().map(pairLabel);

  // Per code.
  const codeRows = C.codes.map((code) => {
    let given = 0, all = 0, both = 0, one = 0;
    const byK = {};
    for (const { pid, field, raters } of items) {
      const k = raters.filter((ci) => codesOf(ci, pid, field).has(code)).length;
      if (!k) continue;
      const m = raters.length;
      given++;
      if (k === m) all++;
      byK[`${k}/${m}`] = (byK[`${k}/${m}`] || 0) + 1;
      both += (k * (k - 1)) / 2;
      one += k * (m - k);
    }
    return { code, given, all, dice: both + one ? (2 * both) / (2 * both + one) : null, byK,
      kappa: given ? fleiss(parts, [code]).kappa : null,
      pks: given ? pairKappas(parts, [code]) : [] };
  }).filter((r) => r.given).sort((a, b) => b.given - a.given || a.code.localeCompare(b.code));
  const themeOf = new Map(C.data.codebook.map((c) => [c.code, c.theme]));

  box.replaceChildren(
    ...head,
    el("h3", {}, "This selection"),
    el("div", { class: "cards" },
      card("Positive agreement", pct(overall.dice), "pooled over pairs of coders"),
      card("Every coder agrees", pct(overall.all), `of ${overall.given} code × answer given by anyone`),
      card("Fleiss' κ", fmt(fl.kappa), `${fl.nP} participants coded by all ${coders.length}`),
      el("div", { class: "card", title: pairKappaTitle(allPairs) }, el("div", {}, "Cohen's κ"),
        el("div", { class: "big" }, fmt(meanKappa(allPairs))),
        el("div", { class: "small" }, allPairs.map((r) => `${pairLabel(r.pair)} ${r.nP ? fmt(r.kappa) : "–"}`).join(" · "))),
      card("Participants compared", String(parts.length), `${items.length} answers`)),
    el("p", { class: "small" }, "Unit: one code on one answer (one time step of one question). " +
      "A coder only counts for the participants they coded. Click a participant for the details."),
    el("h3", {}, "Pairs of coders"),
    table(["pair", "participants", "answers", "both", "only 1st", "only 2nd", "pos. agreement", "Cohen's κ"], pairRows),
    el("p", { class: "small" }, "κ a–b: Cohen's κ between coder a and coder b, over the participants both coded. " +
      "Fleiss' κ: all coders, over the participants every coder coded. Both use every answer × code (gave it or not)."),
    el("h3", {}, "By question and time step ",
      el("small", {}, `(κ answers: answers used for Fleiss' κ, from the ${fl.nP} participants coded by all coders)`)),
    table(["question", "time", "codes given", "pos. agreement", "every coder", ...pairHeads, "Fleiss' κ", "κ answers"], byRows),
    el("h3", {}, "By code ",
      el("small", {}, "(k/m: answers where k of the m coders gave it; κ: unit = one answer, gave this code or not)")),
    table(["code", "answers", "every coder", "pos. agreement", ...pairHeads, "Fleiss' κ", "k/m"], codeRows.map((r) => {
      const byK = Object.entries(r.byK).sort().map(([k, v]) => `${k}: ${v}`).join(" · ");
      return {
        cells: [el("span", {}, themeDot(C.themeColors.get(themeOf.get(r.code)) || OTHER_COLOR), r.code),
          String(r.given), `${r.all} (${pct(r.all / r.given)})`, pct(r.dice), ...pairKappaCells(r.pks), fmt(r.kappa), byK],
        // "every coder" sorts by its share; a pair that coded nobody in common sorts last.
        keys: [r.code, r.given, r.all / r.given, r.dice, ...r.pks.map((x) => (x.nP ? x.kappa : null)), r.kappa, byK],
      };
    }), { sortId: "by-code", defaultSort: { col: 1, dir: -1 } }),
    el("h3", {}, "By participant ",
      el("small", {}, "(least agreement first; κ here is over one participant's answers × codes, so it rests on few codes)")),
    table(["participant", "coders", "codes given", "pos. agreement", "every coder", ...pairHeads, "Fleiss' κ"],
      parts.map((p) => ({ p, t: tally(answerItems([p])) }))
        .sort((a, b) => (a.t.dice ?? 2) - (b.t.dice ?? 2) || a.p.id.localeCompare(b.p.id))
        .map(({ p, t }) => ({ attrs: { "data-id": p.id, onclick: () => selectParticipant(p.id) },
          cells: [p.id, ratersOf(p.id).map((i) => i + 1).join(", "), String(t.given), pct(t.dice), pct(t.all),
            ...pairKappaCells(pairKappas([p])), fmt(fleiss([p]).kappa)] })),
      { clickable: true }));
}

function colorOfCode(code) {
  if (code === C.data.proposeLabel) return PROPOSAL_COLOR;
  const theme = (C.data.codebook.find((c) => c.code === code) || {}).theme;
  return C.themeColors.get(theme) || OTHER_COLOR;
}

function renderParticipant() {
  const box = $("#results");
  const p = C.data.participants.find((x) => x.id === C.pid);
  if (!p) { renderSummary(); return; }
  const coders = C.data.coders;
  const raters = ratersOf(p.id);
  const t = tally(answerItems([p]));
  const pks = pairKappas([p]);
  const withProps = $("#with-proposals").checked;
  box.replaceChildren(
    el("h2", {}, `${p.id} `, el("small", {}, `${p.site}, group ${p.group || "?"} — positive agreement ${pct(t.dice)}, every coder ${pct(t.all)}`)),
    el("p", { class: "small", title: pairKappaTitle(pks) }, "Cohen's κ (this participant): " +
      pks.map((r) => `${pairLabel(r.pair)} ${r.nP ? fmt(r.kappa) : "–"}`).join(" · ") +
      ` · Fleiss' κ ${fmt(fleiss([p]).kappa)}`),
    el("div", { class: "legend" }, ...coders.map((c, i) => el("span", { class: raters.includes(i) ? "" : "not-coded" },
      `${c.name}: ${c.file}${raters.includes(i) ? "" : " (did not code this participant)"}`))),
    ...C.data.questions.map((q) => {
      const answers = answersOf(p).filter((a) => a.q === q);
      return el("section", { class: "cmp-question" },
        el("h2", { class: "cmp-question-title" }, q),
        answers.length ? null : el("p", { class: "empty" }, "No answers."),
        ...answers.map((a) => answerCard(p, a, raters, withProps)));
    }));
}

/** CSS class for a time step: t-pre, t-post, t-delay. */
function timeClass(t) {
  return t === "1-Pre" ? "t-pre" : t === "2-Post" ? "t-post" : "t-delay";
}

/** One answer (one question at one time step): who gave which code, and each coder's highlights. */
function answerCard(p, a, raters, withProps) {
  const coders = C.data.coders;
  const ta = tally([{ pid: p.id, field: a.field, raters }]);
  const apks = pairKappas([p], C.codes, (x) => x.field === a.field).filter((r) => r.nP);
  const sets = coders.map((_, ci) => codesOf(ci, p.id, a.field));
  const union = [...new Set(raters.flatMap((ci) => [...sets[ci]]))]
    .sort((x, y) => C.codes.indexOf(x) - C.codes.indexOf(y));
  const rows = union.map((code) => {
    const k = raters.filter((ci) => sets[ci].has(code)).length;
    return el("tr", { class: k === raters.length ? "" : "differ" },
      el("td", {}, el("span", { class: "ann-code", style: `--strong:${colorOfCode(code)[0]};--tint:${colorOfCode(code)[1]}` }, code)),
      ...coders.map((_, ci) => el("td", { class: "mark" + (raters.includes(ci) ? "" : " not-coded") },
        raters.includes(ci) ? (sets[ci].has(code) ? "✓" : "·") : "")));
  });
  const lines = raters.map((ci) => {
    const hs = coders[ci].highlights.filter((h) => h.participant_id === p.id && h.field === a.field &&
      (withProps || h.code !== C.data.proposeCode));
    const textEl = el("div", { class: "text compact" });
    const items = [];
    for (const h of hs) {
      const r = resolveAnchor(a.text, h);
      if (r) items.push({ id: `${ci}-${h.annotation_id}`, s: r[0], e: r[1], tint: colorOfCode(codeKey(h))[1],
        proposal: h.code === C.data.proposeCode, label: codeKey(h) + (h.comment ? ` — ${h.comment}` : "") });
    }
    renderSpans(textEl, a.text, items);
    return el("div", { class: "coder-line" }, el("div", { class: "coder-tag-s" }, coders[ci].name), textEl);
  });
  return el("div", { class: `cmp-answer ${timeClass(a.t)}` },
    el("div", { class: "cmp-answer-head" },
      el("span", { class: "time-pill" }, TIME_LABELS[a.t] || a.t),
      el("span", { class: "cmp-answer-q" }, a.q),
      apks.length && ta.given
        ? el("span", { class: "cmp-answer-k", title: pairKappaTitle(apks) + "\n(one answer: κ over the codes in the codebook)" },
            apks.map((r) => `${pairLabel(r.pair)} ${fmt(r.kappa)}`).join(" · "))
        : null,
      el("span", { class: "cmp-answer-agree" + (ta.dice == null ? "" : ` ${diceClass(ta.dice)}`) },
        ta.given ? `pos. agreement ${pct(ta.dice)} · every coder ${pct(ta.all)}` : "no codes")),
    el("div", { class: "cmp-answer-body" },
      union.length
        ? el("table", { class: "compare-table" },
            el("tr", {}, el("th", {}, "code"), ...coders.map((c, ci) => el("th", { class: raters.includes(ci) ? "" : "not-coded" }, c.name))),
            ...rows)
        : el("p", { class: "empty" }, "No codes from anyone."),
      ...lines));
}

function renderAll() {
  if (!C.data) return;
  prepare();
  renderParticipants();
  if (C.pid) renderParticipant(); else renderSummary();
}

// ------------------------------------------------------------ loading

function fillForm(paths) {
  const f = $("#compare-form").elements;
  for (const k of ["data", "codebook"]) if (paths[k]) { f[k].value = paths[k]; showPathEnd(f[k]); }
  if (paths.files) f.files.value = paths.files.join("\n");
}

async function load() {
  const f = $("#compare-form").elements;
  setStatus("Loading…");
  try {
    C.data = await api("POST", "/api/compare/load", {
      data: f.data.value, codebook: f.codebook.value,
      files: f.files.value.split("\n").map((s) => s.trim()).filter(Boolean),
    });
  } catch (e) {
    setStatus(e.message, true);
    return;
  }
  C.themeColors = buildThemeColors(C.data.codebook);
  if (C.pid && !C.data.participants.some((p) => p.id === C.pid)) C.pid = null;
  fillSiteFilter(C.data.participants);
  setStatus(`Loaded ${C.data.coders.length} coders, ${C.data.participants.length} participants`);
  renderAll();
}

(async function init() {
  const f = $("#compare-form").elements;
  addBrowseButton(f.data, "the participant data CSV");
  addBrowseButton(f.codebook, "the codebook CSV");
  fillForm(await api("GET", "/api/compare/last-session"));
  $("#compare-form").addEventListener("submit", (ev) => { ev.preventDefault(); load(); });
  bindFilters(renderAll);
  $("#summary-btn").addEventListener("click", () => selectParticipant(null));
  $("#only-all").addEventListener("change", renderAll);
  $("#with-proposals").addEventListener("change", renderAll);
  load();
})().catch((e) => setStatus(e.message, true));
