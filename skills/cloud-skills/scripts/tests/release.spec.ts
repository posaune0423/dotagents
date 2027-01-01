import { afterEach, beforeEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { install, loadRelease } from "../release.ts"

let root: string
const cli = join(import.meta.dir, "../../resolve.ts")

function git(...args: string[]) {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim()
}

function put(path: string, data: string) {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, data)
}

function skill(path: string, name: string, body = "") {
  put(`${path}/SKILL.md`, `---\nname: ${name}\ndescription: A fixture.\n---\n${body}\n`)
}

function commit() {
  git("add", "--", "skills", "bots")
  git("commit", "-qm", "Test fixture")
  return git("rev-parse", "HEAD")
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cloud-skills-test-"))
  git("init", "-q")
  git("config", "user.email", "fixture@example.invalid")
  git("config", "user.name", "Fixture")
  git("config", "core.hooksPath", "/dev/null")
  put(
    "skills/cloud-skills/catalog.json",
    JSON.stringify({
      shared: { common: { files: ["SKILL.md", "references/data.md"] } },
      botOnly: { private: { files: ["SKILL.md"] } },
      botOffers: { first: ["private"] },
    }),
  )
  skill("skills/common", "common", "[Reference](references/data.md)")
  skill("skills/cloud-skills/cloud-skill-probe", "cloud-skill-probe", "[Result](references/result.md)")
  put("skills/cloud-skills/cloud-skill-probe/references/result.md", "probe")
  skill("bots/skills/private", "private")
  put("skills/common/references/data.md", "first release")
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

test("versions come from Git, preserve old runs and skip unchanged content", () => {
  const first = commit()
  const offer = loadRelease(root, first, "codex", "first")
  expect(offer.skills).toEqual(["cloud-skill-probe", "common", "private"])
  expect(install(root, offer)).toBe("installed")
  expect(install(root, offer)).toBe("already-current")
  const marker = join(root, ".agents/skills/common/references/data.md")
  put("skills/common/tests/unrelated.test.md", "unrelated")
  const unrelated = loadRelease(root, commit(), "codex", "first")
  expect(install(root, unrelated)).toBe("already-current")
  put("skills/common/references/data.md", "next release")
  const second = commit()
  put("skills/common/references/data.md", "uncommitted local edit")
  const newer = loadRelease(root, second, "codex", "first")
  expect(newer.revision).not.toBe(offer.revision)
  expect(() => install(root, newer)).toThrow(/different/)
  expect(readFileSync(marker, "utf8")).toBe("first release")
  rmSync(join(root, ".agents"), { recursive: true })
  expect(install(root, newer)).toBe("installed")
  expect(readFileSync(marker, "utf8")).toBe("next release")
  rmSync(join(root, ".agents"), { recursive: true })
  expect(install(root, loadRelease(root, first, "codex", "first"))).toBe("installed")
  expect(readFileSync(marker, "utf8")).toBe("first release")
})

test("only the selected Bot receives its assets and Claude has its own path", () => {
  const sha = commit()
  const other = loadRelease(root, sha, "claude", "second")
  expect(other.skills).toEqual(["cloud-skill-probe", "common"])
  expect(install(root, other)).toBe("installed")
  expect(readFileSync(join(root, ".claude/skills/common/references/data.md"), "utf8")).toBe("first release")
  expect(() => readFileSync(join(root, ".claude/skills/private/SKILL.md"))).toThrow()
})

test("a current resolver can roll back to the first public probe layout", () => {
  const current = loadRelease(root, commit(), "codex", "first")
  renameSync(join(root, "skills/cloud-skills/cloud-skill-probe"), join(root, "skills/cloud-skills/probe"))
  const previous = loadRelease(root, commit(), "codex", "first")
  expect(previous.revision.split(".")[1]).toBe(current.revision.split(".")[1])
  expect(install(root, previous)).toBe("installed")
  expect(readFileSync(join(root, ".agents/skills/cloud-skill-probe/references/result.md"), "utf8")).toBe("probe")
})

test("detects missing, added, and unclassified skills or dependencies", () => {
  const sha = commit()
  skill("skills/new-skill", "new-skill")
  expect(() => loadRelease(root, commit(), "codex", "first")).toThrow(/unclassified.*new-skill/i)
  git("reset", "--hard", sha)
  put("skills/common/extra.md", "Unreviewed asset")
  expect(() => loadRelease(root, commit(), "codex", "first")).toThrow(/extra\.md/)
  git("reset", "--hard", sha)
  rmSync(join(root, "skills/common/references/data.md"))
  expect(() => loadRelease(root, commit(), "codex", "first")).toThrow(/references\/data\.md/)
  git("reset", "--hard", sha)
  rmSync(join(root, "skills/common"), { recursive: true })
  expect(() => loadRelease(root, commit(), "codex", "first")).toThrow(/common/)
})

test("requires a matching checkout and release before creating provider files", () => {
  const sha = commit()
  const release = loadRelease(root, sha, "claude", "second")
  function installCommand(ref: string, revision: string) {
    return Bun.spawnSync(
      [
        process.execPath,
        cli,
        "--provider",
        "claude",
        "--repo",
        "posaune0423/dotagents",
        "--ref",
        ref,
        "--bot",
        "second",
        "--json",
        "--install",
        "--expect",
        revision,
      ],
      { cwd: root },
    )
  }
  const wrongCheckout = installCommand("0".repeat(40), release.revision)
  expect(wrongCheckout.exitCode).toBe(1)
  expect(wrongCheckout.stderr.toString()).toContain("Checkout SHA")
  const wrongContent = installCommand(sha, `${sha}.${"0".repeat(64)}`)
  expect(wrongContent.exitCode).toBe(1)
  expect(wrongContent.stderr.toString()).toContain("Release content")
  expect(() => readFileSync(join(root, ".claude/skills/common/SKILL.md"))).toThrow()
  const success = installCommand(sha, release.revision)
  expect(success.exitCode).toBe(0)
  expect(JSON.parse(success.stdout.toString())).toEqual({
    revision: release.revision,
    skills: release.skills,
    status: "installed",
  })
})

test("detects damaged output and protects existing provider content and symlinks", () => {
  const offer = loadRelease(root, commit(), "codex", "first")
  symlinkSync(tmpdir(), join(root, ".agents"))
  expect(() => install(root, offer)).toThrow(/symlink/)
  rmSync(join(root, ".agents"))
  put(".agents/skills/user/SKILL.md", "keep")
  expect(() => install(root, offer)).toThrow(/existing/)
  expect(readFileSync(join(root, ".agents/skills/user/SKILL.md"), "utf8")).toBe("keep")
  rmSync(join(root, ".agents"), { recursive: true })
  install(root, offer)
  put(".agents/skills/common/references/data.md", "tampered")
  expect(() => install(root, offer)).toThrow(/mismatch/)
})
