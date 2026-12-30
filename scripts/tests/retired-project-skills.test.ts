import { expect, test } from "bun:test"
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"

const legacyScript = join(import.meta.dirname, "../link-project-skills.sh")

function snapshot(root: string) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .map(entry => {
      const path = join(entry.parentPath, entry.name)
      const data = entry.isSymbolicLink() ? readlinkSync(path) : entry.isFile() ? readFileSync(path, "utf8") : null
      return { path: relative(root, path), mode: lstatSync(path).mode, data }
    })
    .sort((first, second) => first.path.localeCompare(second.path))
}

test.each(["project-one", "project-two"])("setup for %s succeeds without the old skill source", project => {
  const root = mkdtempSync(join(tmpdir(), "retired-project-skills-"))
  try {
    const home = join(root, "private home")
    const checkout = join(root, "worktree path")
    const bin = join(root, "bin")
    const skills = join(checkout, ".claude/skills")
    mkdirSync(skills, { recursive: true })
    mkdirSync(home)
    mkdirSync(bin)
    symlinkSync(process.execPath, join(bin, "bun"))
    writeFileSync(join(checkout, "README.md"), "existing checkout file\n")
    writeFileSync(join(skills, "local-skill"), "existing local skill\n")
    symlinkSync("missing-local-target", join(skills, "unmanaged-link"))
    writeFileSync(
      join(bin, "pnpm"),
      '#!/usr/bin/env bun\nif (process.argv[2] !== "install") process.exit(1)\nconsole.log("dependency step ran")\n',
      {
        mode: 0o700,
      },
    )
    const before = snapshot(root)
    const setup = 'pnpm install\nbash "$LEGACY_SCRIPT" --target "$ORCA_WORKTREE_PATH" --project "$FIXTURE_PROJECT"'
    const env = {
      HOME: home,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      LEGACY_SCRIPT: legacyScript,
      ORCA_WORKTREE_PATH: checkout,
      FIXTURE_PROJECT: project,
    }

    for (let run = 0; run < 2; run++) {
      const result = Bun.spawnSync(["bash", "-e", "-c", setup], { cwd: checkout, env, stdout: "pipe", stderr: "pipe" })
      expect(result.exitCode).toBe(0)
      expect(result.stdout.toString()).toContain("dependency step ran\nProject skill distribution has ended")
      expect(result.stderr.toString()).toBe("")
      expect(snapshot(root)).toEqual(before)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
