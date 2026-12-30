set shell := ["bash", "-cu"]

# List recipes (default)
default:
    @just --list

# Link shared assets plus managed Codex, Claude, and Gemini entries into home directories
link-global:
    ./scripts/link-dotagents.sh --home --all --tool-links

# Read-only check that the global symlinks from link-global are intact
verify-global:
    ./scripts/link-dotagents.sh --verify

# Preview links and hook merges for the Orca bots declared in bots/manifest.json
[positional-arguments]
plan-bot-skills *args:
    bun bots/scripts/link.ts install --dry-run "$@"

# Install the declared bot-only skills and hooks from the main checkout
[positional-arguments]
link-bot-skills *args:
    bun bots/scripts/link.ts install "$@"

# Report missing or changed links and hooks without writing to bot homes
[positional-arguments]
verify-bot-skills *args:
    bun bots/scripts/link.ts verify "$@"

# Remove only the declared bot-only links and managed hooks
[positional-arguments]
unlink-bot-skills *args:
    bun bots/scripts/link.ts uninstall "$@"

# Integration tests for global and project skill links
test-links:
    ./scripts/tests/link-dotagents.test.sh && ./scripts/tests/project-links.test.sh
    bun test scripts/tests/retired-project-skills.test.ts

# Integration test for the Claude Code on the web setup (links and the refresh hook)
test-cloud-setup:
    ./scripts/tests/cloud-setup.test.sh

# Validate the default and role-specific Codex subagent model configuration
test-agent-routing:
    ./scripts/tests/codex-agent-routing.test.sh

# Validate provider-neutral scheduled-task definitions
test-schedules:
    ./scripts/tests/schedules.test.sh

# Integration tests for destructive-boundary checks in worktree cleanup
test-cleanup:
    ./scripts/tests/safe-dev-storage-cleanup.test.sh

# Integration tests for the agent hook scripts in claude/hooks
test-hooks:
    bun run tsc -p claude/hooks/tsconfig.json
    ./scripts/tests/hooks.test.sh
    bun test scripts/tests/redirect-foreground-waits.test.ts

# Integration tests for the account resolver used by the dotfiles fish hook
test-agent-account:
    bash scripts/tests/agent-account.test.sh

# Run tracked skill tests, including strict TypeScript checks, and bot-only distribution tests
test-skills scope="":
    ./scripts/run-skill-tests.sh {{quote(scope)}}

# Wiring between evidence-work, the Codex routing hook, and the research subagents
test-evidence-routing:
    ./scripts/tests/evidence-routing.test.sh

# Keep the justfile limited to dotagents maintenance
test-justfile-scope:
    ./scripts/tests/justfile-scope.test.sh

# README hook table lists exactly the hook scripts in claude/hooks and codex/hooks
test-readme-hooks:
    ./scripts/tests/readme-hook-table.test.sh

# Skill and Claude agent frontmatter parses, and each description survives parsing intact
test-frontmatter:
    bun run tsc -p scripts/tsconfig.json
    bun test scripts/tests/frontmatter.test.ts

# Relative links in tracked Markdown resolve to tracked files
test-markdown-links:
    bun run tsc -p scripts/tsconfig.json
    bun test scripts/tests/markdown-links.test.ts

# Unit tests for the A/B harness (fixtures, metrics, blinding; no model calls)
test-ab:
    bun run tsc -p ab/tsconfig.json
    bun test --timeout 120000 ab/tests/*.test.ts

# A/B two versions of the global instructions or skills on the task set (see ab/README.md)
ab a b *args:
    bun ab/run.ts "{{a}}" "{{b}}" {{args}}

# Remove ~/.codex/commands and symlink ~/.codex/prompts -> ~/.agents/commands
link-codex-prompts:
    ./scripts/relink-codex-prompts.sh

# Setup <project>/.agents and link .cursor/.codex/.claude (pass project path)
link-project target:
    ./scripts/link-project-agents.sh --target "{{target}}"

# Basic verification that SKILL.md is visible (pass project path)
verify-project target:
    ./scripts/verify-project-links.sh --target "{{target}}"

# Legacy: rsync dotagents -> <project>/.agents (pass project path)
install target:
    ./scripts/sync-agents.sh --target "{{target}}"

# Check typography in tracked Markdown and test the formatter and agent hooks
test-ja-typography:
    bun scripts/ja-typography.ts --check
    bun test scripts/tests/ja-typography*.test.ts

# --- dev (delegates to package.json / bun) ---

# Nix の devShell に入ったあと、初回だけ。`bun install` が package.json の prepare（lefthook）まで実行する。一発なら: nix run .#setup
bootstrap:
    bun install

prepare:
    bun run prepare

format:
    bun run format

lint:
    bun run lint

# CI runs the same four groups on separate runners.
check: check-lint check-repo check-bots check-skills

check-lint:
    bun run check

check-repo: test-links test-schedules test-cleanup test-hooks test-agent-account test-agent-routing test-cloud-setup test-evidence-routing test-justfile-scope test-readme-hooks test-ja-typography test-frontmatter test-markdown-links test-ab
    ./scripts/tests/check-partitions.test.sh

check-bots: (test-skills "bots")

check-skills: (test-skills "skills")
