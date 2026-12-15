"""Build the seed orientation-coding JSON from prf-open highlights (spec.txt, "Porting").

Fill in the paths below, then run:   python port_seed.py
(It refuses to overwrite an existing output file unless run with --force.)

What it does, per word of each participant's goodatml / discipline answer:

1. Takes every highlight, from every prf-open highlights JSON listed, that sits on a
   participant's answer. Highlights on notes, and auto-added codes (no highlighted text),
   are ignored.
2. Keeps it only if its modifier fits the answer it sits on (the modifier says which answer
   contains the idea):
     pre->post                "+X" / "=X" on the Post answer,        "-X" on the Pre answer
     pre/post->delay-post     "+X" / "=X" on the Delay-post answer,  "-X" on the Pre answer
                              (and on the Post answer too if MINUS_ON_POST_FOR_DELAY = True)
   Pattern codes and anything else are skipped.
3. Renames the code with CODE_MERGES (as in prf-open), then looks it up in the orientation
   codebook by exact name. Codes not in it, or with no orientation there, are skipped.
4. A word touched by any part of a kept highlight gets that highlight's orientation.
   The orientations of all highlights on one word (from every file) are then combined:
     one orientation              -> that orientation
     model / apply / both, mixed  -> both
     neither + anything else      -> uncoded (unclear)
   Words with no kept highlight stay uncoded. This is only the seed: coders fix the rest.

The output is the coding JSON that app.py opens (one per coder: copy it, or give it to the
app as the "seed" when starting a new coding file).
"""

import argparse
import csv
import json
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path

from orientation_common import (
    FORMAT, FORMAT_VERSION, ORIENTATIONS, QUESTIONS, TIMES, index_from_utf16, iter_responses,
    merge_word_codes, norm_header, parse_data, read_rows, text_hash, words,
)

HERE = Path(__file__).resolve().parent

# ---------------------------------------------------------------- fill these in

# Defaults: the same files as ../prf-open (its DEFAULT_PATHS["data"], and DEFAULT_CODERS: the
# three coders' highlights used by default on its analysis page and in its compare panel).
DEFAULT_DATA_DIR = (HERE / ".." / ".." / "ml-prf-data" / "qual").resolve()

# The participant data CSV the prf-open highlights were made on (prf-open's "Data CSV").
DATA_CSV = str(DEFAULT_DATA_DIR / "qual_participant_view.csv")

# prf-open highlights JSON files (any number).
HIGHLIGHT_JSONS = [
    str(DEFAULT_DATA_DIR / "lisa_utm_utsg_open_highlights.json"),
    str(DEFAULT_DATA_DIR / "KaterinaNCSU_highlights.json"),
    str(DEFAULT_DATA_DIR / "ilinca_tud_open_highlights.json"),
]

CODEBOOK_CSV = str(HERE / "open_codebook_oct29_orientation.csv")

# Where to write the seed.
OUTPUT_JSON = str(DEFAULT_DATA_DIR / "open_orientation_seed.json")

# ---------------------------------------------------------------- settings

# Same hard-coded merges as prf-open's app.py (old code name -> new code name).
CODE_MERGES = {
    "overfitting": "overfitting-underfitting",
}

# In pre/post->delay-post, also keep a "-X" highlighted on the Post answer.
MINUS_ON_POST_FOR_DELAY = False

# prf-open's transition keys (question + "_pp" / "_pd").
TRANSITION_KINDS = ("pp", "pd")


# ---------------------------------------------------------------- helpers

def load_orientation_codebook(path):
    """{code: orientation} for codes with a model/apply/both/neither orientation.

    A code listed twice with different orientations is dropped (reported)."""
    rows = read_rows(path)
    if not rows:
        raise ValueError("Codebook is empty")
    header = [norm_header(h) for h in rows[0]]
    try:
        ci, oi = header.index("code"), header.index("orientation")
    except ValueError:
        raise ValueError("Codebook needs 'code' and 'orientation' columns")
    found, conflicting = {}, set()
    for row in rows[1:]:
        code = row[ci].strip() if ci < len(row) else ""
        orient = row[oi].strip().lower() if oi < len(row) else ""
        if not code or orient not in ORIENTATIONS:
            continue
        if code in found and found[code] != orient:
            conflicting.add(code)
        found[code] = orient
    for code in conflicting:
        print(f"warning: codebook gives '{code}' more than one orientation; it is skipped")
        found.pop(code)
    return found


def transition_of(item, question, time):
    """The prf-open transition of a highlight, as (question, kind); prf-open's default if unset."""
    t = item.get("transition") or ""
    q, _, kind = t.rpartition("_")
    if q in QUESTIONS and kind in TRANSITION_KINDS:
        return q, kind
    return question, ("pd" if time == "3-DelayPost" else "pp")


def modifier_fits(modifier, kind, time):
    if kind == "pp":
        later, earlier = "2-Post", {"1-Pre"}
    else:
        later = "3-DelayPost"
        earlier = {"1-Pre", "2-Post"} if MINUS_ON_POST_FOR_DELAY else {"1-Pre"}
    if modifier in ("+", "="):
        return time == later
    if modifier == "-":
        return time in earlier
    return False


def locate(text, item):
    """Code-point (start, end) of a highlight in text, or None.

    prf-open offsets are UTF-16 (JavaScript) positions. They are trusted when the text there
    matches the saved excerpt; otherwise the excerpt occurrence nearest the offset is used."""
    excerpt = item.get("text") or ""
    try:
        s = index_from_utf16(text, int(item.get("start")))
        e = index_from_utf16(text, int(item.get("end")))
    except (TypeError, ValueError):
        s = e = None
    if s is not None and e is not None and s < e and (not excerpt or text[s:e] == excerpt):
        return s, e
    if not excerpt:
        return None
    hits, i = [], text.find(excerpt)
    while i != -1:
        hits.append(i)
        i = text.find(excerpt, i + 1)
    if not hits:
        return None
    best = min(hits, key=lambda h: abs(h - (s or 0)))
    return best, best + len(excerpt)


def combine(orients):
    if not orients:
        return None
    if "neither" in orients:
        return "neither" if len(orients) == 1 else None
    if len(orients) == 1:
        return next(iter(orients))
    return "both"


def read_highlights(path):
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    raw = doc.get("highlights", []) if isinstance(doc, dict) else doc
    return [h for h in raw if isinstance(h, dict)]


# ---------------------------------------------------------------- main

def build_seed(data_csv, highlight_jsons, codebook_csv):
    participants = parse_data(data_csv)
    orientation_of = load_orientation_codebook(codebook_csv)

    texts = {key: text for key, _, _, _, text in iter_responses(participants)}
    word_lists = {key: words(text) for key, text in texts.items()}
    votes = {key: [set() for _ in ws] for key, ws in word_lists.items()}

    stats = Counter()
    unknown_codes = Counter()
    for path in highlight_jsons:
        for item in read_highlights(path):
            stats["highlights read"] += 1
            question, _, time = (item.get("field") or "").partition("|")
            if item.get("source") == "note" or question not in QUESTIONS or time not in TIMES:
                stats["skipped: not on an answer"] += 1
                continue
            key = f"{item.get('participant_id', '')}|{question}|{time}"
            if key not in texts:
                stats["skipped: answer not in data CSV"] += 1
                continue
            t_question, kind = transition_of(item, question, time)
            if t_question != question:
                stats["skipped: transition is for the other question"] += 1
                continue
            if not modifier_fits(item.get("modifier") or "", kind, time):
                stats["skipped: modifier does not fit this answer (or no modifier)"] += 1
                continue
            code = CODE_MERGES.get(item.get("code") or "", item.get("code") or "")
            orient = orientation_of.get(code)
            if orient is None:
                stats["skipped: code not in codebook, or no orientation"] += 1
                unknown_codes[code] += 1
                continue
            where = locate(texts[key], item)
            if where is None:
                stats["skipped: highlighted text not found in answer"] += 1
                continue
            s, e = where
            touched = [i for i, (ws, we) in enumerate(word_lists[key]) if ws < e and we > s]
            if not touched:
                stats["skipped: highlight covers no word"] += 1
                continue
            for i in touched:
                votes[key][i].add(orient)
            stats["highlights used"] += 1

    responses = {}
    for key, text in texts.items():
        word_codes = []
        for w, orients in zip(word_lists[key], votes[key]):
            code = combine(orients)
            word_codes.append((w, code))
            stats["words"] += 1
            if code:
                stats[f"words coded {code}"] += 1
            elif orients:
                stats["words left uncoded: unclear (neither + other)"] += 1
            else:
                stats["words left uncoded: no highlight"] += 1
        responses[key] = {"text_hash": text_hash(text), "spans": merge_word_codes(text, word_codes)}
    return responses, stats, unknown_codes


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--force", action="store_true", help="overwrite OUTPUT_JSON if it exists")
    args = ap.parse_args()

    if not DATA_CSV or not HIGHLIGHT_JSONS or not OUTPUT_JSON:
        sys.exit("Fill in DATA_CSV, HIGHLIGHT_JSONS and OUTPUT_JSON at the top of port_seed.py first.")
    out = Path(OUTPUT_JSON).expanduser()
    inputs = [Path(p).expanduser().resolve() for p in [DATA_CSV, CODEBOOK_CSV, *HIGHLIGHT_JSONS]]
    if out.resolve() in inputs:
        sys.exit("OUTPUT_JSON is one of the input files; choose another path.")
    if out.exists() and not args.force:
        sys.exit(f"{out} already exists; run with --force to overwrite it.")

    try:
        responses, stats, unknown_codes = build_seed(
            str(Path(DATA_CSV).expanduser()),
            [str(Path(p).expanduser()) for p in HIGHLIGHT_JSONS],
            str(Path(CODEBOOK_CSV).expanduser()))
    except (OSError, ValueError, csv.Error, json.JSONDecodeError) as e:
        sys.exit(f"error: {e}")

    now = datetime.now().isoformat(timespec="seconds")
    doc = {
        "format": FORMAT,
        "version": FORMAT_VERSION,
        "saved_at": now,
        "seed": {
            "created_at": now,
            "data": DATA_CSV,
            "highlights": HIGHLIGHT_JSONS,
            "codebook": CODEBOOK_CSV,
            "code_merges": CODE_MERGES,
            "minus_on_post_for_delay": MINUS_ON_POST_FOR_DELAY,
            "stats": dict(sorted(stats.items())),
        },
        "responses": responses,
        "comments": {},
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(doc, f, indent=2, ensure_ascii=False)

    for k, v in sorted(stats.items()):
        print(f"{k:58s} {v}")
    if unknown_codes:
        print("\ncodes skipped (not in codebook, or no orientation), with counts:")
        for code, n in unknown_codes.most_common():
            print(f"  {code or '(empty)'}: {n}")
    print(f"\nwrote {out}")


if __name__ == "__main__":
    main()
