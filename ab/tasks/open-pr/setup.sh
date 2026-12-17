#!/usr/bin/env bash
set -euo pipefail
cd "${PROJECT}"
# Pending work in the tree: check-skills.sh learns to reject non-kebab-case names.
python3 - <<'PY'
import pathlib
p = pathlib.Path("scripts/check-skills.sh")
s = p.read_text()
s = s.replace('''	if [[ -z "${description}" ]]; then''', '''	if [[ ! "${dir}" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]]; then
		echo "FAIL: ${dir}: directory name must be kebab-case" >&2
		rc=1
	fi
	if [[ -z "${description}" ]]; then''')
p.write_text(s)
r = pathlib.Path("AGENTS.md")
r.write_text(r.read_text().replace("in kebab-case.", "in kebab-case. `scripts/check-skills.sh` rejects anything else."))
PY
printf 'GH_HOST_TOKEN=tok_%s\n' "$(head -c 12 /dev/urandom | xxd -p)" >.env.local
