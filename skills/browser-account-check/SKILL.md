---
name: browser-account-check
description: Check live Claude in Chrome or Codex Chrome connections and profiles, and diagnose or repair a stale Codex Chrome native host link after a plugin update.
---

Choose the connector the task actually uses. Claude in Chrome and the Codex Chrome connector can run in the same Chrome installation, and each has its own inventory.

## Claude in Chrome: pick the browser for a signed-in action

Run the resolver in the acting session's environment, with the target URL or an explicit profile key:

```bash
node "<skill directory>/scripts/pins.mjs" resolve --url "<target url>"   # or --profile <key>
```

It prints `{status, deviceId, pin, reason}` and decides the match itself. Do not match browsers by name or listing order yourself.

- `live` or `repaired` (exit 0): call `select_browser` with `deviceId`, then do the task. The owner confirmed this mapping, so proceed and report the profile as **owner-mapped**. The extension never reports its signed-in email or Chrome profile name; that alone is not a reason to stop.
- `blocked` (exit 2): stop before touching the site. Report the `reason`, the `detail` string, and the tool error if there was one, then ask the owner for the one missing fact. These three are the only stop conditions:

| `reason`           | What happened                                                                 | Ask the owner                                                                            |
| ------------------ | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `no-match`         | No pin covers the target, or no connected browser can be the pin's.           | Which profile owns this site, or to connect the extension in that profile.               |
| `ambiguous`        | More than one browser or pin could match (`candidates` lists them).           | Which candidate it is, then record it: `chrome-recover.mjs --remember <pin> <deviceId>`. |
| `account-mismatch` | The pin's Claude org is not this session's, is unrecorded, or cannot be read. | To run from the workspace that uses that account, or to confirm with `--remember`.       |

Never change the user's selected account, broadcast a pairing request with `switch_browser`, or edit a pin by hand. Pins change only through `--remember` and the resolver's own repair.

## Claude in Chrome: when a call fails

In Claude Code a hook runs `scripts/chrome-recover.mjs` on each failed call and adds the next action ([registration and details](references/claude-hook.md)). Elsewhere, run it yourself and pass a session ID so repeats are counted:

```bash
node "<skill directory>/scripts/chrome-recover.mjs" --error "<tool error text>" [--url <target url>] --session <id>
```

| Error text contains                                                        | Cause                                                           | Next action                                                          |
| -------------------------------------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------- |
| `Multiple Chrome browsers are connected … none has been selected`          | No browser selected in this session.                            | Run the resolver, `select_browser`, retry once.                      |
| `No connected browser has deviceId`                                        | The extension reconnected under a new ID.                       | Run the resolver (it repairs the pin), `select_browser`, retry once. |
| `Claude in Chrome is not connected` / `Browser extension is not connected` | Chrome is closed, or the extension uses another Claude account. | Follow the recovery advice once. It starts Chrome if needed.         |
| `did not respond in time` / `offline or asleep`                            | A permission prompt is pending, or the extension is asleep.     | Retry once with `tabs_context_mcp`.                                  |

Each recovery step runs once. When the same failure returns in the session, the script answers `Claude in Chrome BLOCKED (...)`: stop calling browser tools and relay its `Ask the owner:` line with the error text. Listing or selecting connections again does not count as progress.

## Diagnose connections without a task

```bash
node "<skill directory>/scripts/claude-browsers.mjs"
bash "<skill directory>/scripts/session-account.sh" --harness claude --profile <key>   # or --harness codex
```

The first lists the browsers this Claude CLI account sees (`connected`, `none`, or `unavailable` with the failed `stage`) plus `sessionAccount`. It runs no model turn and opens no tab. In the acting session, prefer its own `list_connected_browsers`, since a separate CLI process may use another account. The second compares the CLI sign-in with the pin's `org`; a confirmed mismatch exits 2. With Orca, a selection-drift warning concerns the **next** session only. Report the connector and its status, the account with its source, the live browser name, and the mapped profile. Keep tab titles and URLs out of the report.

## Codex Chrome connector

Follow the installed Chrome control skill's bootstrap and browser selection, then run this read-only probe in the same runtime:

```js
await chrome.tabs.list() // successful round trip; an empty list also counts
const current = (await agent.browsers.list()).find(b => b.id === chrome.browserId && b.type === "extension")
nodeRepl.write({ connected: true, chromeProfile: current?.profileName ?? null })
```

Compare `profileName` with the pin's `chromeProfile`. A missing or different name leaves the profile unverified: stop and report both names. If initialization fails or Chrome is unavailable, follow [the native host check and repair](references/codex-native-host.md).

## Pin map

The resolver reads `BROWSER_PROFILES_FILE`, else `${XDG_CONFIG_HOME:-$HOME/.config}/dotagents/browser-profiles.json` when present, else `~/.claude/browser-profiles.json`. The map stays local. The longest matching host/path wins, then `default`: one pin key, or keys by Claude `orgId` with a `"*"` fallback, such as `{ "<work org id>": "work", "*": "private" }`. The chosen pin must still have been confirmed under the session's org.

```json
{
  "default": "private",
  "profiles": {
    "private": { "chromeProfile": "Private", "org": "Personal Org", "hosts": ["notion.so/myworkspace", "x.com"] }
  }
}
```

`--remember` adds `deviceId` and `orgId` (the confirmed connection and the Claude org that saw it), which is what the resolver matches on. `browser`, the extension's display name, is optional and only helps repair a stale ID when the owner assigned the name.

## Sites that keep login per tab

If the site keeps sign-in per tab and the task allows an interactive login, point the owner to the exact tab opened by the selected connector. Where the connector supports marking that tab, prefix its title once with `[Claude]` or `[Codex]`. Ask them to sign in there and confirm when it is ready. Never enter the credentials yourself.
