---
name: browser-workflow
description: Choose a browser tool and profile in Claude Code, Codex, or Orca. Use for exploratory browsing, local previews, repeatable Playwright checks, or tasks that need the owner's signed-in Chrome.
---

# Browser workflow

| Task                                                                             | Use                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Explore a page, decide the next action from what you see, or preview a local app | Orca's built-in browser. Use `orca browser` or a browser tool whose backend is confirmed to be Orca.                                                                                                                                                                     |
| Run a repeatable script, regression check, or E2E suite                          | [Playwright CLI](../playwright-cli/SKILL.md) or [Playwright Test](../playwright-test/SKILL.md). Start headless with a fresh context. Use separate test profiles and local test-account storage state when needed. Reserve `--headed` for user visibility or interaction. |
| Use the owner's existing Chrome login, extension, or Chrome UI                   | Use Claude in Chrome or the Codex Chrome connector. Read [browser-account-check](../browser-account-check/SKILL.md) and verify the connection and expected profile before acting.                                                                                        |
| Inspect low-level network, console, cookies, or performance                      | Start with browser-tool diagnostics, such as `orca browser capture`, `network`, `console`, or Playwright traces. Use raw CDP only when higher-level tools lack the needed control. Scope it to the authorized tab and return only relevant fields.                       |
| Handle a native app, OS dialog, or passkey prompt                                | Use Computer Use or `orca computer` for native UI. Hand personal authentication back to the owner. Return to the browser tool for web actions.                                                                                                                           |

Follow the active SOUL and rules for access, including any read-only restrictions on X or other browser actions.

## Open the browser from your host

- **Claude Code.** In an Orca workspace, run `orca browser` from the shell. Use `playwright-cli` from the shell for repeatable checks. For the owner's Chrome, use the session's `mcp__claude-in-chrome__*` tools when enabled through Claude Code's Chrome setting or launch option (`claude --chrome`). If the connector is unavailable, report the connection issue and follow the recovery or manual handoff in `browser-account-check`.
- **Codex.** Use `orca browser` from an Orca shell. Use a browser MCP tool for this route only when its tool description confirms it controls Orca tabs. Some hosts expose `mcp__browse__*` for a real Chrome-family browser through an extension. For the owner's Chrome, prefer the Codex Chrome connector. Use any other real-browser connector only if you can verify the target profile.
- **Orca.** Start with `orca browser tab create --worktree current --url <url> --json`. Use the returned page ID, or look it up with `orca browser tab list --worktree current --json`. Pass `--page <id>` to subsequent commands, starting with `orca browser snapshot`. Use `orca browser exec --page <id> --command '<agent-browser command>'` when a typed command is missing. Orca provides the agent-browser backend for `exec`.

If Orca is unavailable, use an isolated Playwright CLI session for exploration that can run without the owner's account. If a verified Chrome connection is required, keep the specified profile and report the missing connector or login. For interactive login, ask the owner to sign in in the exact tab and profile verified by the connector.

## Choose the profile

- **Owner Chrome.** Keep separate profiles for purposes such as work and private browsing. Store routing in the local `browser-profiles.json`, normally `~/.config/dotagents/browser-profiles.json`. Use the same map across hosts and keep it out of Git. Follow the [pin map and resolver](../browser-account-check/SKILL.md#pin-map) for host/path matches, Claude org defaults, recording a confirmed connection, and recovery. Keep the verified account and profile for the task. Ask the owner before changing either.
- **Orca.** Use the browser profile selected by the workspace or host for ordinary browsing. For a task that needs a specific Orca profile, use `orca browser tab profile list`, select an existing profile when creating the tab with `--profile <id>`, and check the bound profile with `orca browser tab profile show --page <id>`. Verify the site's active account before signed-in actions. Orca profiles have their own cookies, local storage, and cache. Keep the configured host defaults and user-agent mode (`orca browser identity get`). Keep the owner's Chrome cookies in Chrome and use the verified connector for that session. For a separate Orca sign-in, have the owner log in directly in the intended Orca profile.
- **Playwright.** Use a fresh context or a dedicated test user-data directory. Seed it only with test-account storage state and keep that state out of Git. Use the verified Chrome connector for the owner's live profile.
