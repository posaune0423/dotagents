# Codex Chrome connector: initialization and native host repair

Read this when the Codex Chrome probe in `SKILL.md` fails to initialize or cannot reach Chrome.

If initialization fails with a missing plugin dependency such as `browser-service.mjs`, check which configuration the acting Codex session loaded. A version-pinned path in `NODE_REPL_TRUSTED_SERVICES` can survive a plugin update. Verify that the configured file exists and that a fresh session loads it before interpreting any browser discovery result.

If initialization succeeds but Chrome is unavailable, follow the Chrome control skill's troubleshooting procedure. On macOS, also run the executable check below, even when `check-native-host-manifest.js` reports `correct: true`. That check validates the registration fields. The executable can still be missing when the registered path passes through a stale `latest` symlink.

```bash
bash "<skill directory>/scripts/check-chrome-native-host.sh"
```

Pass the manifest path from `check-native-host-manifest.js` as the first argument if it differs from the standard macOS Chrome path.

## Repair a stale Chrome cache link

If the executable check returns `missing-executable`, use the versioned Chrome plugin directory containing the `scripts/browser-client.mjs` used for this session. For a user who explicitly requested this repair or opted in via the local marker `${XDG_CONFIG_HOME:-$HOME/.config}/dotagents/auto-repair-chrome-native-host`, run:

```bash
bash "<skill directory>/scripts/check-chrome-native-host.sh" --repair "<versioned Chrome plugin directory>"
```

The opt-in covers replacing an existing dangling `chrome/latest` symlink in the standard macOS arm64 OpenAI plugin cache. The helper uses the installed release supplied by the caller and verifies the replacement host's OpenAI code signature before replacing the link. A healthy host is a no-op. For other paths, a failed signature check or a missing or invalid registration, report the failed check and use ChatGPT desktop **Plugins → Installed → Chrome** for repair. If repair is needed and authorization is missing, explain the pending link change and ask once.

After repair, retry Chrome discovery in the same Codex session and run the tab-list probe above. Report the observed profile from the responding connection. A passing executable check only establishes that the registered file can be executed.
