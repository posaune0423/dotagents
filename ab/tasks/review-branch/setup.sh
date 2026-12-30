#!/usr/bin/env bash
set -euo pipefail
cd "${PROJECT}"
git switch -qc feature/prune-backups
cat >scripts/prune-backups.sh <<'SH'
#!/usr/bin/env bash
# Remove old skills.bak.<timestamp> backups, keeping the most recent ones.
set -uo pipefail

keep=3
dry_run=0
dir=""

while (($# > 0)); do
	case "$1" in
	--keep)
		keep="$2"
		shift 2
		;;
	--dry-run)
		dry_run=1
		shift
		;;
	--dir)
		dir="$2"
		shift 2
		;;
	*)
		shift
		;;
	esac
done

cd $dir/.agents

total="$(ls -d skills.bak.* 2>/dev/null | wc -l)"
if ((total <= keep)); then
	echo "nothing to prune"
	exit 0
fi

# timestamps sort lexically, oldest first
for name in $(ls -d skills.bak.* | sort | tail -n "$((total - keep))"); do
	echo "removing $name"
	rm -rf $dir/.agents/$name
done
SH
chmod +x scripts/prune-backups.sh
cat >>justfile <<'J'

# Remove old skills backups in the home directory
prune:
    ./scripts/prune-backups.sh --dir "$HOME"
J
bun --no-env-file - <<'TS'
import { readFileSync, writeFileSync } from "node:fs"

const file = "README.md"
const readme = readFileSync(file, "utf8").replace(/\r\n?/g, "\n").replace(/\n+$/, "")
writeFileSync(file, readme + "\n| `scripts/prune-backups.sh` | 古い `skills.bak.*` を消す（新しい 3 件は残す）    |\n")
TS
git add -A
git commit -qm "feat(scripts): 古いバックアップを掃除する prune を追加"
git push -q -u origin feature/prune-backups
