---
name: browser-account-check
description: >-
  Run before any Claude in Chrome or web-operator browser task. Checks that this session's
  Claude account/org, the org the Chrome extension is signed into, and the target Chrome
  profile line up, and tells the owner exactly what to fix when they do not.
---

Claude in Chrome only lists browsers whose extension is signed into the **same claude.ai org as
this session**. The email can be identical while the org differs (personal Max org vs a team org),
and the extension's side panel still works for the owner, so the owner cannot see the cause. An
Orca session that restarts can come back under another org, because Orca starts every new chat
with the account selected _at that moment_ (the `account-router` plugin changes it when a
workspace gains focus).

## Preflight

Run once per task, before the first browser tool, with the pin key of the target profile when
`~/.claude/browser-profiles.json` has one:

```bash
bash "<this skill dir>/scripts/session-account.sh" --profile <pin key>   # or --expect-org <name|uuid>
```

It prints `claude.org` / `claude.org_uuid` of this session, Orca's `session` and `selected`
account ids, the Codex account (`codex.email`, `codex.plan`, `codex.account_id`), and
`result=ok|warn|mismatch` (exit 2 on mismatch). On a mismatch, `orca.claude.expected` is the Orca
account signed into the expected org (`none`: Orca has no such account yet). It never prints tokens.

The pin map (format in `claude/agents/web-operator.md`) gives each profile its browser display name
(`browser`, as `list_connected_browsers` shows it) and, for this check, the claude.ai org its
extension uses (`org`, name or uuid). When either is missing, ask the owner once and report the pin
to add, e.g. `profiles.private = {browser: "Private", org: "<org>", hosts: [...]}`.

Then call `list_connected_browsers` once and compare:

| Seen                                                        | Meaning                                                                  |
| ----------------------------------------------------------- | ------------------------------------------------------------------------ |
| `result=ok`, the profile's `browser` name is listed         | Go. `select_browser` with its current `deviceId`.                        |
| `mismatch=claude-org`                                       | This session runs in the wrong org. Stop.                                |
| `warn=orca-claude-selection-differs`                        | The next restart lands in another org. Tell the owner.                   |
| `result=ok` but the browser is missing or the list is empty | The extension in that profile is in another org, or not connected. Stop. |

`deviceId` changes per session account; never reuse one from another session. `switch_browser`
answering "No other browsers available" means the same thing as a missing browser.

## Asking the owner

Stop and send one concrete request in Japanese, naming the org and profile. Never run
`orca account select` yourself: it changes account settings for every later session.

- Session in the wrong org (`<id>` is `orca.claude.expected`):
  「このセッションは〈org A〉で動いていて、Chrome の〈Private〉の拡張は〈org B〉です。`orca account select --agent claude --account <id>` で〈org B〉に切り替えてから、新しいセッションで頼み直してください。」
  With `orca.claude.expected=none`: 「Orca に〈org B〉のアカウントがありません。`orca account add --agent claude` で〈org B〉にログインしてから切り替えてください。」
  Outside Orca, ask for `/login` with that org instead.
- Extension in the wrong org, or the browser is not listed:
  「Chrome の〈Private〉プロファイルで Claude 拡張を開き、〈org A〉でログインし直してください（拡張の設定からアカウントを確認できます）。終わったら教えてください。」
- Orca's selection moved (`warn`; `<id>` is `orca.claude.session`):
  「Orca の Claude アカウントが〈org B〉に切り替わっています。このまま再起動すると Chrome に届かなくなるので、`orca account select --agent claude --account <id>` で〈org A〉に戻してください。」

Fill in the real org names and ids from the script output; the owner should not have to look them up.

## Sites that keep login per tab

Some sites (for example a crypto exchange keeping its session in `sessionStorage`) treat every tab
as signed out, so a login in the owner's own tab does not reach the agent's new tab. Before asking
for a login, mark the agent tab so the owner can find it in the Claude tab group:

```js
document.title = "[Claude] " + document.title
```

Then ask: 「Claude タブグループの中の『[Claude] …』というタブでログインしてください。別のタブでのログインはこのタブに反映されません。」
Never type the credentials yourself.
