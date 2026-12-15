# PRF orientation coding

Each word of a participant's `goodatml` and `discipline` answers is coded **model**, **apply**,
**both** or **neither** (see `spec.txt`). The seed comes from the prf-open highlights, mapped
through `open_codebook_oct29_orientation.csv`.

```
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
```

## 1. Seed (`port_seed.py`)

Fill in `DATA_CSV`, `HIGHLIGHT_JSONS` and `OUTPUT_JSON` at the top of `port_seed.py`, then run
`python port_seed.py`. It prints what it used and skipped, and refuses to overwrite an existing
output unless given `--force`. The rules are in the file's docstring:

- Only highlights on answers count; highlights on notes do not.
- `+X`/`=X` count on the later answer of their transition, and `-X` on the Pre answer.
  To count `-X` on the Post answer in pre/post→delay-post too, set `MINUS_ON_POST_FOR_DELAY`.
- `CODE_MERGES` (as in prf-open) is applied first, then codes are matched exactly against the
  codebook. Codes with no orientation are skipped.
- Combining codes on one word: model + apply → both, and anything + both → both. Neither with
  anything else leaves the word uncoded, and so does no highlight at all.

## 2. Coding (`python app.py`, http://127.0.0.1:5002)

- **Data CSV**: the same participant file as prf-open. Everyone with an id is listed.
- **Coding JSON (yours)**: your own file, saved on every change (a `.bak` is made the first time
  it is overwritten in a session).
- **Seed JSON**: only used when your coding JSON doesn't exist yet. Your file starts as a copy
  of the seed.

Select words in any of the six answers (selections snap to whole words), then click a code or
press 1–4. Press 0 (or Delete) to clear. Uncoded words have a red wavy underline. The list shows
`uncoded/total` words per participant. j/k moves between participants.

Each response stores a hash of its text. If the data CSV's text changes later, that answer is
flagged, because its offsets may no longer line up. Recoding any word in it clears the flag.

## 3. IRR (http://127.0.0.1:5002/irr)

Give the data CSV and two coding JSON files, then tick IDs. You can use the filters, **Tick
shown**, or paste a list. The ticked IDs are remembered in the browser. Numbers update as you
tick.

- **Unit**: one word, pooled over both questions and all time points. A word counts only if
  both coders coded it. Words that either coder left uncoded are left out and counted separately.
- Shows Cohen's κ, % agreement, the 4×4 confusion matrix, and per-code counts with specific
  agreement. It also breaks results down by question and by participant, worst first.
- Click a participant to see both codings word by word. Disagreements are outlined in red.

## Tests

`python -m unittest tests/test_synthetic.py -v` uses only made-up data in a temporary folder.

## Coding JSON format

```json
{"format": "prf-orientation-coding", "version": 1, "saved_at": "…",
 "responses": {"<id>|<question>|<time>": {"text_hash": "<sha256>",
               "spans": [{"start": 3, "end": 15, "code": "model"}]}},
 "comments": {"<id>": "…"}}
```

Offsets are JavaScript (UTF-16) string positions into the answer text, as in prf-open.
