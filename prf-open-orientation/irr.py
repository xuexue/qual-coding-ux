"""
IRR computation
"""

import re
import csv
from sklearn.metrics import cohen_kappa_score


f1 = "coding_qual_open_knowledge_view_sample2_lisa.csv" # subset
f2 = "coding_qual_open_knowledge_view.csv"
ids = ["NCSU-A-03", "NCSU-A-11", # TODO: Fix leading 0s
       "NCSU-B-08", "NCSU-B-09",  # TODO: Fix leading 0s
       "TUD-A-09", "TUD-A-14",   # TODO: Fix leading 0s
       "TUD-B-09", "TUD-B-16",   # TODO: Fix leading 0s
       "UTM-A-01", "UTSG-A-06", 
       "UTM-B-04", "UTSG-B-03"]

CODES = ["Model Session", "Apply Session", "Both", "Neither", "Empty/ I don't know answer"]

# -------------


def normalize_newlines(text):
    """Canonicalize Windows (\\r\\n) and classic-Mac (\\r) line breaks to \\n.

    Source CSVs get edited across Windows, Mac, and various tools (Excel,
    git autocrlf, ...), each with their own convention for line breaks
    embedded inside a cell. Left as-is, that convention can silently change
    between saves without the text actually changing meaning, which:
    - shifts `text_hash`, since it hashes raw bytes (\\n, \\r\\n, and \\r all
      hash completely differently for the same content), invalidating the
      sidecar cache and forcing a `reconstruct_fallback` re-derive every
      time the file round-trips through a different tool/OS, and
    - can misalign previously-saved span offsets against the current text
      if the character count of a row's embedded newlines changed.

    Normalizing once, right where text enters the app (CSV read, POST
    payload), keeps hashing/tokenizing/offsets stable regardless of what
    last touched the file, and any row saved from here on writes back with
    a consistent \\n, so the file's line endings converge over time.
    """
    if text is None:
        return text
    return text.replace("\r\n", "\n").replace("\r", "\n")


def text_hash(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def tokenize_with_offsets(text):
    return [(m.start(), m.end(), m.group()) for m in re.finditer(r"[^\s;]+", text)]


def _reconstruct_fallback_greedy(toks_with_offsets, code_tokens):
    """Single-pass greedy matcher: largest-token-count code first, each
    claiming the first unclaimed occurrence of each of its tokens in text
    order. Fast, but not complete: it can leave a code's sequence
    half-matched when an earlier, greedier claim on a shared word was the
    wrong one. Used only as a last-resort fallback when the exhaustive
    search in `reconstruct_fallback` gives up (genuinely no full matching
    exists, or the search budget is exhausted).

    If a token can't be found from the current scan position onward, it is
    skipped rather than treated as a dead end: an earlier version stopped
    advancing for that code entirely the moment one token failed (e.g. a
    typo like "start" saved as "st art", where "st"/"art" don't exist in
    the text at all), silently abandoning every token after it too — and
    whatever it had already (wrongly) claimed on the way to getting stuck
    stayed claimed, which could starve an otherwise-perfectly-matchable
    *other* code of a token it needed. Skipping means one bad token only
    costs itself, not the rest of its own code's sequence or anyone else's.
    """
    claimed = [False] * len(toks_with_offsets)
    spans = []
    for code in sorted(CODES, key=lambda c: -len(code_tokens[c])):
        pos = 0  # resume point in text for this code's next candidate
        for tok in code_tokens[code]:
            for i in range(pos, len(toks_with_offsets)):
                start, end, t = toks_with_offsets[i]
                if not claimed[i] and t == tok:
                    spans.append({"start": start, "end": end, "code": code})
                    claimed[i] = True
                    pos = i + 1
                    break
            # else: not found from `pos` onward — skip this one token and
            # keep trying the rest of the code's sequence from the same `pos`.
    spans.sort(key=lambda s: s["start"])
    return spans


def reconstruct_fallback(text, cells):
    """Best-effort span reconstruction from saved per-code strings.

    Matches whitespace-delimited tokens of `text`, in order, against each
    code's own token sequence. Used only when no exact sidecar spans are
    available for a row (e.g. after a hand-edit). A cell's tokens can be
    delimited by spaces or semicolons (some coders separate multiple
    excerpts within one cell with "; "), and this always strips semicolons
    the same way `tokenize_with_offsets` does for `text` itself: unconditionally,
    regardless of whether `text` happens to contain a semicolon too. Cell
    values are literal substrings of `text`, so a word that's tokenized
    without its semicolon on the text side (e.g. "sets;" -> "sets") must be
    tokenized identically on the cell side, or the two token streams can
    never line up — treating semicolons as a delimiter only when `text`
    itself has none was tried before and broke exactly that case.

    A single greedy left-to-right pass is not enough: when a word is shared
    between codes (or a code's own tokens repeat), claiming the first
    available occurrence can strand a *later* code (or a later token of the
    same code) with no occurrence left to match, even though a different,
    still-valid choice earlier on would have left one free. For example
    "cat dog cat dog" with Model="cat dog" and Apply="dog cat": grabbing
    token 0/1 for Model leaves Apply only "dog" at the end, unmatched —
    but Model taking tokens 0 and 3 instead leaves 1/2 free for Apply.

    So this does a backtracking search: try to place each code's token
    sequence (largest token-count first, so failures surface, and get
    backtracked, as early as possible), and whenever a placement dead-ends,
    undo it and try the next candidate occurrence — including reopening
    choices made for earlier codes — until every code's tokens are fully
    matched or every possibility has been tried. This is exponential in the
    worst case, so a step budget caps the search; if the budget runs out
    (or no full matching exists at all, e.g. the cell text doesn't actually
    come from this text) it falls back to the old single-pass greedy match,
    which is complete but may leave some tokens unmatched.
    """
    code_tokens = {code: cells[code].replace(';', ' ').split() for code in CODES}

    toks_with_offsets = tokenize_with_offsets(text)
    positions_by_tok = {}
    for i, (_, _, tok) in enumerate(toks_with_offsets):
        positions_by_tok.setdefault(tok, []).append(i)

    # A cell token that doesn't exist anywhere in `text` (a typo, a
    # hand-edit, ...) can never be matched no matter what order things are
    # tried in. Requiring it anyway would make the *entire* joint search
    # fail — since every code must be fully satisfied at once — silently
    # taking every other, perfectly-matchable code down with it. Drop those
    # tokens from the search target before searching: they get no span
    # (there's nothing in `text` to point them at), but the rest of that
    # code's real tokens, and every other code, still get matched.
    code_tokens = {
        code: [tok for tok in toks if tok in positions_by_tok]
        for code, toks in code_tokens.items()
    }

    codes_order = sorted(CODES, key=lambda c: -len(code_tokens[c]))
    token_lists = [code_tokens[c] for c in codes_order]

    MAX_STEPS = 200_000
    steps = 0
    claimed = [False] * len(toks_with_offsets)
    assignment = [None] * len(codes_order)

    def place(code_idx, tok_idx, positions, after):
        nonlocal steps
        tokens = token_lists[code_idx]
        if tok_idx == len(tokens):
            assignment[code_idx] = list(positions)
            return advance(code_idx + 1)
        for i in positions_by_tok.get(tokens[tok_idx], ()):
            if i <= after or claimed[i]:
                continue
            steps += 1
            if steps > MAX_STEPS:
                return False
            claimed[i] = True
            positions.append(i)
            if place(code_idx, tok_idx + 1, positions, i):
                return True
            positions.pop()
            claimed[i] = False
        return False

    def advance(code_idx):
        if code_idx == len(codes_order):
            return True
        if not token_lists[code_idx]:
            assignment[code_idx] = []
            return advance(code_idx + 1)
        return place(code_idx, 0, [], -1)

    if advance(0):
        spans = []
        for code, positions in zip(codes_order, assignment):
            for i in positions:
                start, end, _ = toks_with_offsets[i]
                spans.append({"start": start, "end": end, "code": code})
        spans.sort(key=lambda s: s["start"])
        return spans

    return _reconstruct_fallback_greedy(toks_with_offsets, code_tokens)







# -------------

# TODO -- fix this!
c = reconstruct_fallback("When we X we want to Y and then X",
                     {'Model Session': "we want to Y",
                      'Apply Session': "When we X  and then X",
                      'Both': "",
                      'Neither': "",
                      'Empty/ I don\'t know answer': "",
                      })
#for line in c:
#    print(line)

def read(f):
    data = {}
    for line in csv.DictReader(open(f)):
        id = line['id']
        time = line['time']
        if id in ids:
            result = reconstruct_fallback(line['response'], line)
            key = (id, time)
            data[key] = result
    return data

def combine_codes(c):
    if c == "Empty/ I don't know answer":
        return "Neither"
    return c


"""
response = "Hello hello hello"
c1       = "Hello"
c2       = "hello"
c3       = "hello"
"""
coder1 = read(f1)
coder2 = read(f2)




coder1_all = []
coder2_all = []

num_full_responses = 0
for id in ids:
    for time in ['1-Pre', '2-Post', '3-DelayPost']:
        key = (id, time)
        if (key not in coder1): continue
        c1 = coder1[key]
        c2 = coder2[key]

        # TODO: remove this , and use the assert instead
        if len(c1) != len(c2):
            print("ID:" + id + " Time:" + time)
            print(len(c1))
            print(len(c2))
            print ("--------")

            '''
            for i in range(min(len(c1), len(c2))):
                print(c1[i], c2[i])
            print("--------------------------")
            '''
            import pdb; pdb.set_trace()
            continue

        #assert len(c1) == len(c2)

        for i in range(len(c1)):
            if c1[i]['start'] != c2[i]['start']:
                # continue # also issue with incomplete coding; to fix
                print('--------')
                print('coder1')
                print(coder1[key])
                print('coder2')
                print(coder2[key])
                print('--------')
                print(c1[i])
                print(c2[i])
                print('--------')
                import pdb; pdb.set_trace()

            assert c1[i]['start'] == c2[i]['start']
            assert c1[i]['end'] == c2[i]['end']

            coder1_all.append(combine_codes(c1[i]['code']))
            coder2_all.append(combine_codes(c2[i]['code']))
        num_full_responses += 1

#print(num_full_responses)
#import pdb; pdb.set_trace()
#print(coder1_all)
#print(coder2_all)
output = cohen_kappa_score(coder1_all, coder2_all)

'''
output = cohen_kappa_score(["both", "both", "neither"],
                           ["both", "neither", "neither"])
'''

print(output)

# p_o = 2/3
# p_e = (2/3 * 1/3 + 1/3 * 2/3)
# kappa = (p_o - p_e) / (1 - p_e)
# print(kappa)

