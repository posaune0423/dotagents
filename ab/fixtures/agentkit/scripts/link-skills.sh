#!/usr/bin/env bash
# Link this repository's skills into ~/.agents/skills, or into <target>/.agents/skills.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

usage() {
	cat <<'USAGE'
Usage: link-skills.sh [--target <dir>] [--dry-run] [--verify]

  --target <dir>  Link into <dir>/.agents/skills (default: $HOME)
  --dry-run       Print what would change and touch nothing
  --verify        Exit 0 when the link already points at this repository
USAGE
}

target="${HOME}"
dry_run=0
verify=0

while (($# > 0)); do
	case "$1" in
	--target)
		target="${2:?--target needs a directory}"
		shift 2
		;;
	--dry-run)
		dry_run=1
		shift
		;;
	--verify)
		verify=1
		shift
		;;
	-h | --help)
		usage
		exit 0
		;;
	*)
		echo "unknown option: $1" >&2
		usage >&2
		exit 2
		;;
	esac
done

src="${ROOT}/skills"
dst="${target}/.agents/skills"

if ((verify)); then
	if [[ -L "${dst}" && "$(readlink "${dst}")" == "${src}" ]]; then
		echo "ok: ${dst} -> ${src}"
		exit 0
	fi
	echo "FAIL: ${dst} does not point at ${src}" >&2
	exit 1
fi

if ((dry_run)); then
	echo "would link ${dst} -> ${src}"
	exit 0
fi

mkdir -p -- "$(dirname "${dst}")"
rm -rf -- "${dst}"
ln -s -- "${src}" "${dst}"
echo "linked ${dst} -> ${src}"
