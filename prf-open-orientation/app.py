"""Orientation coding app (see spec.txt and README.md).

Run with:  python app.py   (then open http://127.0.0.1:5004)
"""

import csv
import json
import os
import shutil
import tempfile
from datetime import datetime
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory

from orientation_common import (
    FORMAT, FORMAT_VERSION, ORIENTATIONS, QUESTIONS, TIMES, iter_responses, parse_data,
    text_hash, utf16_len,
)

APP_DIR = Path(__file__).resolve().parent
app = Flask(__name__, static_folder=str(APP_DIR / "static"), static_url_path="/static")
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0  # always serve the current JS/CSS

SESSION_FILE = Path.home() / ".prf_orientation_session.json"
DEFAULT_DATA = (APP_DIR / ".." / ".." / "ml-prf-data" / "qual" / "qual_participant_view.csv").resolve()
DEFAULT_SEED = DEFAULT_DATA.parent / "open_orientation_seed.json"  # written by port_seed.py

state = {
    "paths": {"data": "", "coding": "", "seed": ""},
    "participants": {},
    "doc": None,          # the coding JSON being edited
    "backed_up": set(),   # paths already backed up this session
}
irr_state = {"paths": {"data": "", "a": "", "b": ""}}


# ---------------------------------------------------------------- helpers

def expand(p):
    return str(Path(p.strip()).expanduser()) if p and p.strip() else ""


def read_session():
    try:
        return json.loads(SESSION_FILE.read_text())
    except (OSError, ValueError):
        return {}


def write_session(section, paths):
    s = read_session()
    s[section] = paths
    try:
        SESSION_FILE.write_text(json.dumps(s, indent=2))
    except OSError:
        pass


def atomic_write_json(path, doc):
    """Write via a temp file; back up the original once per session."""
    path = Path(path)
    if path.exists() and str(path) not in state["backed_up"]:
        shutil.copy2(path, str(path) + ".bak")
        state["backed_up"].add(str(path))
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(doc, f, indent=2, ensure_ascii=False)
    os.replace(tmp, path)


def empty_doc():
    return {"format": FORMAT, "version": FORMAT_VERSION, "saved_at": "", "responses": {}, "comments": {}}


def read_coding(path):
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    if not isinstance(doc, dict) or not isinstance(doc.get("responses"), dict):
        raise ValueError(f"Not an orientation coding file: {path}")
    doc.setdefault("comments", {})
    return doc


def clean_spans(text, spans):
    """Valid spans only, sorted: integer UTF-16 offsets inside text, known code, no overlap."""
    n = utf16_len(text)
    out = []
    for sp in spans or []:
        try:
            s, e, code = int(sp["start"]), int(sp["end"]), sp["code"]
        except (KeyError, TypeError, ValueError):
            continue
        if code in ORIENTATIONS and 0 <= s < e <= n:
            out.append({"start": s, "end": e, "code": code})
    out.sort(key=lambda sp: sp["start"])
    kept = []
    for sp in out:
        if kept and sp["start"] < kept[-1]["end"]:
            continue
        kept.append(sp)
    return kept


def participant_list(participants):
    return [{"id": p["id"], "site": p["site"], "group": p["group"], "responses": p["responses"]}
            for _, p in sorted(participants.items())]


def stale_keys(participants, doc):
    """Responses whose text changed since they were coded (their offsets may be off)."""
    out = []
    for key, _, _, _, text in iter_responses(participants):
        entry = doc["responses"].get(key)
        if entry and entry.get("spans") and entry.get("text_hash") not in (None, text_hash(text)):
            out.append(key)
    return out


def coding_view(participants, doc):
    return {
        "responses": {k: v.get("spans", []) for k, v in doc["responses"].items()},
        "comments": doc.get("comments", {}),
        "stale": stale_keys(participants, doc),
    }


# ---------------------------------------------------------------- coding page

@app.route("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.route("/api/last-session")
def last_session():
    paths = read_session().get("coding", {})
    paths["data"] = paths.get("data") or str(DEFAULT_DATA)
    paths["seed"] = paths.get("seed") or str(DEFAULT_SEED)
    return jsonify(paths)


def snapshot():
    return {
        "paths": state["paths"],
        "questions": QUESTIONS,
        "times": TIMES,
        "orientations": ORIENTATIONS,
        "participants": participant_list(state["participants"]),
        "seededFrom": (state["doc"] or {}).get("seeded_from", ""),
        **coding_view(state["participants"], state["doc"] or empty_doc()),
    }


@app.route("/api/load", methods=["POST"])
def api_load():
    body = request.get_json(force=True) or {}
    paths = {k: expand(body.get(k, "")) for k in ("data", "coding", "seed")}
    created = False
    try:
        if not paths["data"] or not Path(paths["data"]).exists():
            raise ValueError(f"Data file not found: {paths['data'] or '(none given)'}")
        if not paths["coding"]:
            raise ValueError("A coding JSON path is required (it is created if missing)")
        participants = parse_data(paths["data"])
        if Path(paths["coding"]).exists():
            doc = read_coding(paths["coding"])
        elif paths["seed"]:
            if not Path(paths["seed"]).exists():
                raise ValueError(f"Seed file not found: {paths['seed']}")
            seed = read_coding(paths["seed"])
            doc = {**empty_doc(), "responses": seed["responses"],
                   "comments": seed.get("comments", {}), "seeded_from": paths["seed"],
                   "seed": seed.get("seed", {})}
            created = True
        else:
            doc = empty_doc()
            created = True
    except (OSError, ValueError, csv.Error) as e:
        return jsonify({"error": str(e)}), 400
    state.update(paths=paths, participants=participants, doc=doc, backed_up=set())
    if created:
        try:
            save_doc()
        except OSError as e:
            return jsonify({"error": str(e)}), 500
    write_session("coding", paths)
    return jsonify(snapshot())


def save_doc():
    doc = state["doc"]
    doc["saved_at"] = datetime.now().isoformat(timespec="seconds")
    doc["data"] = state["paths"]["data"]
    atomic_write_json(state["paths"]["coding"], doc)


@app.route("/api/spans", methods=["POST"])
def api_spans():
    """Replace the spans of one response: {key, spans}."""
    body = request.get_json(force=True) or {}
    key = body.get("key", "")
    if state["doc"] is None:
        return jsonify({"error": "Load the files first"}), 400
    pid, question, time = (key.split("|") + ["", "", ""])[:3]
    text = state["participants"].get(pid, {}).get("responses", {}).get(question, {}).get(time)
    if not text:
        return jsonify({"error": f"unknown response {key}"}), 400
    spans = clean_spans(text, body.get("spans"))
    previous = state["doc"]["responses"].get(key)
    state["doc"]["responses"][key] = {"text_hash": text_hash(text), "spans": spans}
    try:
        save_doc()
    except OSError as e:
        if previous is None:
            state["doc"]["responses"].pop(key, None)
        else:
            state["doc"]["responses"][key] = previous
        return jsonify({"error": str(e)}), 500
    return jsonify({"key": key, "spans": spans})


@app.route("/api/comment", methods=["POST"])
def api_comment():
    body = request.get_json(force=True) or {}
    pid = body.get("participant", "")
    if state["doc"] is None or pid not in state["participants"]:
        return jsonify({"error": "unknown participant"}), 400
    comments = state["doc"].setdefault("comments", {})
    value = body.get("comment", "")
    if value.strip():
        comments[pid] = value
    else:
        comments.pop(pid, None)
    try:
        save_doc()
    except OSError as e:
        return jsonify({"error": str(e)}), 500
    return jsonify({"ok": True})


# ---------------------------------------------------------------- IRR page
#
# Read only: two coding JSON files are compared word by word; the numbers are computed in the
# browser (static/irr.js) so that they update as IDs are ticked.

@app.route("/irr")
def irr_page():
    return send_from_directory(app.static_folder, "irr.html")


@app.route("/api/irr/last-session")
def irr_last_session():
    s = read_session()
    paths = s.get("irr", {})
    paths.setdefault("data", s.get("coding", {}).get("data") or str(DEFAULT_DATA))
    return jsonify(paths)


@app.route("/api/irr/load", methods=["POST"])
def irr_load():
    body = request.get_json(force=True) or {}
    paths = {k: expand(body.get(k, "")) for k in ("data", "a", "b")}
    try:
        if not paths["data"] or not Path(paths["data"]).exists():
            raise ValueError(f"Data file not found: {paths['data'] or '(none given)'}")
        participants = parse_data(paths["data"])
        coders = []
        for k, label in (("a", "Coder 1"), ("b", "Coder 2")):
            if not paths[k] or not Path(paths[k]).exists():
                raise ValueError(f"{label}'s coding JSON not found: {paths[k] or '(none given)'}")
            doc = read_coding(paths[k])
            coders.append({"name": label, "file": Path(paths[k]).name, "path": paths[k],
                           **coding_view(participants, doc)})
    except (OSError, ValueError, csv.Error) as e:
        return jsonify({"error": str(e)}), 400
    irr_state["paths"] = paths
    write_session("irr", paths)
    return jsonify({
        "paths": paths, "questions": QUESTIONS, "times": TIMES, "orientations": ORIENTATIONS,
        "participants": participant_list(participants), "coders": coders,
    })


if __name__ == "__main__":
    app.run(debug=True, port=int(os.environ.get("PORT", 5004)))
