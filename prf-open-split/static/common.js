"use strict";
// Helpers shared by the coding page (app.js) and the compare page (compare.js).
// Offsets are JavaScript string positions (UTF-16), as in prf-open.

const TIME_LABELS = { "1-Pre": "Pre", "2-Post": "Post", "3-DelayPost": "Delay-post" };

const $ = (sel) => document.querySelector(sel);

// Theme colours as in prf-open: [strong, tint], assigned in codebook order.
const THEME_PALETTE = [
  ["#1f6fb2", "#cfe2f3"], ["#c45f00", "#fde0c2"], ["#2e8b57", "#cdeccf"],
  ["#b83227", "#f7cdc8"], ["#7b4fb3", "#e2d5f3"], ["#8c5a3c", "#ead8cb"],
  ["#b8396f", "#f8d3e3"], ["#6f7a12", "#e7ecc0"], ["#11807f", "#c6ecec"],
];
const OTHER_COLOR = ["#777777", "#e6e6e6"];       // codes not in the codebook
const PROPOSAL_COLOR = ["#222222", "transparent"];

function buildThemeColors(codebook) {
  const colors = new Map();
  let i = 0;
  for (const c of codebook) {
    if (!colors.has(c.theme)) colors.set(c.theme, THEME_PALETTE[i++ % THEME_PALETTE.length]);
  }
  return colors;
}

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(e.dataset, v);
    else e.setAttribute(k, v);
  }
  for (const c of children) if (c != null) e.append(c);
  return e;
}

function themeDot(color) {
  return el("span", { class: "theme-dot", style: `background:${color[0]}` });
}

function setStatus(msg, isError = false) {
  const s = $("#status");
  s.textContent = msg;
  s.className = isError ? "error" : "";
  if (!isError) setTimeout(() => { if (s.textContent === msg) s.textContent = ""; }, 6000);
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok) {
    const err = new Error(json.error || res.statusText);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

/** Where a highlight sits in the text: [start, end] or null (as prf-open). */
function resolveAnchor(text, a) {
  if (a.start >= 0 && text.slice(a.start, a.end) === a.text) return [a.start, a.end];
  if (!a.text) return null;
  let best = -1, i = text.indexOf(a.text);
  while (i !== -1) {
    if (best === -1 || Math.abs(i - a.start) < Math.abs(best - a.start)) best = i;
    i = text.indexOf(a.text, i + 1);
  }
  return best === -1 ? null : [best, best + a.text.length];
}

/**
 * Render text with possibly overlapping highlights. Every character ends up in container, in
 * order, so selection offsets are positions in text.
 *   items: [{id, s, e, tint, label}]; pending: {start, end} or null.
 */
function renderSpans(container, text, items, pending = null) {
  const spans = items.slice();
  if (pending) spans.push({ pending: true, s: pending.start, e: pending.end });
  const cuts = [...new Set([0, text.length, ...spans.flatMap((x) => [x.s, x.e])])].sort((x, y) => x - y);
  container.replaceChildren();
  for (let i = 0; i < cuts.length - 1; i++) {
    const [b0, b1] = [cuts[i], cuts[i + 1]];
    const piece = text.slice(b0, b1);
    const all = spans.filter((x) => x.s <= b0 && x.e >= b1);
    const isPending = all.some((x) => x.pending);
    const cover = all.filter((x) => !x.pending);
    if (!cover.length) {
      container.append(isPending ? el("span", { class: "pending" }, piece) : document.createTextNode(piece));
      continue;
    }
    const tints = [...new Set(cover.map((x) => x.tint))];
    const bg = tints.length === 1 ? tints[0]
      : `repeating-linear-gradient(135deg, ${tints.map((t, k) => `${t} ${k * 6}px ${(k + 1) * 6}px`).join(", ")})`;
    container.append(el("span", {
      class: "hl" + (cover.length > 1 ? " multi" : "") + (isPending ? " pending" : "") +
        (cover.some((x) => x.proposal) ? " proposal" : ""),
      style: `background:${bg}`,
      title: cover.map((x) => x.label).join("\n"),
      dataset: { ann: cover.map((x) => x.id).join(" ") },
    }, piece));
  }
}

// ------------------------------------------------------------ numbers and tables (compare, stats)

const fmt = (x, d = 2) => (x == null || Number.isNaN(x) ? "–" : x.toFixed(d));
const pct = (x) => (x == null || Number.isNaN(x) ? "–" : `${Math.round(x * 100)}%`);

/** Sort column and direction of each sortable table, by sortId; kept across redraws. */
const SORTS = {};

/**
 * A stats table. rows: [{cells, attrs?, keys?}]; a cell may be a string, a node, or
 * {td: <td element>} to supply the cell itself.
 * With opts.sortId, clicking a heading sorts the rows by that column (again: reverse). Each row
 * then needs keys: one sort value per column (number, string, or null = always last). The
 * chosen column and direction are kept in SORTS[opts.sortId]; opts.defaultSort = {col, dir}
 * applies until a heading is clicked. head entries may be strings or nodes; opts.headRows are
 * extra heading rows (nodes) put above the sortable one.
 */
function table(head, rows, opts = {}) {
  const tbl = el("table", { class: "stats" + (opts.clickable ? " clickable" : "") + (opts.sortId ? " sortable" : "") +
    (opts.className ? ` ${opts.className}` : "") });
  const trs = rows.map((r) => {
    const tr = el("tr", r.attrs || {}, ...r.cells.map((c) => (c && c.td ? c.td : el("td", {}, c))));
    tr._keys = r.keys || [];
    return tr;
  });
  const extra = opts.headRows || [];
  if (!opts.sortId) {
    tbl.append(...extra, el("tr", {}, ...head.map((h) => el("th", {}, h))), ...trs);
    return tbl;
  }
  const headRow = el("tr", {});
  const draw = () => {
    const s = SORTS[opts.sortId] || opts.defaultSort || { col: 0, dir: 1 };
    headRow.replaceChildren(...head.map((h, col) => el("th", {
      class: "sort-head" + (s.col === col ? " sorted" : ""),
      title: "Sort by this column (click again to reverse)",
      onclick: () => {
        SORTS[opts.sortId] = { col, dir: s.col === col ? -s.dir : (typeof (trs[0] && trs[0]._keys[col]) === "string" ? 1 : -1) };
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
    tbl.replaceChildren(...extra, headRow, ...sorted);
  };
  draw();
  return tbl;
}

/** Load-form helpers shared by the compare and stats pages (same files, same session). */
function fillCompareForm(form, paths) {
  const f = form.elements;
  for (const k of ["data", "codebook"]) if (paths[k]) { f[k].value = paths[k]; showPathEnd(f[k]); }
  if (paths.files) f.files.value = paths.files.join("\n");
}

function loadCompareFiles(form) {
  const f = form.elements;
  return api("POST", "/api/compare/load", {
    data: f.data.value, codebook: f.codebook.value,
    files: f.files.value.split("\n").map((s) => s.trim()).filter(Boolean),
  });
}

function flash(id, on) {
  document.querySelectorAll(".hl").forEach((s) => {
    if (s.dataset.ann.split(" ").includes(id)) s.classList.toggle("flash", on);
  });
}

/** Participants passing the site / group / id filters, A before B. */
function filterParticipants(participants) {
  const site = $("#filter-site").value;
  const groups = [...document.querySelectorAll(".group-filter input:checked")].map((i) => i.value);
  const q = $("#filter-search").value.trim().toLowerCase();
  return participants
    .filter((p) => !site || p.site === site)
    .filter((p) => groups.includes(p.group) || (p.group !== "A" && p.group !== "B"))
    .filter((p) => !q || p.id.toLowerCase().includes(q));
}

function fillSiteFilter(participants) {
  const sites = [...new Set(participants.map((p) => p.site))].sort();
  const sel = $("#filter-site");
  const cur = sel.value;
  sel.replaceChildren(el("option", { value: "" }, "All sites"), ...sites.map((s) => el("option", { value: s }, s)));
  sel.value = sites.includes(cur) ? cur : "";
}

function bindFilters(onChange) {
  $("#filter-site").addEventListener("change", onChange);
  $("#filter-search").addEventListener("input", onChange);
  document.querySelectorAll(".group-filter input").forEach((i) => i.addEventListener("change", onChange));
}

/** Scroll a narrow path input so the file name (the end) is visible; full path on hover. */
function showPathEnd(input) {
  input.title = input.value;
  requestAnimationFrame(() => { input.scrollLeft = input.scrollWidth; });
}

/** Wrap a path input with a 📂 button that opens the native file dialog on the server machine. */
function addBrowseButton(input, label, save = false) {
  const btn = el("button", { type: "button", class: "browse", title: `Browse for ${label}` }, "📂");
  input.addEventListener("blur", () => showPathEnd(input));
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    setStatus("Waiting for the file dialog (it may open behind the browser)…");
    try {
      const r = await api("POST", "/api/browse", { mode: save ? "save" : "open", title: `Choose ${label}`, current: input.value });
      if (r.path) { input.value = r.path; showPathEnd(input); }
      setStatus(r.path ? "" : "No file chosen");
    } catch (e) {
      setStatus("File dialog failed: " + e.message, true);
    } finally {
      btn.disabled = false;
    }
  });
  const wrap = el("span", { class: "path-field" });
  input.replaceWith(wrap);
  wrap.append(input, btn);
  return wrap;
}
