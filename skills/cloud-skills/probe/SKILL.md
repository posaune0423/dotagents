---
name: cloud-skill-probe
description: Verify that the current Cloud worker can discover and load a project skill and read its bundled reference.
disable-model-invocation: true
---

When explicitly invoked, report the content of [the probe reference](references/result.md) and the Git commit SHA of the project checkout. Read these values locally in the Cloud task. This probe requires only file reads and `git rev-parse HEAD`.
