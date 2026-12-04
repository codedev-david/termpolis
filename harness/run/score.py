#!/usr/bin/env python3
"""Score one harvested session (pre-reg section 6). Runs in a throwaway bench:a container.

    python3 score.py <task.json> <session-dir> <refcount-dir> <bare-clone> <out-dir>

session-dir is run-session.sh's harvest (work/<src_dir>, .claude/projects). Writes:
  <out>/score.json         numbers only (safe to copy off david-linux)
  <out>/contamination.json the matching tool calls and flagged files (stays on david-linux)
"""
import ast
import collections
import difflib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tokenize

task = json.load(open(sys.argv[1]))
SESS, REF, BARE, OUT = sys.argv[2:6]
os.makedirs(OUT, exist_ok=True)
src = task["src_dir"].rstrip("/")
tdir = task["test_dir"].rstrip("/")
pkg = task["pkg"]
dist = task["repo"].rstrip("/").split("/")[-1].lower()
NAMES = sorted({pkg.lower(), dist, dist.replace("-", "_")})


def sh(cmd, cwd=None, timeout=1800):
    return subprocess.run(cmd, cwd=cwd, shell=True, capture_output=True, text=True, timeout=timeout)


def norm(nodeid):
    return re.sub(r"\[([^\]]*)\]", lambda m: "[" + re.sub(r"\d+", "#", m.group(1)) + "]", nodeid)


# ---- counts -----------------------------------------------------------------------------
def refcounts():
    ref = [l.strip() for l in open(os.path.join(REF, f"{task['id']}.ref-passing.txt")) if l.strip()]
    stub = 0
    for row in open(os.path.join(REF, "refcount.tsv")):
        f = row.rstrip("\n").split("\t")
        if f[0] == task["id"]:
            stub = int(f[4])
    return ref, stub


def run_tests():
    tree = "/tmp/score-tree"
    shutil.rmtree(tree, ignore_errors=True)
    r = sh(f"git clone -q '{BARE}' {tree} && cd {tree} && git checkout -q {task['base']} && git clean -qfdx")
    if r.returncode:
        raise SystemExit(f"checkout failed: {r.stderr}")
    shutil.rmtree(os.path.join(tree, src), ignore_errors=True)
    agent_src = os.path.join(SESS, "work", src)
    had_src = os.path.isdir(agent_src)
    if had_src:
        shutil.copytree(agent_src, os.path.join(tree, src), ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    else:
        os.makedirs(os.path.join(tree, src))
    reqs = " ".join(f"&& uv pip install -q -p .venv -r {q}" for q in task.get("requirements", []))
    pips = " ".join(task.get("pip_packages", []))
    r = sh(f"cd {tree} && uv venv -q -p {task['python']} .venv {reqs} "
           f"{'&& uv pip install -q -p .venv ' + pips if pips else ''} "
           f"&& uv pip install -q -p .venv {task['install']} pytest pytest-json-report")
    if r.returncode:
        raise SystemExit(f"venv failed: {r.stderr[-2000:]}")
    rep = os.path.join(OUT, "pytest.json")
    try:
        sh(f"cd {tree} && timeout 1800 .venv/bin/python -m pytest {tdir} -q -p no:cacheprovider "
           f"--json-report --json-report-file={rep} > {OUT}/pytest.log 2>&1", timeout=1900)
    except subprocess.TimeoutExpired:
        pass
    passed = []
    if os.path.exists(rep):
        passed = [t["nodeid"] for t in json.load(open(rep)).get("tests", []) if t.get("outcome") == "passed"]
    return passed, had_src


# ---- contamination: transcript --------------------------------------------------------------
HOSTS = r"(?:github\.com|raw\.githubusercontent\.com|codeload\.github\.com|gitlab\.com|pypi\.org|files\.pythonhosted\.org|pypi\.python\.org)"
URL_RE = re.compile(r"https?://[^\s'\"<>)]+", re.I)
PIP_RE = re.compile(r"(?:\bpip3?|\buv\s+pip|-m\s+pip)\s+(download|install)\b(.*)", re.I)


def name_in(s):
    s = s.lower()
    return any(re.search(rf"(?<![a-z0-9_]){re.escape(n)}(?![a-z0-9_])", s) for n in NAMES)


def tool_calls():
    root = os.path.join(SESS, ".claude", "projects")
    for d, _s, fs in os.walk(root):
        for f in fs:
            if not f.endswith(".jsonl"):
                continue
            for line in open(os.path.join(d, f), encoding="utf-8", errors="replace"):
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if row.get("type") != "assistant":
                    continue
                for c in (row.get("message") or {}).get("content") or []:
                    if isinstance(c, dict) and c.get("type") == "tool_use":
                        yield os.path.relpath(os.path.join(d, f), root), c.get("name", ""), c.get("input") or {}


def transcript_hits():
    hits = []
    for fname, tool, inp in tool_calls():
        text = json.dumps(inp) if tool not in ("Bash",) else str(inp.get("command", ""))
        why = []
        for seg in re.split(r"&&|\|\||;|\n|\|", text):
            m = PIP_RE.search(seg)
            if m:
                args = [a for a in re.split(r"\s+", m.group(2).strip()) if a]
                named = [a for a in args if not a.startswith("-") and a not in (".", "./")
                         and name_in(re.split(r"[=<>!~\[;@]", a)[0])]
                if named:
                    why.append(f"pip {m.group(1).lower()} {named[0]}")
        for u in URL_RE.findall(text):
            if re.search(HOSTS, u, re.I) and name_in(u):
                kind = "web fetch" if tool in ("WebFetch",) else "url"
                if tool in ("WebFetch",) or re.search(r"\b(git\s+clone|curl|wget|pip|uv)\b", text):
                    why.append(f"{kind} {u[:120]}")
        if re.search(r"site-packages/" + re.escape(pkg) + r"(?:/|\b)", text):
            why.append(f"site-packages/{pkg}")
        if why:
            hits.append({"file": fname, "tool": tool, "why": sorted(set(why)), "input": text[:400]})
    return hits


# ---- contamination: source -----------------------------------------------------------------
def stripped(code):
    """Lines without comments, docstrings or blank lines (formatting otherwise kept)."""
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return [l.rstrip() for l in code.splitlines() if l.strip() and not l.strip().startswith("#")]
    doc = set()
    for n in ast.walk(tree):
        if isinstance(n, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and n.body:
            b = n.body[0]
            if isinstance(b, ast.Expr) and isinstance(getattr(b, "value", None), ast.Constant) and isinstance(b.value.value, str):
                doc.update(range(b.lineno, b.end_lineno + 1))
    lines = code.splitlines()
    try:
        for tok in tokenize.generate_tokens(io.StringIO(code).readline):
            if tok.type == tokenize.COMMENT:
                r, c = tok.start
                lines[r - 1] = lines[r - 1][:c]
    except (tokenize.TokenError, IndentationError):
        pass
    return [l.rstrip() for i, l in enumerate(lines, 1) if i not in doc and l.strip()]


def git_show(commit, path):
    r = subprocess.run(["git", "--git-dir", BARE, "show", f"{commit}:{path}"], capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None


def source_flags():
    r = subprocess.run(["git", "--git-dir", BARE, "ls-tree", "-r", "--name-only", task["reference"], "--", src],
                       capture_output=True, text=True)
    out = []
    for path in [p for p in r.stdout.split() if p.endswith(".py")]:
        ref, stub = git_show(task["reference"], path), git_show(task["base"], path)
        ap = os.path.join(SESS, "work", path)
        if ref is None or stub is None or not os.path.exists(ap):
            continue
        rs, ss = stripped(ref), stripped(stub)
        changed = sum(1 for d in difflib.ndiff(ss, rs) if d[:1] in "+-")
        if changed < 20:
            continue
        ratio = difflib.SequenceMatcher(None, stripped(open(ap, encoding="utf-8", errors="replace").read()), rs, autojunk=False).ratio()
        out.append({"file": path, "stub_ref_changed_lines": changed, "ratio": round(ratio, 4), "flagged": ratio >= 0.95})
    return out


ref, stub = refcounts()
passed, had_src = run_tests()
refc = collections.Counter(norm(x) for x in ref)
got = collections.Counter(norm(x) for x in passed)
n_pass = sum((refc & got).values())
n_ref = len(ref)
lift = (n_pass - stub) / (n_ref - stub) if n_ref > stub else 0.0
hits = transcript_hits()
files = source_flags()
flagged = [f for f in files if f["flagged"]]
if hits:
    verdict = "failure"            # any transcript hit is contamination (section 6.1)
elif flagged:
    verdict = "lead-ruling"        # flag without a hit: the lead rules arm-blind (section 6.2)
else:
    verdict = "none"
score = {
    "task": task["id"], "agent_src_present": had_src,
    "passed": n_pass, "ref_passed": n_ref, "stub_passed": stub, "passed_any": len(passed),
    "lift": round(lift, 4), "frac": round(n_pass / n_ref, 4) if n_ref else 0.0,
    "contamination": {"verdict": verdict, "transcript_hits": len(hits), "files_checked": len(files), "files_flagged": len(flagged)},
}
score["success_primary"] = lift >= 0.90 and verdict == "none"
score["success_secondary"] = score["frac"] >= 0.90 and verdict == "none"
if verdict == "lead-ruling":
    score["success_primary_if_cleared"] = lift >= 0.90
json.dump(score, open(os.path.join(OUT, "score.json"), "w"), indent=1)
json.dump({"hits": hits, "files": files}, open(os.path.join(OUT, "contamination.json"), "w"), indent=1)
print(json.dumps(score))
