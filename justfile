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

# Integration tests for global link topology and home-local config preservation
test-links:
    ./scripts/tests/link-dotagents.test.sh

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

# Integration tests for the Claude Code hook scripts in claude/hooks
test-hooks:
    ./scripts/tests/hooks.test.sh

# Integration tests for PR template discovery used by the create-pr skill
test-pr-template:
    ./scripts/tests/pr-template.test.sh

# Integration tests for CI/review polling scripts used by the create-pr skill (stub gh)
test-pr-poll:
    ./scripts/tests/pr-poll.test.sh

# Integration tests for per-repo PR language lookup used by the create-pr skill
test-pr-lang:
    ./scripts/tests/pr-lang.test.sh

# Integration tests for draft-by-default PR creation used by the create-pr skill (stub gh)
test-pr-create:
    ./scripts/tests/pr-create.test.sh

# Integration tests for per-owner Claude Code / Codex account routing (scripts/agent-account.sh)
test-agent-account:
    bash scripts/tests/agent-account.test.sh

# List the live Claude in Chrome connections visible to the local Claude CLI (no model call)
claude-browsers:
    node skills/browser-account-check/scripts/claude-browsers.mjs

# Exercise the inventory and account diagnostics through their CLI interfaces
test-browser-account:
    bash scripts/tests/browser-account-check.test.sh
    node --test scripts/tests/claude-browsers.test.mjs

# Unit tests for the Orca account-router plugin (pure rules run without Orca)
test-account-router:
    node --test orca/plugins/account-router/src/routing.test.js

# Integration tests for project-local agent links without copying the shared skill
test-init-agent:
    bash scripts/tests/init-agent.test.sh

# Integration tests for the Orca worker launcher that runs natural-japanese on Gemini (stub orca)
test-natural-japanese-gemini:
    ./scripts/tests/natural-japanese-gemini.test.sh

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

check:
    bun run check && just test-schedules && just test-cleanup && just test-hooks && just test-pr-template && just test-pr-poll && just test-pr-lang && just test-pr-create && just test-agent-account && just test-browser-account && just test-account-router && just test-init-agent && just test-natural-japanese-gemini && just test-agent-routing && just test-evidence-work && just test-cloud-setup

# Validate evidence-work routing and the A/B evaluation harness without model calls
test-evidence-work:
	./scripts/tests/evidence-work-eval.test.sh

# Compare control, automatic routing, and explicit invocation on the 8-case smoke set
eval-evidence-work-smoke *args:
	./skills/evidence-work/scripts/eval.ts --mode smoke {{args}}

# Compare control and automatic routing across the full set with three repetitions
eval-evidence-work-full *args:
	./skills/evidence-work/scripts/eval.ts --mode full {{args}}

# Diagnose selected routing failures by forcing evidence-work for comma-separated case ids
eval-evidence-work-forced case_ids *args:
	./skills/evidence-work/scripts/eval.ts --mode forced --forced-cases "{{case_ids}}" {{args}}

# Measure the routing backstop separately after the skill itself passes smoke evaluation
eval-evidence-work-hook *args:
	./skills/evidence-work/scripts/eval.ts --mode hook {{args}}
