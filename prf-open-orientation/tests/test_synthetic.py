"""Tests on made-up data only (written to a temporary folder; no real data is read).

Run from the project folder:   python -m unittest tests/test_synthetic.py -v
"""

import csv
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import app as app_module  # noqa: E402
import port_seed  # noqa: E402

DATA_ROWS = [
    ["", "id", "site", "time", "question", "response"],
    ["1", "S-A-01", "S", "1-Pre", "goodatml", "I like data a lot"],
    ["2", "S-A-01", "S", "2-Post", "goodatml", "We train models and deploy them"],
    ["3", "S-A-01", "S", "1-Pre", "discipline", "\U0001F600 fun stuff"],
    ["4", "S-A-01", "S", "2-Post", "discipline", "Neat things here"],
    ["5", "S-A-01", "S", "2-Post", "questions", "not coded"],
    ["6", "", "S", "1-Pre", "goodatml", "no id: skipped"],
    ["7", "S-B-02", "S", "1-Pre", "goodatml", "Only a pre answer"],
]


def hl(field, start, end, text, code, modifier, transition="", source="response", pid="S-A-01"):
    return {"participant_id": pid, "source": source, "field": field, "transition": transition,
            "start": start, "end": end, "text": text, "code": code, "modifier": modifier}


FILE1 = [
    hl("goodatml|2-Post", 3, 15, "train models", "refinement", "+", "goodatml_pp"),        # model
    hl("goodatml|2-Post", 9, 26, "models and deploy", "building", "+", "goodatml_pp"),     # apply
    hl("goodatml|2-Post", 27, 31, "them", "self-improvement", "+", "goodatml_pp"),         # neither
    hl("goodatml|2-Post", 0, 2, "We", "refinement", "-", "goodatml_pp"),                   # '-' on Post: skipped
    hl("goodatml|2-Post", 0, 2, "We", "training", "+", "goodatml_pp"),                     # no orientation
    hl("goodatml|1-Pre", 7, 11, "data", "overfitting", "-", "goodatml_pp"),                # merged -> model
    hl("goodatml_pp", 0, 4, "note", "refinement", "+", "goodatml_pp", source="note"),     # note: skipped
    hl("goodatml|2-Post", 3, 8, "train", "return-to-pre", "", "goodatml_pd"),              # pattern: skipped
]
FILE2 = [
    hl("goodatml|2-Post", 27, 31, "them", "building", "+", "goodatml_pp"),                 # neither+apply -> uncoded
    hl("discipline|1-Pre", 7, 12, "stuff", "refinement", "-", "discipline_pp"),            # UTF-16 offsets
    hl("discipline|2-Post", 0, 3, "things", "building", "=", "discipline_pp"),             # wrong offsets, text found
    hl("discipline|2-Post", 0, 4, "Neat", "nonexistent-code", "+", "discipline_pp"),       # not in codebook
]


class Synthetic(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        d = Path(self.tmp.name)
        self.data = d / "data.csv"
        with open(self.data, "w", newline="", encoding="utf-8") as f:
            csv.writer(f).writerows(DATA_ROWS)
        self.h1, self.h2 = d / "c1_highlights.json", d / "c2_highlights.json"
        self.h1.write_text(json.dumps({"highlights": FILE1}))
        self.h2.write_text(json.dumps({"highlights": FILE2}))
        self.dir = d

    def tearDown(self):
        self.tmp.cleanup()

    def seed(self):
        return port_seed.build_seed(str(self.data), [str(self.h1), str(self.h2)], port_seed.CODEBOOK_CSV)

    def test_seed_spans(self):
        responses, stats, unknown = self.seed()
        self.assertEqual(responses["S-A-01|goodatml|2-Post"]["spans"], [
            {"start": 3, "end": 8, "code": "model"},
            {"start": 9, "end": 15, "code": "both"},
            {"start": 16, "end": 26, "code": "apply"},
        ])
        self.assertEqual(responses["S-A-01|goodatml|1-Pre"]["spans"], [{"start": 7, "end": 11, "code": "model"}])
        self.assertEqual(responses["S-A-01|discipline|1-Pre"]["spans"], [{"start": 7, "end": 12, "code": "model"}])
        self.assertEqual(responses["S-A-01|discipline|2-Post"]["spans"], [{"start": 5, "end": 11, "code": "apply"}])
        self.assertEqual(responses["S-B-02|goodatml|1-Pre"]["spans"], [])
        self.assertNotIn("S-A-01|questions|2-Post", responses)
        self.assertEqual(stats["words left uncoded: unclear (neither + other)"], 1)
        self.assertIn("nonexistent-code", unknown)
        self.assertIn("training", unknown)

    def test_minus_on_post_flag(self):
        port_seed.MINUS_ON_POST_FOR_DELAY = True
        try:
            self.assertTrue(port_seed.modifier_fits("-", "pd", "2-Post"))
        finally:
            port_seed.MINUS_ON_POST_FOR_DELAY = False
        self.assertFalse(port_seed.modifier_fits("-", "pd", "2-Post"))
        self.assertTrue(port_seed.modifier_fits("=", "pd", "3-DelayPost"))
        self.assertFalse(port_seed.modifier_fits("+", "pp", "1-Pre"))

    def test_app_seed_edit_and_stale(self):
        responses, _, _ = self.seed()
        seed_path = self.dir / "seed.json"
        seed_path.write_text(json.dumps({"format": "prf-orientation-coding", "version": 1,
                                         "responses": responses, "comments": {}}))
        app_module.SESSION_FILE = self.dir / "session.json"
        client = app_module.app.test_client()
        coding = self.dir / "me.json"

        r = client.post("/api/load", json={"data": str(self.data), "coding": str(coding), "seed": str(seed_path)})
        self.assertEqual(r.status_code, 200, r.get_json())
        self.assertTrue(coding.exists())
        snap = r.get_json()
        self.assertEqual(snap["stale"], [])
        self.assertEqual(len(snap["participants"]), 2)

        key = "S-A-01|goodatml|2-Post"
        r = client.post("/api/spans", json={"key": key, "spans": [
            {"start": 0, "end": 2, "code": "neither"}, {"start": 1, "end": 5, "code": "model"},  # overlap dropped
            {"start": 0, "end": 999, "code": "model"}, {"start": 3, "end": 8, "code": "bogus"}]})
        self.assertEqual(r.get_json()["spans"], [{"start": 0, "end": 2, "code": "neither"}])
        self.assertEqual(client.post("/api/comment", json={"participant": "S-A-01", "comment": "hi"}).status_code, 200)

        saved = json.loads(coding.read_text())
        self.assertEqual(saved["responses"][key]["spans"], [{"start": 0, "end": 2, "code": "neither"}])
        self.assertEqual(saved["comments"], {"S-A-01": "hi"})

        # Change the answer text: the response is reported as stale.
        rows = [list(r) for r in DATA_ROWS]
        rows[2][5] = "We trained models and deploy them"
        with open(self.data, "w", newline="", encoding="utf-8") as f:
            csv.writer(f).writerows(rows)
        snap = client.post("/api/load", json={"data": str(self.data), "coding": str(coding)}).get_json()
        self.assertEqual(snap["stale"], [key])

        r = client.post("/api/irr/load", json={"data": str(self.data), "a": str(coding), "b": str(seed_path)})
        self.assertEqual(r.status_code, 200, r.get_json())
        self.assertEqual(len(r.get_json()["coders"]), 2)


if __name__ == "__main__":
    unittest.main()
