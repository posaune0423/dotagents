"""Resolve installed plugin capabilities without modifying host configuration."""

import os
from pathlib import Path
import re
import subprocess

from runtime import command_output, decode_json, obj


PLUGIN = "pstack-orca"
PLUGIN_ID = f"{PLUGIN}@{PLUGIN}"
CACHE = Path("plugins/cache") / PLUGIN / PLUGIN
VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?")
CAPABILITIES = {
    "poteto-mode": ("skills/poteto-mode/SKILL.md", "skills/poteto-mode/worker.md", "docs/harness/runtime.md"),
    "reflect": ("skills/reflect/SKILL.md",),
    "ruminate": ("skills/brainmaxxing-ruminate/SKILL.md", "vendor/lauren/brainmaxxing/.agents/skills/ruminate/SKILL.md"),
    "meditate": ("skills/brainmaxxing-meditate/SKILL.md", "vendor/lauren/brainmaxxing/.agents/skills/meditate/SKILL.md"),
    "build-the-lever": ("skills/principle-build-the-lever/SKILL.md",),
    "encode-lessons-in-structure": ("skills/principle-encode-lessons-in-structure/SKILL.md",),
}


def within(root, path):
    root, path = Path(os.path.abspath(root)), Path(os.path.abspath(path))
    return path != root and path.is_relative_to(root)


def real_within(root, path):
    if not path or not Path(path).is_absolute():
        return None
    try:
        resolved = Path(path).resolve(strict=True)
        return resolved if within(Path(root).resolve(strict=True), resolved) else None
    except (OSError, RuntimeError, ValueError):
        return None


def plugin_file(home, path, shared=None):
    return real_within(home, path) or (real_within(shared, path) if shared else None)


def json_within(root, path, shared=None):
    resolved = plugin_file(root, path, shared)
    if resolved:
        try:
            return decode_json(resolved.read_text(encoding="utf-8", errors="replace"))
        except (OSError, ValueError):
            pass
    return None


def listing(*args):
    try:
        return decode_json(command_output(args, 10)), None
    except FileNotFoundError:
        return None, {"status": "cli-unavailable"}
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return None, {"status": "cli-error"}


def valid_version(version):
    return isinstance(version, str) and VERSION.fullmatch(version) is not None


def inspect(home, path, version, enabled, manifest, shared=None, warning=None, trusted_cache=None):
    if not valid_version(version):
        return {"status": "invalid-version"}
    root = trusted_cache if path == trusted_cache else plugin_file(home, path, shared)
    metadata = obj(json_within(root, root / manifest)) if root else {}
    missing = []
    for name, files in CAPABILITIES.items():
        if not root or any(not (resolved := real_within(root, root / file)) or not resolved.is_file() for file in files):
            missing.append(name)
    if not enabled:
        status = "disabled"
    elif warning:
        status = warning
    elif metadata.get("name") != PLUGIN or metadata.get("version") != version or missing:
        status = "incomplete"
    else:
        status = "ready"
    return {"status": status, "version": version, "missingCapabilities": missing}


def codex():
    data, error = listing("codex", "plugin", "list", "--marketplace", PLUGIN, "--json")
    if error:
        return error
    entries = obj(data).get("installed")
    if not isinstance(entries, list):
        return {"status": "cli-error"}
    entries = [entry for entry in entries if obj(entry).get("name") == PLUGIN and entry.get("installed") is True]
    if len(entries) != 1:
        return {"status": "ambiguous" if entries else "missing"}
    entry = entries[0]
    version = entry.get("version")
    default_home = Path.home() / ".codex"
    home = Path(os.environ.get("CODEX_HOME") or default_home)
    return inspect(home, home / CACHE / (version if isinstance(version, str) else ""), version, entry.get("enabled"),
                   ".claude-plugin/plugin.json", shared=default_home / "plugins/cache")


def canonical_directory(path):
    if not isinstance(path, (str, Path)) or not Path(path).is_absolute():
        return None
    try:
        resolved = Path(path).resolve(strict=True)
        return resolved if resolved.is_dir() else None
    except (OSError, RuntimeError, ValueError):
        return None


def claude():
    default_home = Path.home() / ".claude"
    home = Path(os.environ.get("CLAUDE_CONFIG_DIR") or default_home)
    shared = default_home / "plugins"
    registry = obj(json_within(home, home / "plugins/installed_plugins.json", shared))
    plugins = obj(registry.get("plugins"))
    registered = plugins.get(PLUGIN_ID, [])
    if not isinstance(registered, list):
        return {"status": "invalid-registration"}
    entries = [entry for entry in registered if obj(entry).get("scope") == "user"]
    if len(entries) != 1:
        return {"status": "ambiguous" if entries else "missing"}
    version, install_path = entries[0].get("version"), entries[0].get("installPath")
    if not valid_version(version):
        return {"status": "invalid-version"}
    settings = json_within(home, home / "settings.json")
    marketplace = obj(json_within(home, home / "plugins/known_marketplaces.json", shared))
    cache = home / CACHE / version
    trusted_cache, registered_root = canonical_directory(cache), canonical_directory(install_path)
    if registered_root == trusted_cache:
        listed = trusted_cache
    elif registered_root and (within(home, install_path) or within(shared, install_path)):
        listed = plugin_file(home, install_path, shared)
    else:
        listed = None
    if not listed:
        warning = "registered-path-unverified"
    elif marketplace.get(PLUGIN) in (None, False, "") or settings in (None, False, ""):
        warning = "missing-registration"
    else:
        warning = None
    return inspect(home, listed or trusted_cache or cache, version,
                   obj(obj(settings).get("enabledPlugins")).get(PLUGIN_ID) is not False, ".claude-plugin/plugin.json",
                   shared=shared, warning=warning, trusted_cache=trusted_cache)


def antigravity():
    entries, error = listing("agy", "plugin", "list", "--json")
    if error:
        return error
    if not isinstance(entries, list):
        return {"status": "cli-error"}
    entries = [entry for entry in entries if obj(entry).get("name") == PLUGIN]
    if len(entries) != 1:
        return {"status": "ambiguous" if entries else "missing"}
    entry = entries[0]
    path = entry.get("path")
    return inspect(Path.home() / ".gemini", path if isinstance(path, str) else None, entry.get("version"),
                   entry.get("enabled"), "plugin.json")


def doctor():
    hosts = {"codex": codex(), "claude": claude(), "antigravity": antigravity()}
    versions = {host.get("version") for host in hosts.values()} - {None}
    return {
        "status": "ready" if all(host["status"] == "ready" for host in hosts.values()) else "needs-attention",
        "versionDrift": len(versions) > 1,
        "hosts": hosts,
    }
