# PRF split coding

prf-open's codes **without +/−/=**. Each answer (question × Pre / Post / Delay-post) is coded
on its own. See `spec.txt`.

```
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
```

## 1. Import from prf-open (`import_split.py`)

```
python import_split.py            # the three DEFAULT_CODERS files
python import_split.py --force    # replace existing outputs (a .bak copy is kept)
python import_split.py a_highlights.json --data ... --codebook ... --out-dir ...
```

By default the script goes through every file in `DEFAULT_CODERS` in `split_common.py` (the same
files as prf-open's `DEFAULT_CODERS`). It reads prf-open's default data CSV and codebook. Each
`x_highlights.json` is written to `x_split.json` in `DEFAULT_DATA_DIR` (or `--out-dir`). Only
JSON is written, no CSV. The script prints what it used and what it skipped. The rules
(all in `import_split.py`):

| prf-open highlight | becomes |
|---|---|
| `-X` or `=X` on the **Pre** answer | `X` on the Pre answer |
| `+X` or `=X` on the **Post** / **Delay-post** answer | `X` on that answer |
| `-X` on Post, `+X` on Pre, on a note, auto-added, propose-new-code, pattern codes (`return-to-pre`) | not used |

Code rules, in `split_common.py`, apply on import, whenever the app reads a split JSON
(coding, Compare and Stats), and when you apply a code:

- `CODE_MERGES` renames codes, ignoring case: `overfitting` → `overfitting-underfitting`,
  `programming` → `foundations_programming`, `AGI` → `general-ai`. The codebook offers the new
  name only.
- `MODIFIED_CODES`: `-narrower-focus` reads as "less narrowly focused" and becomes `general-ai`
  on whichever answer it sits on. The usual modifier/time-step rule does not apply to it.
  `narrower-focus` itself is not a code here (it's in `EXCLUDED_CODES`), so `+narrower-focus`
  and `=narrower-focus` are not used.
- `IMPLIED_CODES`: a highlight of `data-selection`, `feature-selection` or `data-patterns` always
  comes with a `data` highlight on the same text (`source: "implied"`), unless a `data`
  highlight already covers it. Removing the implying highlight also removes its implied one. You
  can't remove `data` while a code that implies it is still on that text.
- `EXCLUDED_CODES` (`terms`, `elaboration`, `narrower-focus`) are not used anywhere. They aren't offered for
  coding, aren't imported, and are dropped when a split JSON is read.

Overlapping highlights of the same code on one answer become one highlight, and
`imported_from` records the prf-open codes behind it. Codes not in the codebook are kept and
shown in grey.

**Notes.** The coder's prf-open notes are copied into the split JSON (`notes`). They come from
the highlights JSON, or for older files from the coder's notes CSV (the one recorded in the file,
else `x.csv` next to `x_highlights.json`). The coding page shows them in a yellow box below each
question's answers, one box per transition (Pre → Post, Pre/Post → Delay-post). The notes can be
edited there and are saved to the split JSON as you type (prf-open's files are not changed).

## 2. Coding (`python app.py`, http://127.0.0.1:5005)

Give the data CSV, the codebook and your split JSON, then click **Load**. Select text in one
answer, then type a code in the popup or click a code in the right column. Every change is saved
to the split JSON. It is copied to `.bak` the first time it's overwritten in a session. The list shows `answers with a code / answers`
and the number of highlights. j / k moves between participants.

## 3. Compare (http://127.0.0.1:5005/compare)

This page opens the three `*_split.json` files by default (one path per line; edit and click
**Load**). Nothing is written.

- **Unit**: one code on one answer, present or not. A coder only counts for the participants they
  coded. A participant is compared once two coders have coded it, or tick "only coded by every
  coder".
- **Positive agreement**: 2·both / (2·both + one only), pooled over pairs of coders. It ignores
  codes nobody gave.
- **Every coder agrees**: the share of the codes given on an answer that every coder gave.
- **Fleiss' κ** covers participants coded by all coders, over every answer × code. **Cohen's κ**
  is given for each pair (`κ 1–2`, `κ 1–3`, `κ 2–3`) over the participants both coders coded.
  Nothing is computed per word. Both κs are also shown for each code (unit: one answer, given that
  code or not), for each question × time step, and for each participant. Each answer card in the
  participant view shows the pairs' κ too. The site × group table shows the mean of the pairs'
  Cohen's κ, with each pair on hover. Positive agreement is **not** κ: it isn't chance-corrected.
- Results are broken down by question × time step, by code (k of m coders gave it), and by
  participant (worst first). Click a participant to see every coder's highlights per answer.

## 4. Stats (http://127.0.0.1:5005/stats)

Code frequencies at Pre, Post and Delay-post, from the same files as Compare. Nothing is written.

- The coders' codes are combined by **set union**: an answer has a code if any coder gave it.
  Question "either" also takes the union of goodatml and discipline at each time step.
- Only participants that at least one coder coded are counted. At each time step, % is out of
  those who answered then. Tick "only participants who answered at all three time steps" to use
  the same people at every time step.
- Columns: Pre, Post and Delay-post (count and %), plus Δ Post−Pre and Δ Delay−Pre in percentage
  points. You can split them by group A / B. Click a heading to sort.
- Click a count to see those participants' answers, with the text each coder gave that code
  highlighted.

## Split JSON format

```json
{"format": "prf-open-split", "version": 1, "saved_at": "…",
 "files": {"data": "…", "codebook": "…"},
 "import": {"source": "…", "stats": {…}, "rules": {…}, "not_in_codebook": {…}, "notes_source": "…"},
 "note_columns": {"goodatml_pp": "goodatml: pre->post", …},
 "notes": {"P-A-01": {"goodatml_pp": "…", "discipline_pd": "…"}},
 "highlights": [{"annotation_id": "…", "participant_id": "…", "field": "goodatml|1-Pre",
                 "start": 3, "end": 15, "text": "…", "code": "training", "theme": "…",
                 "comment": "", "source": "imported" | "coded",
                 "imported_from": [{"full_code": "-training", "transition": "goodatml_pp"}]}]}
```

Offsets are JavaScript (UTF-16) positions into the answer text, as in prf-open.
