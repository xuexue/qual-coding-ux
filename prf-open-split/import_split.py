"""Import prf-open highlights into split coding files (all of the importing logic is here).

Run:   python import_split.py            (refuses to overwrite existing outputs)
       python import_split.py --force    (replaces them; a .bak copy of each is kept)
       python import_split.py a_highlights.json b_highlights.json   (other prf-open files)

With no files given, it imports every file in DEFAULT_CODERS (split_common.py, the same as
prf-open's DEFAULT_CODERS), with prf-open's default data CSV and codebook (DEFAULT_PATHS).

Each x_highlights.json is written to x_split.json in DEFAULT_DATA_DIR (or --out-dir); open
those in app.py (coding) and on its /compare page. The rules:

- Only highlights on a participant's answer are used (not on a note; not auto-added codes,
  which have no highlighted text; not propose-new-code).
- CODE_MERGES (split_common.py: overfitting -> overfitting-underfitting, programming ->
  foundations_programming, AGI -> general-ai; case ignored) is applied, then the modifier is
  dropped. Pattern codes (no +/-/=, e.g. return-to-pre) are not used, and neither is any code
  in EXCLUDED_CODES (split_common.py; e.g. "terms", "elaboration").
- The modifier must say that the code is in the answer the highlight sits on
  (IMPORT_MODIFIERS): "-X" / "=X" on the Pre answer, "+X" / "=X" on the Post or Delay-post
  answer. Anything else (e.g. "-X" on the Post answer) is not used.
- Except MODIFIED_CODES: "-narrower-focus" ("less narrowly focused") is coded general-ai on
  whichever answer it sits on. narrower-focus is not a code here (EXCLUDED_CODES), so
  "+narrower-focus" and "=narrower-focus" are not used.
- Overlapping highlights of the same code on the same answer become one highlight covering
  both; where each came from is kept in "imported_from".
- IMPLIED_CODES: a data-selection, feature-selection or data-patterns highlight also gets a
  "data" highlight on the same text (unless a data highlight already covers it).
- Codes not in the codebook are kept (and listed), so nothing a coder applied is lost.
- The coder's notes are copied into the split JSON ("notes"), from the highlights JSON or,
  for older files, the coder's notes CSV; the coding page shows them (read only).
"""

import argparse
import json
import sys
import uuid
from collections import Counter
from datetime import datetime
from pathlib import Path

from split_common import (
    CODE_MERGES, DEFAULT_CODERS, DEFAULT_DATA_DIR, DEFAULT_PATHS, EXCLUDED_CODES, IMPLIED_CODES,
    MODIFIED_CODES, NOTE_COLUMNS, PROPOSE_CODE, QUESTIONS, TIME_COLUMNS, TIMES,
    add_implied, concept_codes, merge_target, norm_header, parse_codebook, parse_data, read_rows,
    split_path_for, utf16_offsets, write_split_json,
)


def same_file(a, b):
    try:
        return bool(a) and bool(b) and Path(a).expanduser().resolve() == Path(b).expanduser().resolve()
    except OSError:
        return False


# CODE_MERGES, MODIFIED_CODES and IMPLIED_CODES are in split_common.py (the app uses them too).

# Which prf-open modifiers say that the code is in the answer the highlight sits on.
IMPORT_MODIFIERS = {
    "1-Pre": {"-", "="},
    "2-Post": {"+", "="},
    "3-DelayPost": {"+", "="},
}


def locate(text, item):
    """UTF-16 (start, end) of a prf-open highlight in text, or None.

    Its offsets are trusted when the text there matches the saved excerpt; otherwise the
    excerpt occurrence nearest the offset is used (as prf-open's resolveAnchor)."""
    excerpt = item.get("text") or ""
    offs = utf16_offsets(text)
    try:
        us, ue = int(item.get("start")), int(item.get("end"))
    except (TypeError, ValueError):
        us = ue = -1
    if us in offs and ue in offs and us < ue:
        if not excerpt or text[offs.index(us):offs.index(ue)] == excerpt:
            return us, ue
    if not excerpt:
        return None
    hits, i = [], text.find(excerpt)
    while i != -1:
        hits.append(i)
        i = text.find(excerpt, i + 1)
    if not hits:
        return None
    best = min(hits, key=lambda h: abs(offs[h] - max(us, 0)))
    return offs[best], offs[best + len(excerpt)]


def note_key_for_header(h):
    """A notes CSV header -> prf-open's note key (as prf-open reads it)."""
    n = norm_header(h)
    q = next((q for q in QUESTIONS if q in n), None)
    if q is None:
        return None
    return f"{q}_pd" if "delay" in n else f"{q}_pp"


def parse_notes_csv(path):
    """{pid: {note_key: text}} from a prf-open notes CSV, as prf-open reads it."""
    notes = {}
    rows = read_rows(path)
    if not rows:
        return notes
    header = rows[0]
    id_col = next((i for i, h in enumerate(header) if norm_header(h) == "id"), None)
    if id_col is None:
        raise ValueError(f"Notes file has no 'id' column: {path}")
    keys = {i: note_key_for_header(h) for i, h in enumerate(header) if i != id_col}
    for row in rows[1:]:
        pid = row[id_col].strip() if id_col < len(row) else ""
        if not pid:
            continue
        entry = notes.setdefault(pid, {})
        for i, key in keys.items():
            val = row[i].strip() if key and i < len(row) else ""
            if not val:
                continue
            if entry.get(key):
                if val not in entry[key]:
                    entry[key] += "\n" + val
            else:
                entry[key] = val
    return notes


def import_notes(source_path, doc):
    """(notes, where they came from) for a prf-open highlights file.

    prf-open keeps a copy of the notes in the highlights JSON ("notes"); older files have
    none, and then the coder's notes CSV is read, as prf-open's analysis page does: the one
    recorded in the file, else x.csv next to x_highlights.json."""
    notes = doc.get("notes") if isinstance(doc, dict) else None
    if isinstance(notes, dict):
        source = "highlights JSON"
    else:
        files = doc.get("files") if isinstance(doc, dict) and isinstance(doc.get("files"), dict) else {}
        recorded = files.get("notes") if isinstance(files.get("notes"), str) else ""
        recorded = str(Path(recorded).expanduser()) if recorded else ""
        p = Path(source_path)
        sibling = (p.with_name(p.name[: -len("_highlights.json")] + ".csv")
                   if p.name.endswith("_highlights.json") else None)
        source = (recorded if recorded and Path(recorded).exists()
                  else str(sibling) if sibling and sibling.exists() else "")
        notes = parse_notes_csv(source) if source else {}
    clean = {}
    for pid, n in sorted(notes.items()):
        if not isinstance(n, dict):
            continue
        kept = {k: v.strip() for k, v in n.items()
                if k in NOTE_COLUMNS and isinstance(v, str) and v.strip()}
        if kept:
            clean[pid] = kept
    return clean, source


def import_highlights(source_path, participants, codebook):
    """Split highlights from one prf-open highlights JSON.
    Returns (highlights, stats, not_in_codebook, notes, notes_source)."""
    with open(source_path, encoding="utf-8") as f:
        doc = json.load(f)
    notes, notes_source = import_notes(source_path, doc)
    raw = doc.get("highlights", []) if isinstance(doc, dict) else doc
    if not isinstance(raw, list):
        raise ValueError(f"No highlights in {source_path}")
    themes = {c["code"]: c["theme"] for c in concept_codes(codebook)}
    patterns = {c["code"] for c in codebook if c["kind"] == "pattern"} - set(themes)

    stats = Counter()
    not_in_codebook = Counter()
    kept = {}  # (pid, field, code) -> [{start, end, theme, origin}]
    texts = {}
    for item in raw:
        if not isinstance(item, dict):
            continue
        stats["highlights in the prf-open file"] += 1
        code, modifier = item.get("code") or "", item.get("modifier") or ""
        question, _, time = (item.get("field") or "").partition("|")
        pid = item.get("participant_id") or ""
        if item.get("source") != "response" or question not in QUESTIONS or time not in TIMES:
            stats["skipped: on a note, or added with no highlight"] += 1
            continue
        if code == PROPOSE_CODE:
            stats["skipped: propose-new-code"] += 1
            continue
        full = item.get("full_code") or f"{modifier}{code}"
        merged_code = merge_target(code)
        if merged_code != code:
            stats[f"renamed: {code} -> {merged_code}"] += 1
        code = merged_code
        special = MODIFIED_CODES.get((modifier, code))
        if special:
            stats[f"'{modifier}{code}' coded {special} (on the {TIME_COLUMNS[time]} answer)"] += 1
            code = special
        if code in EXCLUDED_CODES:
            stats["skipped: excluded code (EXCLUDED_CODES)"] += 1
            continue
        if not special and (not modifier or code in patterns):
            stats["skipped: pattern code (no +/-/=)"] += 1
            continue
        if not special and modifier not in IMPORT_MODIFIERS[time]:
            stats[f"skipped: '{modifier}' on the {TIME_COLUMNS[time]} answer"] += 1
            continue
        text = participants.get(pid, {}).get("responses", {}).get(question, {}).get(time)
        if not text:
            stats["skipped: answer not in the data CSV"] += 1
            continue
        where = locate(text, item)
        if where is None:
            stats["skipped: highlighted text not found in the answer"] += 1
            continue
        if code not in themes:
            not_in_codebook[code] += 1
        field = f"{question}|{time}"
        texts[(pid, field)] = text
        kept.setdefault((pid, field, code), []).append({
            "start": where[0], "end": where[1], "theme": themes.get(code, item.get("theme") or ""),
            "origin": {"full_code": full, "transition": item.get("transition") or "",
                       "annotation_id": item.get("annotation_id") or ""},
        })
        stats["imported"] += 1

    now = datetime.now().isoformat(timespec="seconds")
    out = []
    for (pid, field, code), items in sorted(kept.items()):
        items.sort(key=lambda h: (h["start"], h["end"]))
        merged = []
        for h in items:
            if merged and h["start"] < merged[-1]["end"]:
                merged[-1]["end"] = max(merged[-1]["end"], h["end"])
                merged[-1]["imported_from"].append(h["origin"])
                stats["merged into an overlapping highlight of the same code"] += 1
            else:
                merged.append({**h, "imported_from": [h["origin"]]})
        text = texts[(pid, field)]
        offs = utf16_offsets(text)
        for m in merged:
            out.append({
                "annotation_id": uuid.uuid4().hex[:12], "participant_id": pid, "field": field,
                "start": m["start"], "end": m["end"],
                "text": text[offs.index(m["start"]):offs.index(m["end"])],
                "code": code, "theme": m["theme"], "comment": "", "source": "imported",
                "imported_from": m["imported_from"], "created_at": now,
            })
    for h in add_implied(out, themes, now):
        stats[f"added: {h['code']} (implied by {IMPLIED_CODES_BY_TARGET[h['code']]})"] += 1
    stats["highlights in the split file"] = len(out)
    stats["participants with notes"] = len(notes)
    return out, dict(sorted(stats.items())), dict(not_in_codebook), notes, notes_source


IMPLIED_CODES_BY_TARGET = {}
for _src, _dst in IMPLIED_CODES.items():
    IMPLIED_CODES_BY_TARGET[_dst] = "/".join(filter(None, [IMPLIED_CODES_BY_TARGET.get(_dst), _src]))


def import_meta(source, stats, unknown, notes, notes_source):
    return {
        "import": {
            "imported_at": datetime.now().isoformat(timespec="seconds"),
            "source": source,
            "rules": {t: sorted(m) for t, m in IMPORT_MODIFIERS.items()},
            "code_merges": CODE_MERGES,
            "modified_codes": {f"{m}{c}": v for (m, c), v in MODIFIED_CODES.items()},
            "implied_codes": IMPLIED_CODES,
            "notes_source": notes_source,
            "stats": stats,
            "not_in_codebook": unknown,
        },
        # The coder's prf-open notes, read only here: {pid: {note key: text}}.
        "note_columns": NOTE_COLUMNS,
        "notes": notes,
    }


def import_file(source, data, codebook_path, participants=None, codebook=None, split="",
                force=False, backed_up=None, out_dir=None):
    """Import one prf-open highlights JSON and write the split JSON.

    split defaults to <out_dir>/x_split.json (out_dir: DEFAULT_DATA_DIR). Raises
    FileExistsError if the split JSON exists and not force. Returns (paths, highlights, meta)."""
    if not source or not Path(source).exists():
        raise ValueError(f"prf-open highlights JSON not found: {source or '(none given)'}")
    participants = participants if participants is not None else parse_data(data)
    codebook = codebook if codebook is not None else parse_codebook(codebook_path)
    split = split or split_path_for(source, out_dir)
    if same_file(split, source):
        raise ValueError("The split JSON path is the prf-open file itself; choose another path.")
    if Path(split).exists() and not force:
        raise FileExistsError(split)
    highlights, stats, unknown, notes, notes_source = import_highlights(source, participants, codebook)
    meta = import_meta(source, stats, unknown, notes, notes_source)
    paths = {"data": data, "codebook": codebook_path, "split": split}
    write_split_json(paths, highlights, meta, backed_up)
    return paths, highlights, meta


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("sources", nargs="*",
                    help="prf-open highlights JSON files (default: DEFAULT_CODERS)")
    ap.add_argument("--data", default=str(DEFAULT_PATHS["data"]))
    ap.add_argument("--codebook", default=str(DEFAULT_PATHS["codebook"]))
    ap.add_argument("--out-dir", default=str(DEFAULT_DATA_DIR), help="where to write (default: DEFAULT_DATA_DIR)")
    ap.add_argument("--force", action="store_true", help="overwrite existing split files")
    args = ap.parse_args()

    sources = args.sources or [str(p) for p in DEFAULT_CODERS]
    # Two sources with the same file name (in different folders) would overwrite each other.
    outs = [split_path_for(s, args.out_dir) for s in sources]
    clashes = sorted({o for o in outs if outs.count(o) > 1})
    if clashes:
        sys.exit("These inputs would be written to the same output: " + ", ".join(clashes))

    print(f"data:     {args.data}\ncodebook: {args.codebook}\noutput:   {args.out_dir}")
    participants = parse_data(args.data)
    codebook = parse_codebook(args.codebook)
    failed = False
    for source, out in zip(sources, outs):
        print(f"\n== {source}\n   -> {Path(out).name}")
        try:
            paths, _, meta = import_file(source, args.data, args.codebook, participants, codebook,
                                         force=args.force, out_dir=args.out_dir)
        except FileExistsError as e:
            print(f"   {e} exists; run with --force to replace it")
            failed = True
            continue
        except (OSError, ValueError) as e:
            print(f"   error: {e}")
            failed = True
            continue
        for k, v in meta["import"]["stats"].items():
            print(f"   {k:60s} {v}")
        unknown = meta["import"]["not_in_codebook"]
        if unknown:
            print("   codes not in the codebook (kept): " +
                  ", ".join(f"{c} ({n})" for c, n in sorted(unknown.items())))
        print(f"   notes from: {meta['import']['notes_source'] or '(none found)'}")
        print(f"   wrote {paths['split']}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
