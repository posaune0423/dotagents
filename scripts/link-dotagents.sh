#!/usr/bin/env bash
set -euo pipefail

usage() {
	cat <<'EOF'
link-dotagents.sh --home [--all] [--tool-links] [--verify]

Create symlinks from this repo (SSoT) into:
  - ~/.agents (global agent config)
  - optionally the managed entries under ~/.codex, ~/.claude, and ~/.gemini,
    including Antigravity skills under ~/.gemini/config/skills

Options:
  --home           Link repo skills into ~/.agents/skills
  --all            Also link commands and rules into ~/.agents (use with --home)
  --tool-links     Link managed instructions, agent definitions, hooks, and Antigravity skills
  --tool-configs   Deprecated alias for --tool-links
  --verify         Check that every link above exists and resolves into the MAIN
                   dotagents checkout. Verification itself writes nothing; combining
                   it with the flags above links first, then verifies. Exits non-zero
                   on drift.
  -h, --help       Show this help

At least one of --home, --tool-links, or --verify is required.

Note: subagent definitions are NOT shared via ~/.agents. Claude Code reads Markdown
(claude/agents/*.md) and Codex reads TOML (codex/agents/*.toml), so each tool gets
its own symlink. Machine-local ~/.codex/config.toml and ~/.claude/settings.json are
never replaced.

Behavior:
  - If destination exists and is not a symlink, it is moved aside as a timestamped backup.
  - Existing symlinks are replaced as needed.
  - Orca skills are linked when their sources are installed in the main checkout.
    Verification also checks existing Orca skill symlinks after their sources are removed.
EOF
}

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"

main_checkout_root() {
	local common
	if [[ -n "$(git -C "${REPO_ROOT}" rev-parse --show-superproject-working-tree 2>/dev/null)" ]]; then
		echo "ERROR: This checkout is a submodule. Run from the standalone main dotagents checkout (e.g. ~/ghq/github.com/posaune0423/dotagents)." >&2
		return 1
	fi
	if common="$(git -C "${REPO_ROOT}" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"; then
		dirname -- "${common}"
	else
		printf '%s\n' "${REPO_ROOT}"
	fi
}

DO_HOME=false
HOME_ALL=false
DO_TOOL_LINKS=false
DO_VERIFY=false

while [[ $# -gt 0 ]]; do
	case "$1" in
	--home)
		DO_HOME=true
		shift
		;;
	--all)
		HOME_ALL=true
		shift
		;;
	--tool-links)
		DO_TOOL_LINKS=true
		shift
		;;
	--tool-configs)
		echo "WARN: --tool-configs is deprecated; use --tool-links" >&2
		DO_TOOL_LINKS=true
		shift
		;;
	--verify)
		DO_VERIFY=true
		shift
		;;
	-h | --help)
		usage
		exit 0
		;;
	*)
		echo "Unknown argument: $1" >&2
		usage >&2
		exit 2
		;;
	esac
done

SOURCE_ROOT="$(main_checkout_root)"
ANTIGRAVITY_SKILLS_DIR="${HOME}/.gemini/config/skills"
antigravity_skills=(browser-workflow browser-account-check playwright-cli playwright-test)
antigravity_verify_skills=("${antigravity_skills[@]}")
for skill in orca-cli orca-computer-use orca-per-workspace-env orchestration; do
	if [[ -d "${SOURCE_ROOT}/skills/${skill}" ]]; then
		antigravity_skills+=("${skill}")
	elif [[ ! -L "${ANTIGRAVITY_SKILLS_DIR}/${skill}" ]]; then
		continue
	fi
	antigravity_verify_skills+=("${skill}")
done

timestamp() { date +"%Y%m%d-%H%M%S"; }

ensure_parent_dir() {
	local path="$1"
	mkdir -p "$(dirname -- "${path}")"
}

relative_link_target() {
	local src="$1"
	local dst="$2"
	local parent prefix=""
	parent="$(cd -P -- "$(dirname -- "${dst}")" && pwd)" || return 1
	parent="${parent%/}"
	while [[ "${src}" != "${parent}/"* ]]; do
		parent="${parent%/*}"
		prefix+="../"
	done
	printf '%s%s\n' "${prefix}" "${src#"${parent}/"}"
}

safe_link() {
	local src="$1"
	local dst="$2"
	local target="${src}"

	if [[ ! -e "${src}" ]]; then
		echo "ERROR: source missing: ${src}" >&2
		exit 1
	fi

	ensure_parent_dir "${dst}"
	if [[ "${3:-}" == "--relative" ]]; then
		target="$(relative_link_target "${src}" "${dst}")"
		if [[ -L "${dst}" && "$(readlink -- "${dst}")" == "${target}" ]]; then
			return
		fi
	fi

	if [[ -L "${dst}" ]]; then
		rm -f -- "${dst}"
	elif [[ -e "${dst}" ]]; then
		local backup
		backup="${dst}.bak.$(timestamp)"
		mv -- "${dst}" "${backup}"
		echo "Moved existing path to backup: ${backup}"
	fi

	ln -s -- "${target}" "${dst}"
	echo "Linked: ${dst} -> ${target}"
}

link_home() {
	local base="${HOME}/.agents"
	mkdir -p "${base}"

	safe_link "${SOURCE_ROOT}/skills" "${base}/skills"
	if [[ "${HOME_ALL}" == "true" ]]; then
		safe_link "${SOURCE_ROOT}/commands" "${base}/commands"
		safe_link "${SOURCE_ROOT}/rules" "${base}/rules"
	fi
}

did_something=false

if [[ "${DO_HOME}" == "true" ]]; then
	link_home
	did_something=true
fi

link_tool_entries() {
	local codex_agents_md_src="${SOURCE_ROOT}/codex/AGENTS.md"
	local codex_agents_src="${SOURCE_ROOT}/codex/agents"
	local codex_hooks_src="${SOURCE_ROOT}/codex/hooks"
	local codex_hooks_json_src="${SOURCE_ROOT}/codex/hooks.json"
	local claude_md_src="${SOURCE_ROOT}/claude/CLAUDE.md"
	local claude_agents_src="${SOURCE_ROOT}/claude/agents"
	local claude_hooks_src="${SOURCE_ROOT}/claude/hooks"
	local gemini_md_src="${SOURCE_ROOT}/gemini/GEMINI.md"
	local src skill

	if [[ "${ANTIGRAVITY_SKILLS_DIR}" -ef "${SOURCE_ROOT}/skills" ]]; then
		echo "ERROR: Antigravity skills directory points at the source catalog: ${ANTIGRAVITY_SKILLS_DIR}" >&2
		return 1
	fi

	for src in \
		"${codex_agents_md_src}" \
		"${codex_agents_src}" \
		"${codex_hooks_src}" \
		"${codex_hooks_json_src}" \
		"${claude_md_src}" \
		"${claude_agents_src}" \
		"${claude_hooks_src}" \
		"${gemini_md_src}"; do
		if [[ ! -e "${src}" ]]; then
			echo "ERROR: expected source missing: ${src}" >&2
			exit 1
		fi
	done

	mkdir -p -- "${HOME}/.codex" "${HOME}/.claude" "${HOME}/.gemini"
	safe_link "${codex_agents_md_src}" "${HOME}/.codex/AGENTS.md"
	safe_link "${codex_agents_src}" "${HOME}/.codex/agents"
	safe_link "${codex_hooks_src}" "${HOME}/.codex/hooks"
	safe_link "${codex_hooks_json_src}" "${HOME}/.codex/hooks.json"
	safe_link "${claude_md_src}" "${HOME}/.claude/CLAUDE.md"
	safe_link "${claude_agents_src}" "${HOME}/.claude/agents"
	safe_link "${claude_hooks_src}" "${HOME}/.claude/hooks"
	safe_link "${gemini_md_src}" "${HOME}/.gemini/GEMINI.md"
	for skill in "${antigravity_skills[@]}"; do
		safe_link "${SOURCE_ROOT}/skills/${skill}" "${ANTIGRAVITY_SKILLS_DIR}/${skill}" --relative
	done
}

if [[ "${DO_TOOL_LINKS}" == "true" ]]; then
	link_tool_entries
	did_something=true
fi

# Resolve a symlink one level, without readlink -f (unreliable on BSD/macOS).
resolve_link() {
	local dst="$1"
	local target parent
	target="$(readlink -- "${dst}")"
	if [[ "${target}" != /* ]]; then
		parent="$(cd -P -- "$(dirname -- "${dst}")" && pwd)" || return 1
		target="${parent}/${target}"
	fi
	if [[ -d "${target}" ]]; then
		(cd -- "${target}" && pwd)
	else
		printf '%s/%s\n' "$(cd -- "$(dirname -- "${target}")" && pwd)" "$(basename -- "${target}")"
	fi
}

EXPECTED_ROOT=""

check_link() {
	local dst="$1"
	local want="$2"
	local resolved
	local expect="${EXPECTED_ROOT}${want}"

	if [[ ! -L "${dst}" ]]; then
		if [[ -e "${dst}" ]]; then
			echo "DRIFT (not a symlink): ${dst}" >&2
		else
			echo "MISSING: ${dst}" >&2
		fi
		return 1
	fi

	if [[ ! -e "${dst}" ]]; then
		echo "BROKEN: ${dst} -> $(readlink -- "${dst}")" >&2
		return 1
	fi
	resolved="$(resolve_link "${dst}")" || return 1
	if [[ "${resolved}" != "${expect}" || ! "${dst}" -ef "${expect}" ]]; then
		echo "UNEXPECTED TARGET: ${dst} -> ${resolved} (expected ${expect})" >&2
		return 1
	fi

	echo "OK: ${dst} -> ${resolved}"
}

check_repo_bridge() {
	local path="$1"
	local expected="$2"
	local current

	if [[ ! -L "${path}" ]]; then
		echo "DRIFT (not a symlink): ${path}" >&2
		return 1
	fi
	current="$(readlink -- "${path}")"
	if [[ "${current}" != "${expected}" ]]; then
		echo "UNEXPECTED TARGET: ${path} -> ${current} (expected ${expected})" >&2
		return 1
	fi
	if [[ ! -e "${path}" ]]; then
		echo "BROKEN: ${path} -> ${current}" >&2
		return 1
	fi

	echo "OK: ${path} -> ${current}"
}

# Claude Code silently ignores an agent file whose frontmatter is missing, unclosed,
# or whose name does not match the filename, so check the shape here rather than
# discovering it at delegation time.
validate_agent_file() {
	local f="$1"
	local fm got want

	if [[ "$(head -n 1 -- "${f}")" != "---" ]]; then
		echo "INVALID (no YAML frontmatter): ${f}" >&2
		return 1
	fi
	if ! fm="$(awk 'NR > 1 { if ($0 == "---") { closed = 1; exit } print } END { if (!closed) exit 3 }' "${f}")"; then
		echo "INVALID (frontmatter not closed): ${f}" >&2
		return 1
	fi
	if ! grep -qE '^description:' <<<"${fm}"; then
		echo "INVALID (missing description): ${f}" >&2
		return 1
	fi

	want="$(basename -- "${f}" .md)"
	got="$(awk '/^name:/ { sub(/^name:[[:space:]]*/, ""); gsub(/[[:space:]]/, ""); print; exit }' <<<"${fm}")"
	if [[ "${got}" != "${want}" ]]; then
		echo "INVALID (name '${got}' does not match filename '${want}'): ${f}" >&2
		return 1
	fi

	# The checks above only test the shape. When a YAML parser is on PATH, also confirm
	# the block actually parses: an unquoted description containing ": " is a YAML error,
	# and Claude Code then ignores the agent with no visible message. Ruby ships with
	# macOS; where it is absent the shape checks stand on their own.
	if command -v ruby >/dev/null 2>&1; then
		if ! AGENT_NAME="${want}" ruby -ryaml -e '
			d = YAML.safe_load(STDIN.read)
			abort unless d.is_a?(Hash)
			abort if d["description"].to_s.strip.empty?
			abort unless d["name"].to_s == ENV["AGENT_NAME"]
		' <<<"${fm}" 2>/dev/null; then
			echo "INVALID (frontmatter is not parseable YAML): ${f}" >&2
			return 1
		fi
	fi
}

# Assumes the flag set used by `just link-global` (--home --all --tool-links).
verify_links() {
	local rc=0
	local f
	local skill
	local bot_skills target
	local count=0
	local valid=0

	EXPECTED_ROOT="${SOURCE_ROOT}"
	echo "Expecting links into: ${EXPECTED_ROOT}"

	check_link "${HOME}/.agents/skills" "/skills" || rc=1
	check_link "${HOME}/.agents/commands" "/commands" || rc=1
	check_link "${HOME}/.agents/rules" "/rules" || rc=1
	check_link "${HOME}/.codex/AGENTS.md" "/codex/AGENTS.md" || rc=1
	check_link "${HOME}/.codex/agents" "/codex/agents" || rc=1
	check_link "${HOME}/.codex/hooks" "/codex/hooks" || rc=1
	check_link "${HOME}/.codex/hooks.json" "/codex/hooks.json" || rc=1
	check_link "${HOME}/.claude/CLAUDE.md" "/claude/CLAUDE.md" || rc=1
	check_link "${HOME}/.claude/agents" "/claude/agents" || rc=1
	check_link "${HOME}/.claude/hooks" "/claude/hooks" || rc=1
	check_link "${HOME}/.gemini/GEMINI.md" "/gemini/GEMINI.md" || rc=1
	for skill in "${antigravity_verify_skills[@]}"; do
		check_link "${ANTIGRAVITY_SKILLS_DIR}/${skill}" "/skills/${skill}" || rc=1
	done
	check_repo_bridge "${EXPECTED_ROOT}/claude/CLAUDE.md" "../codex/AGENTS.md" || rc=1
	check_repo_bridge "${EXPECTED_ROOT}/gemini/GEMINI.md" "../codex/AGENTS.md" || rc=1
	local typography_hook="${EXPECTED_ROOT}/claude/hooks/fix-ja-typography.ts"
	if [[ -f "${typography_hook}" ]]; then
		if ! bun "${typography_hook}" codex </dev/null >/dev/null 2>&1; then
			echo "INVALID: Japanese typography hook cannot load from ${EXPECTED_ROOT}. Check Bun and run bun install --frozen-lockfile --ignore-scripts in that checkout." >&2
			rc=1
		fi
		if ! command -v shfmt >/dev/null; then
			echo "INVALID: Japanese typography Bash hook requires shfmt on PATH." >&2
			rc=1
		fi
	fi

	shopt -s nullglob
	for f in "${EXPECTED_ROOT}/bots/skills"/*/SKILL.md; do
		skill="${f%/SKILL.md}"
		skill="${skill##*/}"
		if [[ -e "${EXPECTED_ROOT}/skills/${skill}" || -L "${EXPECTED_ROOT}/skills/${skill}" ]]; then
			echo "INVALID: bot-only skill ${skill} is present in the global skills catalog" >&2
			rc=1
		fi
	done
	if [[ -d "${EXPECTED_ROOT}/bots/skills" ]]; then
		bot_skills="$(cd -- "${EXPECTED_ROOT}/bots/skills" && pwd -P)"
		for f in "${EXPECTED_ROOT}/skills"/*; do
			[[ -L "${f}" && -d "${f}" ]] || continue
			target="$(cd -- "${f}" && pwd -P)"
			if [[ "${target}" == "${bot_skills}" || "${target}" == "${bot_skills}/"* ]]; then
				echo "INVALID: bot-only skill exposed by ${f} -> ${target}" >&2
				rc=1
			fi
		done
	fi
	for f in "${HOME}/.claude/agents"/*.md; do
		count=$((count + 1))
		if validate_agent_file "${f}"; then
			valid=$((valid + 1))
		else
			rc=1
		fi
	done
	shopt -u nullglob

	if [[ "${count}" -eq 0 ]]; then
		echo "WARN: no agent definitions under ${HOME}/.claude/agents" >&2
	elif [[ "${valid}" -eq "${count}" ]]; then
		echo "OK: ${count} agent definition(s) loadable by Claude Code"
	else
		echo "INVALID: only ${valid} of ${count} agent definition(s) are loadable" >&2
	fi

	return "${rc}"
}

if [[ "${DO_VERIFY}" == "true" ]]; then
	did_something=true
	verify_links
fi

if [[ "${did_something}" == "false" ]]; then
	usage >&2
	exit 2
fi
