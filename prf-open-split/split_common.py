"""Shared by app.py and import_split.py: reading the data CSV and codebook (exactly as
prf-open reads them, so its offsets still line up), writing the split JSON (one writer, so
both produce the same format), and the default file paths.

Offsets in a split JSON are UTF-16 (JavaScript string) positions, as in prf-open.
"""

import csv
import json
import os
import re
import shutil
import tempfile
import uuid
from datetime import datetime
from pathlib import Path

QUESTIONS = ["goodatml", "discipline"]
TIMES = ["1-Pre", "2-Post", "3-DelayPost"]
TIME_COLUMNS = {"1-Pre": "pre", "2-Post": "post", "3-DelayPost": "delay-post"}
PATTERN_THEME = "patterns across time"
PROPOSE_CODE = "__propose__"
PROPOSE_LABEL = "propose-new-code"
FORMAT = "prf-open-split"
FORMAT_VERSION = 1

# Codes not used in this app, even though they are in the codebook (after prf-open's merges).
# They are not offered for coding, not imported from prf-open, and dropped when a split JSON
# is read (so the compare page ignores them).
EXCLUDED_CODES = {
    "terms",
    "elaboration",
    # Folded into general-ai (see MODIFIED_CODES): not a code of its own here.
    "narrower-focus",
    "narrow-focus",
}

# Codes renamed: old code name -> new code name, matched ignoring case. Applied on import, when
# a split JSON is read, and to the codebook (the old name is offered under its new name).
CODE_MERGES = {
    "overfitting": "overfitting-underfitting",   # as in prf-open
    "programming": "foundations_programming",
    "foundation_programming": "foundations_programming",   # earlier misspelling of the new name
    "agi": "general-ai",
}

# A prf-open code whose meaning is in its modifier as well: (modifier, code) -> split code.
# "-narrower-focus" reads as "less narrowly focused", i.e. talking about AI in general, so its
# highlight is coded general-ai on whichever answer it sits on (the usual modifier/time-step
# rule is not applied to it). narrower-focus itself is in EXCLUDED_CODES, so "+narrower-focus"
# and "=narrower-focus" (more / as narrowly focused: not general-ai) are not used.
MODIFIED_CODES = {
    ("-", "narrower-focus"): "general-ai",
    ("-", "narrow-focus"): "general-ai",
}

# A highlight of one of these codes always comes with a highlight of the implied code on the
# same text (added on import, when a split JSON is read, and when a code is applied).
IMPLIED_CODES = {
    "data-selection": "data",
    "feature-selection": "data",
    "data-patterns": "data",
}

# prf-open's notes: one per question and transition (keys and CSV headers as in prf-open).
NOTE_COLUMNS = {
    "goodatml_pp": "goodatml: pre->post",
    "goodatml_pd": "goodatml: pre/post->delay-post",
    "discipline_pp": "discipline: pre->post",
    "discipline_pd": "discipline: pre/post -> delaypost",
}

HERE = Path(__file__).resolve().parent
DEFAULT_DATA_DIR = (HERE / ".." / ".." / "ml-prf-data" / "qual").resolve()
DEFAULT_PATHS = {
    "data": DEFAULT_DATA_DIR / "qual_participant_view.csv",
    "codebook": DEFAULT_DATA_DIR / "open_codebook_dec16.csv",
}
# The three coders' prf-open highlights (prf-open's DEFAULT_CODERS), Coder 1, 2, 3 in this order.
DEFAULT_CODERS = [
    DEFAULT_DATA_DIR / "lisa_utm_utsg_open_highlights.json",
    DEFAULT_DATA_DIR / "KaterinaNCSU_highlights.json",
    DEFAULT_DATA_DIR / "ilinca_tud_open_highlights.json",
]

# ---------------------------------------------------------------- small helpers

def norm_header(h):
    return re.sub(r"[^a-z0-9:/>]", "", (h or "").strip().lower())


def canonical_time(t):
    low = t.lower()
    if "delay" in low:
        return "3-DelayPost"
    if "post" in low:
        return "2-Post"
    if "pre" in low:
        return "1-Pre"
    return t


def parse_group(pid):
    m = re.search(r"-([A-Za-z])-", pid)
    return m.group(1).upper() if m else ""


def read_rows(path):
    with open(path, newline="", encoding="utf-8-sig") as f:
        return list(csv.reader(f))


def split_path_for(source, out_dir=None):
    """Default split JSON for a prf-open file: x_highlights.json -> <out_dir>/x_split.json
    (out_dir: DEFAULT_DATA_DIR unless given)."""
    p = Path(source)
    stem = p.name[: -len("_highlights.json")] if p.name.endswith("_highlights.json") else p.stem
    return str(Path(out_dir or DEFAULT_DATA_DIR) / (stem + "_split.json"))


def utf16_offsets(text):
    """List mapping each code-point index 0..len(text) to its UTF-16 offset."""
    out, u = [0], 0
    for ch in text:
        u += 2 if ord(ch) > 0xFFFF else 1
        out.append(u)
    return out


def atomic_write(path, write_fn, backed_up=None):
    """Write via a temp file. The original is copied to .bak once (per set backed_up, if given)."""
    path = Path(path)
    if path.exists() and (backed_up is None or str(path) not in backed_up):
        shutil.copy2(path, str(path) + ".bak")
        if backed_up is not None:
            backed_up.add(str(path))
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    with os.fdopen(fd, "w", newline="", encoding="utf-8") as f:
        write_fn(f)
    os.replace(tmp, path)


# ---------------------------------------------------------------- reading (as prf-open)

def parse_data(path):
    """Participants from the data CSV, exactly as prf-open reads it (so its highlight offsets
    point at the same characters), with the same filter: a Pre answer and a later answer.

    Returns {id: {id, site, group, responses: {question: {time: text}}}}."""
    rows = read_rows(path)
    if not rows:
        raise ValueError("Data file is empty")
    header = [norm_header(h) for h in rows[0]]
    idx = {name: header.index(name) for name in ("id", "site", "time", "question", "response")
           if name in header}
    missing = {"id", "time", "question", "response"} - idx.keys()
    if missing:
        raise ValueError(f"Data file missing columns: {', '.join(sorted(missing))}")

    def get(row, name):
        i = idx.get(name)
        return row[i].strip() if i is not None and i < len(row) else ""

    participants = {}
    for row in rows[1:]:
        pid = get(row, "id")
        if not pid:
            continue
        question = get(row, "question")
        if question not in QUESTIONS:
            continue
        p = participants.setdefault(pid, {
            "id": pid, "site": get(row, "site"), "group": parse_group(pid),
            "responses": {q: {} for q in QUESTIONS},
        })
        time = canonical_time(get(row, "time"))
        response = row[idx["response"]] if idx["response"] < len(row) else ""
        prev = p["responses"][question].get(time)
        p["responses"][question][time] = f"{prev}\n\n{response}" if prev else response

    def has(p, pred):
        return any(pred(t) and text.strip()
                   for answers in p["responses"].values() for t, text in answers.items())

    return {
        pid: p for pid, p in participants.items()
        if has(p, lambda t: t == "1-Pre") and has(p, lambda t: t != "1-Pre")
    }


def parse_codebook(path):
    """Codebook rows, as prf-open reads them; kind is "pattern" for "Patterns across time"."""
    rows = read_rows(path)
    if not rows:
        raise ValueError("Codebook is empty")
    header = [re.sub(r"[^a-z]", "", h.lower()) for h in rows[0]]
    try:
        ti, ci = header.index("theme"), header.index("code")
    except ValueError:
        raise ValueError("Codebook needs 'theme' and 'code' columns")
    di = header.index("description") if "description" in header else None
    codes, seen = [], set()
    for row in rows[1:]:
        theme = row[ti].strip() if ti < len(row) else ""
        code = row[ci].strip() if ci < len(row) else ""
        if not code or (theme, code) in seen:
            continue
        seen.add((theme, code))
        desc = ",".join(row[di:]).strip() if di is not None and di < len(row) else ""
        kind = "pattern" if theme.lower() == PATTERN_THEME else "concept"
        codes.append({"theme": theme, "code": code, "description": desc, "kind": kind})
    return codes


_MERGES_LOWER = {k.lower(): v for k, v in CODE_MERGES.items()}


def merge_target(code):
    """The code after CODE_MERGES (followed through chains; case ignored)."""
    seen = set()
    while (code or "").lower() in _MERGES_LOWER and code.lower() not in seen:
        seen.add(code.lower())
        code = _MERGES_LOWER[code.lower()]
    return code


def concept_codes(codebook):
    """The codes used here: the codebook without the pattern codes (they have no +/-/=),
    with CODE_MERGES applied (a merged code is listed once, under its new name) and without
    EXCLUDED_CODES."""
    out, seen = [], {}
    for c in codebook:
        if c["kind"] != "concept":
            continue
        code = merge_target(c["code"])
        if code in EXCLUDED_CODES:
            continue
        if code in seen:
            # The new name is in the codebook too: keep its own row (theme, description).
            if c["code"] == code:
                out[seen[code]] = c
            continue
        seen[code] = len(out)
        out.append(c if c["code"] == code else {**c, "code": code, "merged_from": c["code"]})
    return out


def add_implied(highlights, themes=None, now=None):
    """Add a highlight of the implied code (IMPLIED_CODES) for every highlight of an implying
    code that has no highlight of the implied code covering its text on the same answer.
    Changes highlights in place; returns the added ones (source "implied", implied_by the
    annotation_id of the highlight that implies it)."""
    themes = themes or {}
    now = now or datetime.now().isoformat(timespec="seconds")
    added = []
    for h in list(highlights):
        target = IMPLIED_CODES.get(h.get("code"))
        if not target:
            continue
        covered = any(
            o.get("code") == target and o.get("participant_id") == h.get("participant_id")
            and o.get("field") == h.get("field") and o.get("start", 0) <= h.get("start", 0)
            and o.get("end", 0) >= h.get("end", 0)
            for o in highlights)
        if covered:
            continue
        new = {
            **{k: h.get(k) for k in ("participant_id", "field", "start", "end", "text")},
            "annotation_id": uuid.uuid4().hex[:12], "code": target,
            "theme": themes.get(target, ""), "comment": "", "source": "implied",
            "implied_by": h.get("annotation_id", ""),
            "imported_from": list(h.get("imported_from") or []), "created_at": now,
        }
        highlights.append(new)
        added.append(new)
    return added


# ---------------------------------------------------------------- writing

def write_split_json(paths, highlights, meta, backed_up=None):
    """Write the split JSON to paths["split"]; the other paths are recorded in it."""
    if not paths.get("split"):
        raise ValueError("No split JSON path set")
    doc = {
        "format": FORMAT,
        "version": FORMAT_VERSION,
        "saved_at": datetime.now().isoformat(timespec="seconds"),
        "files": {k: v for k, v in paths.items() if k != "split"},
        **meta,
        "highlights": highlights,
    }
    atomic_write(paths["split"], lambda f: json.dump(doc, f, indent=2, ensure_ascii=False), backed_up)
