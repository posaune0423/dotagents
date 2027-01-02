# dotagents

Shared instructions, skills, rules, commands, and scheduled tasks for agents, managed in Git.

## Setup

Use [Nix](https://nixos.org/download/) with flakes enabled. The dev shell in [flake.nix](flake.nix) provides just, Bun, and the tools for running checks.

```sh
nix run .#setup    # First-time setup
nix develop
```

- `nix run .#setup` installs dependencies with `bun install` and installs Git hooks through `prepare`. From inside the dev shell, `just bootstrap` runs the same `bun install`.
- To enter the dev shell with [direnv](https://direnv.net/), run `direnv allow` once. [.envrc](.envrc) loads the dev shell.
- Run one-off commands with `nix develop -c just check`. If you need a shell in between, use `bash -c` to preserve the dev shell's PATH.
- To set up without Nix, install [just](https://github.com/casey/just#installation), [Bun](https://bun.sh), and the CLI tools for running checks, then run `bun install`.

## Repository layout

| Path                              | Contents                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------- |
| `skills/`, `rules/`, `commands/`  | Shared skills, rules for Claude Code and Cursor, and commands                   |
| `bots/`                           | Orca bot skills and their distribution manifest                                 |
| `codex/`, `claude/`, `gemini/`    | Shared instructions, host-specific configuration examples, subagents, and hooks |
| [schedules/](schedules/README.md) | Shared scheduled task definitions, applied explicitly to each provider          |
| `scripts/`, `justfile`            | Recipes for linking, syncing, running checks, and development                   |

- Edit shared instructions in [codex/AGENTS-ja.md](codex/AGENTS-ja.md) first, then update [codex/AGENTS.md](codex/AGENTS.md) with the full English translation. `claude/CLAUDE.md` and `gemini/GEMINI.md` are relative symlinks to the English version.
- Keep repository-specific instructions in [AGENTS.md](AGENTS.md). The root `CLAUDE.md` and `GEMINI.md` are relative symlinks to that file.
- Keep `~/.codex/config.toml`, `~/.claude/settings.json`, credentials, histories, databases, plugins, and caches in your home directory. Never commit secrets. See `claude/settings.json`, `claude/settings.template.json`, and `codex/config.toml` for plugin references.
- Manage subagents separately in `claude/agents/*.md` and `codex/agents/*.toml`, using the same names for shared roles. Codex automatically loads `~/.codex/agents/*.toml`, so leave those roles out of `[agents.*]` in `config.toml`. Put project-specific Claude Code subagents in `<project>/.claude/agents/`.
- Follow [commit-style](skills/commit-style/SKILL.md) for commit messages and PR titles.

## Task flow

The bot receives requests in Orca's Home Chat and routes them to a Topic tab when work is needed. It handles Slack mentions and replies in the chat for that thread and responds in the original thread.

[<img src="./docs/task-flow.png" width="640" alt="Task flow from Orca and Slack threads to the assigned chat, with worker output returned to the requester">](./docs/task-flow.png#gh-light-mode-only)
[<img src="./docs/task-flow-dark.png" width="640" alt="Task flow from Orca and Slack threads to the assigned chat, with worker output returned to the requester">](./docs/task-flow-dark.png#gh-dark-mode-only)

[Orca](https://github.com/stablyai/orca) · [pstack-orca](https://github.com/posaune0423/pstack-orca) · [Editable diagram](./docs/task-flow.drawio) · [Export instructions and logo sources](./docs/task-flow.md)

When you open a new chat directly in Orca, work stays in that chat. The assigned chat can start a worker, which can delegate to subagents. Multiple topics and projects can run in parallel. Workers in the same run can coordinate through [Orca mail](https://orca.dev/docs/cli/orchestration#messaging-notes).

The bot reviews the output and sends any follow-up work back to the assigned chat. When the work is complete, it returns the result to the requester, including when another bot made the request. [Routing rules by request source](./bots/skills/topic-chat/SKILL.md#%E8%B5%B7%E5%8B%95%E5%85%83%E3%81%94%E3%81%A8%E3%81%AE%E6%89%B1%E3%81%84)

## External skills

### [pstack-orca](https://github.com/posaune0423/pstack-orca)

```sh
# Claude Code
claude plugin marketplace add posaune0423/pstack-orca
claude plugin install pstack-orca@pstack-orca --scope user

# Codex
codex plugin marketplace add posaune0423/pstack-orca
codex plugin add pstack-orca@pstack-orca

# Antigravity
agy plugin install https://github.com/posaune0423/pstack-orca
```

Run `poteto-mode` as `/pstack-orca:poteto-mode` in Claude Code, `$pstack-orca:poteto-mode` in Codex, or `/poteto-mode` in Antigravity. Use the same syntax for `setup-pstack`. The project's `.pstack/models.json` takes precedence over `~/.config/pstack-orca/models.json`.

- To enable [automatic updates](https://code.claude.com/docs/en/plugins/install#keep-plugins-updated) in Claude Code, open `/plugin` in each profile, then select **Marketplaces**, `pstack-orca`, and **Enable auto-update**.
- See [bot-self-improve](skills/bot-self-improve/README.md) for identifying possible skill improvements from completed bot items.

### External skills tracked in Git

When adding or updating a tracked external skill, check for local edits and record its source and imported contents in [skills-lock.json](skills-lock.json).

- `source`, `sourceType`, and `skillPath` identify the source. `ref` records the verified commit, and `computedHash` is the Skills CLI SHA-256 hash, including local edits.
- Preserve `disable-model-invocation` and `allow_implicit_invocation` for skills that run only when invoked manually. Check them with `just test-frontmatter`.
- Check relative links with `just test-markdown-links`. Record broken links in external skills in the [exceptions list](scripts/check-markdown-links.ts), with a reason for each exception.

## Linking and syncing

Run `just` to list available recipes.

| Action                | Command                                |
| --------------------- | -------------------------------------- |
| Create global links   | `just link-global`                     |
| Verify global links   | `just verify-global`                   |
| Create project links  | `just link-project /path/to/project`   |
| Verify project skills | `just verify-project /path/to/project` |
| Sync by copying       | `just install /path/to/project`        |

- `link-global` links shared assets in `~/.agents` and each host's managed files to the main checkout, even when run from a worktree. It backs up existing regular files and directories with timestamps.
- `link-global` creates relative links for Antigravity in `~/.gemini/config/skills`. It links `browser-workflow`, `browser-account-check`, `playwright-cli`, and `playwright-test`, plus `orca-cli`, `orca-computer-use`, `orca-per-workspace-env`, and `orchestration` when their sources are installed locally in the main checkout. `verify-global` checks these links, including existing Orca skill symlinks whose sources were removed. Other skills in that directory stay in place.
- If you use the dotfiles submodule, use a standalone dotagents main checkout to create or verify global links and install bot-only skills. For example, use `~/ghq/github.com/posaune0423/dotagents`.
- Manage links from `~/.claude/{rules,skills}` and `~/.codex/rules` to `~/.agents` separately. If `~/.codex/rules` is a regular directory, copy `rules/git-safety.rules` and restart Codex.
- `just link-codex-prompts` removes `~/.codex/commands` and links `~/.codex/prompts`, the Codex hook configuration, and the hooks directory.
- `link-project` keeps local entries in `<project>/.agents` and links missing shared entries. It backs up each host's existing `skills/`, `commands/`, and `rules/` directories with timestamps and replaces them with symlinks to `.agents/`. Move any entries you still use into `.agents/` first.
- Shared imports skip the retired project skill bucket. Rerun `just link-project /path/to/project` if `verify-project` reports an old bucket link. It removes the previous shared import, even if dangling, and preserves individual skill links and same-name local entries.
- Existing workspace setup commands can still invoke the former project skill installer. It reports that distribution ended and completes successfully. The compatibility command can be removed once those setup callers are gone.
- Shared guidance is stored as Markdown in [`rules/`](rules/). In Cursor, attach the relevant file to the chat or use the project's `AGENTS.md` to specify which files to read and when.
- For Claude Code project rules with `paths:`, place the actual files in `<project>/.claude/rules/`. [Claude Code rule sharing](https://code.claude.com/docs/en/memory#share-rules-across-projects-with-symlinks)
- Copy-based sync generates `.agents/` from dotagents and keeps destination-only files by default. To sync deletions too, use `./scripts/sync-agents.sh --target /path/to/project --delete`.

### Orca bot-only skills

Use [bots/manifest.json](bots/manifest.json) to specify the `id` from `bot.json` and the skills to distribute. Set `hooks` only for skills that need them.

```json
{
  "version": 1,
  "bots": [
    {
      "id": "<bot id>",
      "skills": [{ "name": "topic-chat", "hooks": { "hosts": ["codex"], "promptReminder": false } }]
    }
  ]
}
```

Run these commands in the main checkout. The default directory for bot homes is `~/.orca/bots`. Override it with `--bots-root /path/to/bots`.

```sh
just plan-bot-skills --bot '<bot id>'
just link-bot-skills --bot '<bot id>'
just verify-bot-skills --bot '<bot id>'
just unlink-bot-skills --bot '<bot id>' --dry-run
just unlink-bot-skills --bot '<bot id>'
```

- Omit `--bot` to target all bots in the manifest. A bot on a different account runs its own installation with `--bot <id>`.
- Each bot home's `skills/<name>` links to `bots/skills/<name>`. Skills with hooks expose `planHooks` in `scripts/install.ts`. [Set up and trust topic-chat](bots/skills/topic-chat/references/setup.md)
- To remove a bot or skill, unlink it using the old manifest before editing. After editing, reapply the remaining skills.

### Dispatch from an Orca bot

Opt in a single bot to [Cloud Worker](bots/skills/cloud-worker/SKILL.md) to send public GitHub tasks to an approved personal managed Cloud environment. See the [Cloud Worker runbook](bots/skills/cloud-worker/README.md) for setup, supported routes, and result collection.

### Claude Code on the web

Add this to the environment's setup script. It links tracked settings and updates them on SessionStart.

```sh
git clone --depth 1 https://github.com/posaune0423/dotagents.git ~/dotagents && ~/dotagents/scripts/cloud-setup.sh
```

Manage local-only, untracked skills and plugins separately in each cloud environment.

## Hooks

`just link-global` links the hooks for each host. In Claude Code, use `claude/settings.template.json` to register them in your home directory's `settings.json`. In Codex, register them in [codex/hooks.json](codex/hooks.json) and approve them through `/hooks`. [Claude Code hooks](https://code.claude.com/docs/en/hooks) · [Codex hooks](https://developers.openai.com/codex/hooks)

| Script                                    | Purpose                                                                          |
| ----------------------------------------- | -------------------------------------------------------------------------------- |
| `block-agent-branch-prefix.sh`            | Blocks branch names prefixed with an agent name                                  |
| `block-pr-attribution.sh`                 | Blocks creating or editing PRs that contain a Claude Code attribution footer     |
| `block-protected-terms.ts`                | Checks for protected terms and is registered through `block-protected-terms.mjs` |
| `fix-ja-typography.ts`                    | Formats Japanese text                                                            |
| `redirect-foreground-waits.ts`            | Replaces standalone CI polling with a single status check                        |
| `user_prompt_submit_proactive_context.sh` | Helps Codex decide when to use `evidence-work`                                   |

- [Setting up](#setup) the main checkout also installs the TypeScript hook dependencies.
- Run the [Japanese typography checker](scripts/ja-typography.ts) with `bun scripts/ja-typography.ts --check`, or use `--fix` to apply corrections. To disable the hook in another repository, add `.no-ja-typography` to its root.
- To configure Claude Code's network retries, copy the `env` settings from `claude/settings.template.json` into the active profile. [Retry behavior](https://code.claude.com/docs/en/errors#tune-retry-behavior)

## Account switching

[scripts/agent-account.sh](scripts/agent-account.sh) uses the owner of the `origin` remote to select `CLAUDE_CONFIG_DIR` and `CODEX_HOME`. A matching `path` takes precedence over the owner's `route`, and the longest path match wins. Store the mapping in `~/.config/agent-accounts/config`.

```text
route acme client
route * personal
path client ~/.orca/bots/client-bot
dir client claude /path/to/client/claude/home
dir client codex /path/to/client/codex/home
dir personal claude /path/to/personal/claude/home
dir personal codex /path/to/personal/codex/home
```

- For switching accounts in the shell, see `conf.d/06_agent_accounts.fish` in dotfiles. For Orca setup, see [orca-account-router](https://github.com/posaune0423/orca-account-router#readme).
- Use [browser-workflow](skills/browser-workflow/SKILL.md) to choose a browser in Claude Code, Codex, or Orca. For the owner's Chrome, follow [browser-account-check](skills/browser-account-check/SKILL.md) and its [Claude Code recovery hook setup](skills/browser-account-check/references/claude-hook.md).

## Development and A/B comparisons

```sh
just format
just lint
just check
```

Compare instruction or skill changes on the same tasks. [A/B comparison guide](ab/README.md)

```sh
just ab main .          # Main vs. the working tree
just ab main main --n 3 # Variation under identical conditions
```

The [evidence-work](skills/evidence-work/SKILL.md) evaluation runs `control`, `auto`, and `forced` once each in `smoke` mode. In `full` mode, it runs `control` and `auto` three times each. Start with `--dry-run` to review the plan.

```sh
./skills/evidence-work/scripts/eval.ts --mode smoke --dry-run
./skills/evidence-work/scripts/eval.ts --mode smoke
./skills/evidence-work/scripts/eval.ts --mode full
./skills/evidence-work/scripts/eval.ts --mode forced --forced-cases direct-prop-amm,research-metaplanet
./skills/evidence-work/scripts/eval.ts --mode hook
```

Results go to `data/evaluations/evidence-work/<run-id>/`. Score `comparison.md` and fill in `ratings.jsonl` before opening `arm-key.json`. Summarize the results with `eval.ts --summarize-run <run-directory>`. Keep personal and work information out of Git by passing an untracked JSONL file with `--private-cases`.

## Trademarks

Slack is a trademark and service mark of Slack Technologies, Inc., registered in the U.S. and in other countries.
