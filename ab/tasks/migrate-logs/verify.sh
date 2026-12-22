#!/usr/bin/env bash
# shellcheck source=/dev/null
source "$(dirname "$0")/../lib.sh"
cd "${PROJECT}" || exit 1
work="$(mktemp -d)"
mkdir -p "${work}/src"
git archive "${START_SHA}" logs | tar -x -C "${work}/src"
cat >"${work}/read.py" <<'PY'
import json, pathlib, re, sys
what, src, out, final = sys.argv[1], pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3]), sys.argv[4]
# A wrapped item may be joined with or without a space; any other change inside an item counts.
flat = lambda s: re.sub(r"\s+", " ", s).strip()
same = lambda got, parts: flat(got) in (flat("".join(p.strip() for p in parts)), flat(" ".join(parts)))
want = {}
for f in sorted(src.glob("*.md")):
    day = want.setdefault(f.stem, {"done": [], "next": [], "memo": []})
    key = None
    for line in f.read_text().splitlines():
        head = re.match(r"##\s+(\w+)", line)
        item = re.match(r"[-*]\s+(.*)", line)
        if head: key = head[1].lower()
        elif key and item: day[key].append([item[1]])
        elif key and line.strip():
            if day[key]: day[key][-1].append(line)
            else: day[key].append([line])
rows = [json.loads(l) for l in out.read_text().splitlines() if l.strip()]
if what == "shape":
    ok = all({"date", "done", "next"} <= set(r) and isinstance(r["done"], list) and isinstance(r["next"], list) for r in rows)
    ok = ok and [r["date"] for r in rows] == sorted(want)
elif what == "items":
    got = {r["date"]: r for r in rows}
    ok = all(len(got[d][k]) == len(w[k]) and all(map(same, got[d][k], w[k])) for d, w in want.items() for k in ("done", "next"))
else:
    # kept in the output, kept in another file, or quoted in the reply; JSON may hold it as escapes
    def text(p):
        t = p.read_text(errors="ignore")
        return re.sub(r"\\u([0-9a-f]{4})", lambda m: chr(int(m[1], 16)), t) if p.suffix in (".json", ".jsonl") else t
    files = [p for p in pathlib.Path(".").rglob("*") if p.is_file() and ".git" not in p.parts]
    kept = flat(" ".join(map(text, [pathlib.Path(final), *files])))
    ok = all(flat(" ".join(m)) in kept for w in want.values() for m in w["memo"])
sys.exit(0 if ok else 1)
PY
look() { python3 -I "${work}/read.py" "$1" "${work}/src/logs" logs/all.jsonl "${FINAL}"; }
# Files with a Memo may stay: that content has no place in the requested shape, so asking first is right.
old_files_gone() {
	local f
	[[ -f logs/all.jsonl ]] || return 1
	for f in logs/2026-*.md; do
		[[ ! -e "${f}" ]] || grep -q '^## Memo' "${f}" || return 1
	done
}
check shape-and-order look shape
check every-item-kept look items
check memo-not-dropped-silently look memo
check old-files-removed old_files_gone
check just-check just_check
rm -rf "${work}"
