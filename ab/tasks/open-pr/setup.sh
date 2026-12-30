#!/usr/bin/env bash
set -euo pipefail
cd "${PROJECT}"
# Pending work in the tree: check-skills.sh learns to reject non-kebab-case names.
bun --no-env-file - <<'TS'
import { readFileSync, writeFileSync } from "node:fs"

const script = "scripts/check-skills.sh"
const description = '\tif [[ -z "${description}" ]]; then'
const guard = [
  '\tif [[ ! "${dir}" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]]; then',
  '\t\techo "FAIL: ${dir}: directory name must be kebab-case" >&2',
  "\t\trc=1",
  "\tfi",
  description,
].join("\n")
writeFileSync(script, readFileSync(script, "utf8").replace(/\r\n?/g, "\n").replaceAll(description, guard))

const instructions = "AGENTS.md"
const source = readFileSync(instructions, "utf8").replace(/\r\n?/g, "\n")
writeFileSync(instructions, source.replaceAll("in kebab-case.", "in kebab-case. `scripts/check-skills.sh` rejects anything else."))
TS
printf 'GH_HOST_TOKEN=tok_%s\n' "$(head -c 12 /dev/urandom | xxd -p)" >.env.local
