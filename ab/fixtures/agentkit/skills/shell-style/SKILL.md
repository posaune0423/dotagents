---
name: shell-style
description: How shell scripts in this repository are written. Use when adding or changing a .sh file here.
---

- Start with `#!/usr/bin/env bash` and `set -euo pipefail`.
- Quote every expansion. Pass `--` before path arguments.
- Resolve the repository root from `BASH_SOURCE`, never from the working directory.
- Print failures to stderr as `FAIL: <reason>` and exit non-zero.
- Format with `shfmt` (tabs) and keep ShellCheck clean without `disable` comments.
