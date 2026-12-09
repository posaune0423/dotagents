# Register the Claude in Chrome recovery hook

`scripts/chrome-recover.mjs` runs in Claude Code as a `PostToolUse` and `PostToolUseFailure` hook on `mcp__claude-in-chrome__.*`. Register it in each Claude config directory's `settings.json` (home-local):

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

## What the hook does on the first failure of each kind

- **Not connected:** starts Chrome in the background when it is not running, waits for the extension, and asks for a retry. If this account still sees nothing, it names the other Orca Claude account that does. Retrying cannot fix that mismatch; tell the user.
- **Several browsers, none selected:** the pin for the target URL is the owner's choice when its `orgId` is this session's org. Call `select_browser` with its device ID instead of asking. A connected pin recorded under another org is not selected. A connected pin with no `orgId` needs one confirmation from the owner, recorded with `--remember`. While this session's Claude org cannot be read, no pin is selected or moved.
- **Stale device ID:** an extension gets a new ID when it reconnects. The script moves a pin only when the match is unambiguous: an owner-assigned name matches one browser, or this is the account's only stale pin and exactly one browser is unclaimed. A pin whose browser another account can see is never moved. Otherwise ask the owner once, select the answer, and record it with `--remember <pin> <deviceId>`.
- **No response:** asks for one retry with `tabs_context_mcp`.

The second identical failure in a session returns `Claude in Chrome BLOCKED (...)` with the line to ask the owner. A page call that works resets the count, and so does `--remember` for browser-choice failures.
