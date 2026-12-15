"use strict";
// Consistency checks on +/-/= codes (spec.txt, CHECKING +/-/=), shared by the coding app
// and the analysis / quant pages. Rules, per participant, coder and question
// (goodatml and discipline are checked separately):
//
//   Conflicts
//   - two modifiers: the same code with more than one of +, −, = in one transition;
//   - not before: −X or =X in →delay-post, but X not coded in pre→post at all;
//   - return-to-pre: return-to-pre in →delay-post, and +X in pre→post, but +X or =X in →delay-post.
//   Auto-added −
//   - +X or =X in pre→post and no X at all in →delay-post (only if there is a delay-post answer
//     to that question, or return-to-pre was coded) means X went away: −X in →delay-post.
//   Not in the codebook (unknownCodes)
//   - any applied code whose name is no longer in the codebook.

const RETURN_TO_PRE = "return-to-pre";
const CHECK_MODS = ["+", "-", "="];
// Source of an auto-added −X saved into a coder's highlights file (no text was highlighted).
const AUTO_SOURCE = "auto";

const mLabel = (m) => (m === "-" ? "−" : m);

/**
 * apps: one coder's applications for one participant ({transition, code, modifier, theme}).
 * hasDelay(question): whether the participant answered that question at delay-post.
 * isPattern(code): pattern codes (and proposals) have no modifier and are not checked.
 *
 * Returns {conflicts: [{question, transition, code, kind, message}],
 *          inferred:  [{question, transition, code, theme, reason}]}.
 */
function checkParticipant(apps, questions, hasDelay, isPattern) {
  const conflicts = [], inferred = [];
  for (const q of questions) {
    const pp = new Map(), pd = new Map(), theme = new Map();  // code -> Set(modifier)
    let rtp = false;
    for (const a of apps) {
      const tr = a.transition || "";
      if (!tr.startsWith(q + "_")) continue;
      if (a.code === RETURN_TO_PRE && tr.endsWith("_pd")) rtp = true;
      if (!CHECK_MODS.includes(a.modifier) || isPattern(a.code)) continue;
      const m = tr.endsWith("_pd") ? pd : pp;
      if (!m.has(a.code)) m.set(a.code, new Set());
      m.get(a.code).add(a.modifier);
      if (!theme.has(a.code)) theme.set(a.code, a.theme || "");
    }
    const list = (mods, code) => CHECK_MODS.filter((m) => mods.has(m)).map((m) => mLabel(m) + code).join(" and ");
    for (const [k, m] of [["pp", pp], ["pd", pd]]) {
      for (const [code, mods] of m) {
        if (mods.size > 1) {
          conflicts.push({ question: q, transition: `${q}_${k}`, code, kind: "two-modifiers",
            message: `${list(mods, code)} in the same transition` });
        }
      }
    }
    for (const [code, mods] of pd) {
      if ((mods.has("-") || mods.has("=")) && !pp.has(code)) {
        conflicts.push({ question: q, transition: `${q}_pd`, code, kind: "not-before",
          message: `${list(new Set([...mods].filter((x) => x !== "+")), code)} in →delay-post, but ${code} not coded in pre→post` });
      }
    }
    if (rtp) {
      for (const [code, mods] of pp) {
        const later = pd.get(code);
        if (mods.has("+") && later && (later.has("+") || later.has("="))) {
          conflicts.push({ question: q, transition: `${q}_pd`, code, kind: "return-to-pre",
            message: `return-to-pre and +${code} in pre→post, but ${list(new Set([...later].filter((x) => x !== "-")), code)} in →delay-post` });
        }
      }
    }
    if (hasDelay(q) || rtp) {
      for (const [code, mods] of pp) {
        if (pd.has(code) || !(mods.has("+") || mods.has("="))) continue;
        const was = ["+", "="].filter((m) => mods.has(m)).join("/");
        inferred.push({ question: q, transition: `${q}_pd`, code, theme: theme.get(code),
          reason: `${was}${code} in pre→post, no ${code} in →delay-post` + (rtp ? " (return-to-pre)" : "") });
      }
    }
  }
  return { conflicts, inferred };
}

/**
 * Codes one coder applied to one participant that are not in the codebook (proposals aside),
 * once per transition and full code. merges: CODE_MERGES (old name -> new name), named in the
 * message when the code has one.
 * Returns [{transition, code, full_code, message}].
 */
function unknownCodes(apps, codebook, proposeCode, merges = {}) {
  const known = new Set(codebook.map((c) => c.code));
  const out = new Map();
  for (const a of apps) {
    if (a.code === proposeCode || known.has(a.code) || !a.transition) continue;
    const key = `${a.transition} ${a.full_code}`;
    if (out.has(key)) continue;
    const label = a.full_code.replace(/^-/, "−");
    out.set(key, { transition: a.transition, code: a.code, full_code: a.full_code,
      message: `${label} is not in the codebook` + (merges[a.code] ? ` (merged into ${merges[a.code]})` : "") });
  }
  return [...out.values()];
}

/** isPattern(code) from a codebook ([{code, kind}]). */
function patternTester(codebook) {
  const pattern = new Set(codebook.filter((c) => c.kind === "pattern").map((c) => c.code));
  const concept = new Set(codebook.filter((c) => c.kind !== "pattern").map((c) => c.code));
  return (code) => code === RETURN_TO_PRE || (pattern.has(code) && !concept.has(code));
}

/** Whether participant p answered question q at delay-post. */
function answeredDelay(p, q) {
  return ((p.responses[q] || {})["3-DelayPost"] || "").trim() !== "";
}

/** Group annotations by participant id. */
function byParticipant(anns) {
  const out = new Map();
  for (const a of anns) {
    if (!out.has(a.participant_id)) out.set(a.participant_id, []);
    out.get(a.participant_id).push(a);
  }
  return out;
}

/** The body of an auto-added −X (for POST /api/annotations, or shown on the analysis pages). */
function autoMinusBody(inf) {
  return {
    code: inf.code, theme: inf.theme || "", modifier: "-", transition: inf.transition,
    source: AUTO_SOURCE, field: "", start: -1, end: -1, text: "",
    comment: `auto-added: ${inf.reason}`,
  };
}
