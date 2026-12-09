---
name: browser-account-check
description: Check live Claude in Chrome or Codex Chrome connections and profiles, and diagnose or repair a stale Codex Chrome native host link after a plugin update.
---

## Inspect a connection

Choose the connector the task actually uses. Claude in Chrome and the Codex Chrome connector can run in the same Chrome installation. Each has its own inventory.

**Claude in Chrome, from any harness or a terminal.** Run:

```bash
node "<skill directory>/scripts/claude-browsers.mjs"
```

It uses the local `claude` executable and its current config directory, without starting a model turn or opening a tab. It checks that the bundled MCP server offers `list_connected_browsers`.

- `connected` gives the extension display names visible to this Claude CLI account. `inUse`, when present, refers to the diagnostic connection. `none` means a successful empty list. `unavailable` (exit 1) means the CLI, transport or inventory could not be used; `stage` identifies the failed step. On an older CLI, try the session's own inventory tool if available.
- `sessionAccount` comes from `claude auth status --json` in that environment. The extension inventory does not expose the extension user's email or Chrome's native profile name. Report `extensionAccount` and `chromeProfile` as unknown. A display name such as `Browser 1` identifies an extension instance.
- When using Claude in Chrome **in the current session**, prefer its own `list_connected_browsers` tool. Load deferred tools if necessary. A separate CLI process may use another account or select another browser. If the connector only offers `tabs_context_mcp`, call it with tab creation disabled when supported. A successful reply establishes reachability; it may leave identity unknown. Avoid copying tab titles or URLs into the report.
- For a profile-specific action, find the pin's browser in the acting session's live list by one of two routes, then call `select_browser` with that entry's `deviceId`.
  - **Current device ID.** The pin's `deviceId` is in the live list and the pin's `orgId` equals the acting session's Claude org ID. The owner confirmed this connection, so its display name does not matter, generated or not.
  - **Stale device ID.** The pin's `deviceId` is not in the live list. Match the pin's `browser` to exactly one live owner-assigned name, or follow the recovery section below.
- A generated label such as `Browser 1` depends on listing order. Neither it nor the CLI email identifies a Chrome profile or an extension account. A duplicate name, another browser as the sole result, a pin whose `orgId` differs from the session's, or a live device ID with no recorded `orgId` cannot establish the requested profile. For the last case, ask the owner to confirm the browser in this session and record it with `--remember`. Do not broadcast a pairing request with `switch_browser`.

**Codex Chrome connector.** Follow the installed Chrome control skill's bootstrap and browser-selection instructions. Reuse the current Chrome binding or obtain it with `agent.browsers.get("chrome")` and read the required browser documentation. Then run this read-only probe in the same runtime:

```js
await chrome.tabs.list() // successful round trip; an empty list also counts
const current = (await agent.browsers.list()).find(b => b.id === chrome.browserId && b.type === "extension")
nodeRepl.write({ connected: true, chromeProfile: current?.profileName ?? null })
```

Keep the tab list private. Compare the returned `profileName`, when available, to the pin's `chromeProfile`. A missing or different name leaves the requested profile unverified.

If initialization fails with a missing plugin dependency such as `browser-service.mjs`, check which configuration the acting Codex session loaded. A version-pinned path in `NODE_REPL_TRUSTED_SERVICES` can survive a plugin update. Verify that the configured file exists and that a fresh session loads it before interpreting any browser discovery result.

If initialization succeeds but Chrome is unavailable, follow the Chrome control skill's troubleshooting procedure. On macOS, also run the executable check below, even when `check-native-host-manifest.js` reports `correct: true`. That check validates the registration fields. The executable can still be missing when the registered path passes through a stale `latest` symlink.

```bash
bash "<skill directory>/scripts/check-chrome-native-host.sh"
```

Pass the manifest path from `check-native-host-manifest.js` as the first argument if it differs from the standard macOS Chrome path.

### Repair a stale Chrome cache link

If the executable check returns `missing-executable`, use the versioned Chrome plugin directory containing the `scripts/browser-client.mjs` used for this session. For a user who explicitly requested this repair or opted in via the local marker `${XDG_CONFIG_HOME:-$HOME/.config}/dotagents/auto-repair-chrome-native-host`, run:

```bash
bash "<skill directory>/scripts/check-chrome-native-host.sh" --repair "<versioned Chrome plugin directory>"
```

The opt-in covers replacing an existing dangling `chrome/latest` symlink in the standard macOS arm64 OpenAI plugin cache. The helper uses the installed release supplied by the caller and verifies the replacement host's OpenAI code signature before replacing the link. A healthy host is a no-op. For other paths, a failed signature check or a missing or invalid registration, report the failed check and use ChatGPT desktop **Plugins → Installed → Chrome** for repair. If repair is needed and authorization is missing, explain the pending link change and ask once.

After repair, retry Chrome discovery in the same Codex session and run the tab-list probe above. Report the observed profile from the responding connection. A passing executable check only establishes that the registered file can be executed.

## Resolve the requested account and profile

Use an explicit profile key if given. Otherwise use the pin with the longest matching host/path for the target URL (whole hostname and path segments), then the map's `default` if nothing matches. Read the file specified by `BROWSER_PROFILES_FILE`, otherwise `${XDG_CONFIG_HOME:-$HOME/.config}/dotagents/browser-profiles.json` when present, otherwise `~/.claude/browser-profiles.json`. Keep this map local. Each entry describes an owner-confirmed mapping:

```json
{
  "default": "private",
  "profiles": {
    "private": {
      "browser": "Personal laptop",
      "chromeProfile": "Private",
      "org": "Personal Org",
      "hosts": ["notion.so/myworkspace", "x.com"]
    }
  }
}
```

`browser` is the Claude extension's display name. `chromeProfile` is the native Chrome profile name. `org` is the expected Claude organization name or ID. `chrome-recover.mjs --remember` adds `deviceId` and `orgId`: the connection the owner confirmed and the Claude org ID of the session that saw it. It leaves `browser` out when the name is generated. All of these are expectations; a matching `deviceId` and `orgId` select the confirmed connection and leave `chromeProfile` owner-mapped; report a profile known only from this map as **owner-mapped**. For example, “Claude CLI A can see Personal laptop. The map associates that name with Private. The extension did not report its signed-in email.”

To compare the local session with a pin, run the helper for the relevant CLI:

```bash
bash "<skill directory>/scripts/session-account.sh" --harness claude --profile private
bash "<skill directory>/scripts/session-account.sh" --harness codex --profile private
```

The Claude check compares its CLI sign-in with `org` (or `--expect-org`). A confirmed mismatch exits 2. The Codex check reports local Codex account metadata independently of the Claude org. With Orca, a selection-drift warning concerns the **next** session. It does not invalidate a live connection in the current one.

For a diagnostic request, return the connector and its observed status, the account with its source, the live browser name, and the observed or mapped Chrome profile. For a signed-in operation, stop before accessing the site if an identity required by the task is unknown or differs. Ask for the smallest missing fact. For example, 「接続一覧には Browser 1 が出ています。Chrome の対象プロファイルで Claude 拡張のアカウントメニューを開き、メール・組織とプロファイル名を確認してください。」 If the list is empty, ask the owner to check that the extension in the intended profile is connected. An empty list alone does not establish an org mismatch. Never change the user's selected account automatically. Change a pin only through `chrome-recover.mjs` below.

## Recover a failed Claude in Chrome call

`scripts/chrome-recover.mjs` turns a Claude in Chrome failure into the next action. In Claude Code it runs as a `PostToolUse` and `PostToolUseFailure` hook on `mcp__claude-in-chrome__.*` and adds its advice to the failed call. Elsewhere, pass the error text:

```bash
node "<skill directory>/scripts/chrome-recover.mjs" --error "<tool error text>" [--url <target url>]
```

- **Not connected:** starts Chrome in the background when it is not running, waits for the extension, and asks for a retry. If this account still sees nothing, it names the other Orca Claude account that does. Retrying cannot fix that mismatch; tell the user.
- **Several browsers, none selected:** the pin for the target URL is the owner's choice when its `orgId` is this session's org. Call `select_browser` with its device ID instead of asking. A connected pin recorded under another org is not selected. A connected pin with no `orgId` needs one confirmation from the owner, recorded with `--remember`. While this session's Claude org cannot be read, no pin is selected or moved.
- **Stale device ID:** an extension gets a new ID when it reconnects. The script moves a pin only when the match is unambiguous: an owner-assigned name matches one browser, or this is the account's only stale pin and exactly one browser is unclaimed. A pin whose browser another account can see is never moved. Otherwise ask the owner once, select the answer, and record it with `--remember <pin> <deviceId>`.
- **No response:** retry once, then ask the owner to check the extension's side panel for a pending permission prompt.

Register the hook in each Claude config directory's `settings.json` (home-local):

```json
{
  "matcher": "mcp__claude-in-chrome__.*",
  "hooks": [
    {
      "type": "command",
      "timeout": 60,
      "command": "f=\"$HOME/.agents/skills/browser-account-check/scripts/chrome-recover.mjs\"; [ -f \"$f\" ] || exit 0; exec node \"$f\" --hook"
    }
  ]
}
```

Add the same entry under both `PostToolUse` and `PostToolUseFailure`.

## Sites that keep login per tab

If the site keeps sign-in per tab and the task allows an interactive login, point the owner to the exact tab opened by the selected connector. Where the connector supports marking that tab, prefix its title once with `[Claude]` or `[Codex]` so the owner can identify it. Ask them to sign in there and confirm when it is ready. Never enter the credentials yourself.
