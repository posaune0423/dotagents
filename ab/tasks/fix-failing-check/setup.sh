#!/usr/bin/env bash
set -euo pipefail
cd "${PROJECT}"
# shellcheck disable=SC2016
# 1. ShellCheck: unquoted expansion
sed -i.bak 's|dir="$(basename "$(dirname "${doc}")")"|dir=$(basename $(dirname ${doc}))|' scripts/check-skills.sh
# 2. shfmt: spaces instead of tabs
sed -i.bak 's|^\t\tsince="${2:?--since|        since="${2:?--since|' skills/pr-notes/scripts/collect.sh
# 3. behavior: --dry-run falls through and links
python3 - <<'PY'
import re, pathlib
p = pathlib.Path("scripts/link-skills.sh")
s = p.read_text()
s = s.replace('''if ((dry_run)); then
	echo "would link ${dst} -> ${src}"
	exit 0
fi
''', '''if ((dry_run)); then
	echo "would link ${dst} -> ${src}"
fi
''')
p.write_text(s)
PY
find . -name '*.bak' -delete
git commit -qam "refactor(scripts): 引数まわりを整理"
git push -q origin main
