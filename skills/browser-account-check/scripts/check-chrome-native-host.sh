#!/usr/bin/env bash
# Check the macOS Chrome native host registration. Repair only with --repair.
set -euo pipefail

default_manifest="${HOME}/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.openai.codexextension.json"
manifest="${1:-${default_manifest}}"
repair_release=""
if [[ "$#" == 2 && "$1" == --repair && -n "$2" ]]; then
	manifest="${default_manifest}"
	repair_release="${2%/}"
elif [[ "$#" -gt 1 || "${1:-}" == --* ]]; then
	echo "Usage: bash check-chrome-native-host.sh [manifest-path | --repair versioned-chrome-plugin-directory]" >&2
	exit 2
fi
if ! command -v jq >/dev/null; then
	echo "check-chrome-native-host: jq is required" >&2
	exit 2
fi

repair_stale_latest() (
	cache="${HOME}/.codex/plugins/cache/openai-bundled/chrome"
	latest="${cache}/latest"
	host="extension-host/macos/arm64/ChatGPT for Chrome"
	version_pattern='^[0-9]+([.][0-9]+)+$'
	if [[ "${executable}" != "${latest}/${host}" || ! -L "${latest}" || -e "${latest}" ]] ||
		! jq -e '.name == "com.openai.codexextension" and .type == "stdio"' "${manifest}" >/dev/null; then
		echo 'chrome.native_host_repair=not-a-stale-chrome-cache-link' >&2
		exit 1
	fi

	old_target="$(readlink "${latest}")" || exit 1
	if [[ ! "${old_target#"${cache}/"}" =~ ${version_pattern} ||
		"${repair_release}" != "${cache}/${repair_release##*/}" ||
		! "${repair_release##*/}" =~ ${version_pattern} ]]; then
		echo 'chrome.native_host_repair=unexpected-plugin-path' >&2
		exit 1
	fi
	candidate="${repair_release}/${host}"
	signature='anchor apple generic and identifier "extension-host" and certificate leaf[subject.OU] = "2DC432GLL2"'
	if [[ ! -f "${candidate}" || ! -x "${candidate}" ]] || ! codesign --verify -R="${signature}" "${candidate}"; then
		echo 'chrome.native_host_repair=unverified-replacement' >&2
		exit 1
	fi

	staging="$(mktemp -d "${cache}/.latest-repair.XXXXXXXX")" || exit 1
	trap 'if [[ -L "${staging}/latest" ]]; then unlink "${staging}/latest"; fi; rmdir "${staging}"' EXIT
	ln -s "${repair_release}" "${staging}/latest" || exit 1
	if [[ -e "${latest}" || "$(readlink "${latest}")" != "${old_target}" ]]; then
		echo 'chrome.native_host_repair=link-changed-during-check' >&2
		exit 1
	fi
	# Treat the destination as a link, even if a plugin update makes it resolve.
	if [[ "$(uname -s)" == Darwin ]]; then
		mv -fh "${staging}/latest" "${latest}" || exit 1
	else
		mv -fT "${staging}/latest" "${latest}" || exit 1
	fi
	[[ -f "${executable}" && -x "${executable}" && "$(readlink "${latest}")" == "${repair_release}" ]] || exit 1
	printf 'chrome.native_host_repair=relinked\nchrome.native_host_release=%s\n' "${repair_release}"
)

printf 'chrome.native_host_manifest=%s\n' "${manifest}"
if [[ ! -f "${manifest}" ]]; then
	echo 'chrome.native_host=missing-manifest'
	exit 1
fi
if ! executable="$(jq -er '.path | strings | select(startswith("/"))' "${manifest}")"; then
	echo 'chrome.native_host=invalid-manifest'
	exit 1
fi

printf 'chrome.native_host_executable=%s\n' "${executable}"
if [[ ! -f "${executable}" ]] && { [[ -z "${repair_release}" ]] || ! repair_stale_latest; }; then
	echo 'chrome.native_host=missing-executable'
	exit 1
fi
if [[ ! -x "${executable}" ]]; then
	echo 'chrome.native_host=not-executable'
	exit 1
fi
echo 'chrome.native_host=executable'
