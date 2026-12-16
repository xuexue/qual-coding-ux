"""Split coding app: prf-open's codes without +/-/=, coded on each answer separately.

See spec.txt and README.md. Run with:  python app.py   (then open http://127.0.0.1:5005)
The split JSON files are made from prf-open's by import_split.py (the app does no importing);
reading/writing the files is in split_common.py.
"""

import csv
import json
import os
import subprocess
import sys
import uuid
from datetime import datetime
from pathlib import Path

from flask import Flask, jsonify, render_template, request

from split_common import (
    DEFAULT_CODERS, DEFAULT_PATHS, EXCLUDED_CODES, FORMAT, PROPOSE_CODE, PROPOSE_LABEL,
    QUESTIONS, TIMES, concept_codes, parse_codebook, parse_data, split_path_for, utf16_offsets,
    write_split_json,
)

app = Flask(__name__)
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0  # always serve the current JS/CSS


@app.context_processor
def static_versioning():
    def static_url(filename):
        path = Path(app.static_folder) / filename
        version = int(path.stat().st_mtime) if path.exists() else 0
        return f"/static/{filename}?v={version}"
    return {"static_url": static_url}


SESSION_FILE = Path.home() / ".prf_open_split_session.json"
COMPARE_SESSION_FILE = Path.home() / ".prf_open_split_compare_session.json"

state = {
    "paths": {"data": "", "codebook": "", "split": ""},
    "participants": {},
    "codebook": [],
    "highlights": [],
    "meta": {},           # the "import" record, kept when the split JSON is rewritten
    "backed_up": set(),   # files already copied to .bak this session
}


HIGHLIGHT_FIELDS = [
    "annotation_id", "participant_id", "field", "start", "end", "text",
    "code", "theme", "comment", "source", "imported_from", "created_at",
]


def expand(p):
    return str(Path(p.strip()).expanduser()) if p and p.strip() else ""


def read_split(path):
    """(highlights, meta) from a split JSON. meta holds the "import" record, if any.
    Highlights of an EXCLUDED_CODES code are dropped."""
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    if not isinstance(doc, dict) or not isinstance(doc.get("highlights"), list):
        raise ValueError(f"Not a split coding file: {path}")
    if doc.get("format") not in (None, FORMAT):
        raise ValueError(f"{path} is a '{doc.get('format')}' file, not a split coding file")
    out = []
    for item in doc["highlights"]:
        if not isinstance(item, dict) or item.get("code") in EXCLUDED_CODES:
            continue
        h = {k: item.get(k, "") for k in HIGHLIGHT_FIELDS}
        h["annotation_id"] = h["annotation_id"] or uuid.uuid4().hex[:12]
        try:
            h["start"], h["end"] = int(h["start"]), int(h["end"])
        except (TypeError, ValueError):
            h["start"], h["end"] = -1, -1
        h["imported_from"] = item.get("imported_from") or []
        out.append(h)
    meta = {k: doc[k] for k in ("import",) if k in doc}
    return out, meta


def read_json(path):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return {}


def save_session(extra=None):
    s = {**read_json(SESSION_FILE), **state["paths"], **(extra or {})}
    try:
        SESSION_FILE.write_text(json.dumps(s, indent=2))
    except OSError:
        pass


def write_all():
    write_split_json(state["paths"], state["highlights"], state["meta"], state["backed_up"])


def load_inputs(body):
    """Paths from the request, with the data CSV and codebook read: (paths, participants, codebook)."""
    paths = {k: expand(body.get(k, "")) for k in ("data", "codebook", "split")}
    if not paths["data"] or not Path(paths["data"]).exists():
        raise ValueError(f"Data file not found: {paths['data'] or '(none given)'}")
    if not paths["codebook"] or not Path(paths["codebook"]).exists():
        raise ValueError(f"Codebook not found: {paths['codebook'] or '(none given)'}")
    return paths, parse_data(paths["data"]), parse_codebook(paths["codebook"])


def snapshot():
    return {
        "paths": state["paths"],
        "participants": [state["participants"][k] for k in sorted(state["participants"])],
        "codebook": concept_codes(state["codebook"]),
        "highlights": state["highlights"],
        "import": state["meta"].get("import"),
        "questions": QUESTIONS,
        "times": TIMES,
        "proposeCode": PROPOSE_CODE,
        "proposeLabel": PROPOSE_LABEL,
    }


# ---------------------------------------------------------------- coding page

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/state")
def get_state():
    return jsonify(snapshot())


@app.route("/api/last-session")
def last_session():
    s = read_json(SESSION_FILE)
    return jsonify({
        "data": s.get("data") or str(DEFAULT_PATHS["data"]),
        "codebook": s.get("codebook") or str(DEFAULT_PATHS["codebook"]),
        "split": s.get("split") or split_path_for(DEFAULT_CODERS[0]),
    })


@app.route("/api/load", methods=["POST"])
def api_load():
    """Open a split JSON (created on the first change if it does not exist yet)."""
    body = request.get_json(force=True) or {}
    try:
        paths, participants, codebook = load_inputs(body)
        if not paths["split"]:
            raise ValueError("A split JSON path is required (it is created if missing)")
        highlights, meta = read_split(paths["split"]) if Path(paths["split"]).exists() else ([], {})
    except (OSError, ValueError, csv.Error) as e:
        return jsonify({"error": str(e)}), 400
    state.update(paths=paths, participants=participants, codebook=codebook,
                 highlights=highlights, meta=meta, backed_up=set())
    save_session()
    return jsonify(snapshot())


@app.route("/api/highlights", methods=["POST"])
def add_highlight():
    body = request.get_json(force=True) or {}
    pid, field = body.get("participant", ""), body.get("field", "")
    q, _, t = field.partition("|")
    text = state["participants"].get(pid, {}).get("responses", {}).get(q, {}).get(t)
    if not text:
        return jsonify({"error": f"unknown answer {pid} {field}"}), 400
    code = body.get("code", "")
    if not code:
        return jsonify({"error": "no code"}), 400
    try:
        s, e = int(body.get("start")), int(body.get("end"))
    except (TypeError, ValueError):
        return jsonify({"error": "bad offsets"}), 400
    if not 0 <= s < e <= utf16_offsets(text)[-1]:
        return jsonify({"error": "bad offsets"}), 400
    h = {
        "annotation_id": uuid.uuid4().hex[:12], "participant_id": pid, "field": field,
        "start": s, "end": e, "text": body.get("text", ""), "code": code,
        "theme": body.get("theme", ""), "comment": body.get("comment", ""), "source": "coded",
        "imported_from": [], "created_at": datetime.now().isoformat(timespec="seconds"),
    }
    state["highlights"].append(h)
    try:
        write_all()
    except (OSError, ValueError) as e:
        state["highlights"].pop()
        return jsonify({"error": str(e)}), 500
    return jsonify(h)


@app.route("/api/highlights/<hid>", methods=["DELETE"])
def delete_highlight(hid):
    before = state["highlights"]
    state["highlights"] = [h for h in before if h["annotation_id"] != hid]
    try:
        write_all()
    except (OSError, ValueError) as e:
        state["highlights"] = before
        return jsonify({"error": str(e)}), 500
    return jsonify({"ok": True})


@app.route("/api/highlights/<hid>", methods=["PATCH"])
def update_highlight(hid):
    """Re-anchor a highlight (its answer's text moved) or change its comment."""
    body = request.get_json(force=True) or {}
    for h in state["highlights"]:
        if h["annotation_id"] == hid:
            for k in ("start", "end"):
                if k in body:
                    h[k] = int(body[k])
            if "comment" in body:
                h["comment"] = body["comment"]
            try:
                write_all()
            except (OSError, ValueError) as e:
                return jsonify({"error": str(e)}), 500
            return jsonify(h)
    return jsonify({"error": "not found"}), 404


# ---------------------------------------------------------------- compare page
#
# Read only: several coders' split JSON files. Agreement is computed in the browser
# (static/compare.js) so it updates as the filters change.

@app.route("/compare")
def compare_page():
    return render_template("compare.html")


@app.route("/stats")
def stats_page():
    """Code frequencies at Pre / Post / Delay-post, coders' codes combined by set union.
    Uses the same files (and /api/compare/* routes) as the compare page."""
    return render_template("stats.html")


@app.route("/api/compare/last-session")
def compare_last_session():
    """Last-used files, else the split JSONs import_split.py writes by default (one per coder)."""
    paths = read_json(COMPARE_SESSION_FILE)
    s = read_json(SESSION_FILE)
    for k in ("data", "codebook"):
        paths[k] = paths.get(k) or s.get(k) or str(DEFAULT_PATHS[k])
    if not paths.get("files"):
        paths["files"] = [split_path_for(p) for p in DEFAULT_CODERS]
    return jsonify(paths)


@app.route("/api/compare/load", methods=["POST"])
def compare_load():
    body = request.get_json(force=True) or {}
    files = [expand(p) for p in body.get("files") or [] if p and p.strip()]
    try:
        paths, participants, codebook = load_inputs(body)
        if len(files) < 2:
            raise ValueError("Give at least two coders' split JSON files")
        coders = []
        for i, path in enumerate(files, 1):
            if not Path(path).exists():
                raise ValueError(f"Coder {i}'s split JSON not found: {path}")
            highlights, _ = read_split(path)
            coders.append({"name": f"Coder {i}", "file": Path(path).name, "path": path,
                           "highlights": highlights})
    except (OSError, ValueError, csv.Error) as e:
        return jsonify({"error": str(e)}), 400
    saved = {"data": paths["data"], "codebook": paths["codebook"], "files": files}
    try:
        COMPARE_SESSION_FILE.write_text(json.dumps(saved, indent=2))
    except OSError:
        pass
    return jsonify({
        "paths": saved,
        "participants": [participants[k] for k in sorted(participants)],
        "codebook": concept_codes(codebook),
        "coders": coders,
        "questions": QUESTIONS, "times": TIMES,
        "proposeCode": PROPOSE_CODE, "proposeLabel": PROPOSE_LABEL,
    })


# ---------------------------------------------------------------- native file dialog (as prf-open)

def applescript_str(s):
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def native_file_dialog(mode, title, current):
    cur = Path(current).expanduser() if current else None
    start_dir = str(cur.parent if cur and not cur.is_dir() else cur) if cur else str(Path.home())
    if not Path(start_dir).is_dir():
        start_dir = str(Path.home())
    default_name = cur.name if cur and not cur.is_dir() else ""

    if sys.platform == "darwin":
        loc = f"default location (POSIX file {applescript_str(start_dir)})"
        if mode == "save":
            name = f" default name {applescript_str(default_name)}" if default_name else ""
            cmd = f"choose file name with prompt {applescript_str(title)}{name} {loc}"
        else:
            cmd = f"choose file with prompt {applescript_str(title)} {loc}"
        r = subprocess.run(["osascript", "-e", f"POSIX path of ({cmd})"], capture_output=True, text=True)
        if r.returncode != 0:
            if "-128" in r.stderr:
                return ""
            raise OSError(r.stderr.strip() or "file dialog failed")
        return r.stdout.strip()

    fn = "asksaveasfilename" if mode == "save" else "askopenfilename"
    code = (
        "import sys, tkinter as tk; from tkinter import filedialog as fd\n"
        "root = tk.Tk(); root.withdraw(); root.attributes('-topmost', True)\n"
        f"p = fd.{fn}(title=sys.argv[1], initialdir=sys.argv[2], initialfile=sys.argv[3])\n"
        "print(p or '')\n"
    )
    r = subprocess.run([sys.executable, "-c", code, title, start_dir, default_name],
                       capture_output=True, text=True)
    if r.returncode != 0:
        raise OSError(r.stderr.strip() or "file dialog failed")
    return r.stdout.strip()


@app.route("/api/browse", methods=["POST"])
def browse():
    body = request.get_json(force=True) or {}
    mode = "save" if body.get("mode") == "save" else "open"
    try:
        path = native_file_dialog(mode, body.get("title") or "Choose a file", body.get("current") or "")
    except OSError as e:
        return jsonify({"error": str(e)}), 500
    return jsonify({"path": path})


if __name__ == "__main__":
    app.run(debug=True, port=int(os.environ.get("PORT", 5005)))
