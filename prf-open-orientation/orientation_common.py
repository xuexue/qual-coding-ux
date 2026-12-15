"""Shared helpers for the porting script (port_seed.py) and the app (app.py).

Offsets: every start/end stored in an orientation coding JSON counts UTF-16 code units, i.e.
JavaScript string positions, the same as prf-open's highlights. Python indexes strings by code
point, which differs only for characters outside the BMP (e.g. emoji); utf16_len /
index_from_utf16 convert between the two.
"""

import csv
import hashlib
import re

QUESTIONS = ["goodatml", "discipline"]
TIMES = ["1-Pre", "2-Post", "3-DelayPost"]
ORIENTATIONS = ["model", "apply", "both", "neither"]
FORMAT = "prf-orientation-coding"
FORMAT_VERSION = 1

# A word is a run of non-whitespace characters. app.js uses the same rule (/\S+/g).
WORD_RE = re.compile(r"\S+")


def norm_header(h):
    return re.sub(r"[^a-z0-9:/>]", "", (h or "").strip().lower())


def canonical_time(t):
    """Map spelling variants ('3-Delay Post', 'post') onto the labels in TIMES (as prf-open)."""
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


def parse_data(path):
    """Participants from the data CSV, read exactly as prf-open reads it (so that prf-open's
    highlight offsets still point at the same characters), but keeping every participant
    with an id and a goodatml/discipline answer.

    Returns {id: {id, site, group, responses: {question: {time: text}}}}.
    """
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
            continue  # rows without an id are not analyzed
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
    return {
        pid: p for pid, p in participants.items()
        if any(text.strip() for answers in p["responses"].values() for text in answers.values())
    }


def response_key(pid, question, time):
    return f"{pid}|{question}|{time}"


def iter_responses(participants):
    """(key, participant, question, time, text) for every non-empty answer."""
    for pid in sorted(participants):
        p = participants[pid]
        for q in QUESTIONS:
            for t in TIMES:
                text = p["responses"][q].get(t, "")
                if text.strip():
                    yield response_key(pid, q, t), p, q, t, text


def text_hash(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def utf16_len(s):
    return len(s.encode("utf-16-le")) // 2


def utf16_offsets(text):
    """List mapping each code-point index 0..len(text) to its UTF-16 offset."""
    out, u = [0], 0
    for ch in text:
        u += 2 if ord(ch) > 0xFFFF else 1
        out.append(u)
    return out


def index_from_utf16(text, u):
    """Code-point index of UTF-16 offset u (None if u falls inside a surrogate pair or out of range)."""
    offs = utf16_offsets(text)
    try:
        return offs.index(u)
    except ValueError:
        return None


def words(text):
    """[(start, end)] of every word, in code-point indices."""
    return [(m.start(), m.end()) for m in WORD_RE.finditer(text)]


def merge_word_codes(text, word_codes):
    """Spans (UTF-16 offsets) from per-word codes: consecutive words with the same code
    become one span, covering the whitespace between them. word_codes: [((start, end), code|None)]
    in code-point indices."""
    offs = utf16_offsets(text)
    spans = []
    prev_code = None  # code of the previous word (None: uncoded, or no previous word)
    for (s, e), code in word_codes:
        if code is not None and code == prev_code:
            spans[-1]["end"] = offs[e]
        elif code is not None:
            spans.append({"start": offs[s], "end": offs[e], "code": code})
        prev_code = code
    return spans
