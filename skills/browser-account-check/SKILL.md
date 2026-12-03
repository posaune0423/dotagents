---
name: browser-account-check
description: Identify live Claude in Chrome or Codex Chrome connections, the account visible to the local CLI, and the requested Chrome profile before using signed-in sites. Works from either harness; the Claude inventory can also run from a terminal.
---

## Inspect a connection

Choose the connector the task actually uses. Claude in Chrome and the Codex Chrome connector can run in the same Chrome installation. Each has its own inventory.

**Claude in Chrome, from any harness or a terminal.** Run from the repository:

```bash
just claude-browsers
```

For an installed skill, run `node "<skill directory>/scripts/claude-browsers.mjs"`. It uses the local `claude` executable and its current config directory, without starting a model turn or opening a tab. It checks that the bundled MCP server offers `list_connected_browsers`.

- `connected` gives the extension display names visible to this Claude CLI account. `inUse`, when present, refers to the diagnostic connection. `none` means a successful empty list. `unavailable` (exit 1) means the CLI, transport or inventory could not be used; `stage` identifies the failed step. On an older CLI, try the session's own inventory tool if available.
- `sessionAccount` comes from `claude auth status --json` in that environment. The extension inventory does not expose the extension user's email or Chrome's native profile name. Report `extensionAccount` and `chromeProfile` as unknown. A display name such as `Browser 1` identifies an extension instance.
- When using Claude in Chrome **in the current session**, prefer its own `list_connected_browsers` tool. Load deferred tools if necessary. A separate CLI process may use another account or select another browser. If the connector only offers `tabs_context_mcp`, call it with tab creation disabled when supported. A successful reply establishes reachability; it may leave identity unknown. Avoid copying tab titles or URLs into the report.
- For a profile-specific action, match the pin's `browser` to exactly one live extension name in the acting session. Use an owner-assigned unique name for a persistent pin; a generated label such as `Browser 1` can depend on listing order. Call `select_browser` with that entry's current `deviceId`. A duplicate name, another browser as the sole result, or a legacy device ID without a name cannot establish the requested profile. Do not broadcast a pairing request with `switch_browser`.

**Codex Chrome connector.** Follow the installed Chrome control skill's bootstrap and browser-selection instructions. Reuse the current Chrome binding or obtain it with `agent.browsers.get("chrome")` and read the required browser documentation. Then run this read-only probe in the same runtime:

```js
await chrome.tabs.list() // successful round trip; an empty list also counts
const current = (await agent.browsers.list()).find(b => b.id === chrome.browserId && b.type === "extension")
nodeRepl.write({ connected: true, chromeProfile: current?.profileName ?? null })
```

Keep the tab list private. Compare the returned `profileName`, when available, to the pin's `chromeProfile`. A missing or different name leaves the requested profile unverified. On a connection error, use the plugin's troubleshooting procedure and report the error stage. A disabled tool, broken plugin, or missing runtime dependency leaves connectivity unknown. Installed extensions and other browser surfaces do not establish this connection.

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

`browser` is the Claude extension's display name. `chromeProfile` is the native Chrome profile name. `org` is the expected Claude organization name or ID. All three are expectations; report a profile known only from this map as **owner-mapped**. For example, “Claude CLI A can see Personal laptop. The map associates that name with Private. The extension did not report its signed-in email.”

To compare the local session with a pin, run the helper for the relevant CLI:

```bash
bash "<skill directory>/scripts/session-account.sh" --harness claude --profile private
bash "<skill directory>/scripts/session-account.sh" --harness codex --profile private
```

The Claude check compares its CLI sign-in with `org` (or `--expect-org`). A confirmed mismatch exits 2. The Codex check reports local Codex account metadata independently of the Claude org. With Orca, a selection-drift warning concerns the **next** session. It does not invalidate a live connection in the current one.

For a diagnostic request, return the connector and its observed status, the account with its source, the live browser name, and the observed or mapped Chrome profile. For a signed-in operation, stop before accessing the site if an identity required by the task is unknown or differs. Ask for the smallest missing fact. For example, 「接続一覧には Browser 1 が出ています。Chrome の対象プロファイルで Claude 拡張のアカウントメニューを開き、メール・組織とプロファイル名を確認してください。」 If the list is empty, ask the owner to check that the extension in the intended profile is connected. An empty list alone does not establish an org mismatch. Never change the user's selected account or pin automatically.

## Sites that keep login per tab

If the site keeps sign-in per tab and the task allows an interactive login, point the owner to the exact tab opened by the selected connector. Where the connector supports marking that tab, prefix its title once with `[Claude]` or `[Codex]` so the owner can identify it. Ask them to sign in there and confirm when it is ready. Never enter the credentials yourself.
