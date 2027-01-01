---
name: cloud-skills
description: Resolve a public, pinned skill release for an Orca Bot's Codex Cloud or Claude Code cloud task and verify project-scoped installation.
disable-model-invocation: true
---

Run the resolver from dotagents before dispatching a cloud task. Follow [the rollout and verification runbook](README.md) for provider setup, project-scoped use, and rollback.

```sh
bun skills/cloud-skills/resolve.ts --provider codex --repo posaune0423/dotagents --ref main --bot public --json
```

Use the resolver's revision for one task. The task checkout must match the revision's Git commit. Treat a blocked checkout or missing native skill as an incomplete verification.
