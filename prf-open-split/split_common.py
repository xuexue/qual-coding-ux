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
}

HERE = Path(__file__).resolve().parent
DEFAULT_DATA_DIR = (HERE / ".." / ".." / "ml-prf-data" / "qual").resolve()
DEFAULT_PATHS = {
    "data": DEFAULT_DATA_DIR / "qual_participant_view.csv",
    "codebook": DEFAULT_DATA_DIR / "open_codebook_oct29.csv",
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


def concept_codes(codebook):
    """The codes used here: the codebook without the pattern codes (they have no +/-/=) and
    without EXCLUDED_CODES."""
    return [c for c in codebook if c["kind"] == "concept" and c["code"] not in EXCLUDED_CODES]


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
