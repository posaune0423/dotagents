import { afterEach, beforeEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { install, loadRelease, verifyNative, verifyNativeTree } from "../release.ts"
import { selectPublicCommit } from "../resolve.ts"

let root: string
let workspace: string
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

function commit(...extraPaths: string[]) {
  git("add", "--", "skills", "bots", ...extraPaths)
  git("commit", "-qm", "Test fixture")
  return git("rev-parse", "HEAD")
}

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "cloud-skills-test-"))
  root = join(workspace, "dotagents")
  mkdirSync(root)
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

afterEach(() => rmSync(workspace, { recursive: true, force: true }))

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

test("recovers one incomplete Git blob read and rejects repeated incomplete reads", () => {
  linkNativeFixtures()
  const sha = commit(".agents", ".claude")
  const oid = git("rev-parse", "HEAD:skills/common/SKILL.md")
  const release = loadRelease(root, sha, "codex", "second")
  const realGit = Bun.which("git")!
  put(
    "fixture-bin/git",
    `#!/usr/bin/env bun
import { existsSync, writeFileSync } from "node:fs"
const args = process.argv.slice(2)
const [operation, type, oid] = args.slice(-3)
const marker = ${JSON.stringify(join(root, "read-interrupted"))}
if (operation === "cat-file" && type === "blob" && oid === ${JSON.stringify(oid)}) {
  if (process.env.FIXTURE_INTERRUPT_ALWAYS === "1" || !existsSync(marker)) {
    writeFileSync(marker, "")
    process.exit(0)
  }
}
const result = Bun.spawnSync([${JSON.stringify(realGit)}, ...args], { stdout: "inherit", stderr: "inherit" })
process.exit(result.exitCode)
`,
  )
  chmodSync(join(root, "fixture-bin/git"), 0o755)
  const args = [
    process.execPath,
    cli,
    "--provider",
    "codex",
    "--repo",
    "posaune0423/dotagents",
    "--ref",
    sha,
    "--bot",
    "second",
    "--json",
    "--verify-native",
    "--expect",
    release.revision,
  ]
  const env = { ...process.env, PATH: `${join(root, "fixture-bin")}:${dirname(process.execPath)}:${process.env.PATH}` }
  const interrupted = Bun.spawnSync(args, { cwd: root, env })
  expect(interrupted.exitCode).toBe(0)
  expect(JSON.parse(interrupted.stdout.toString()).revision).toBe(release.revision)
  const broken = Bun.spawnSync(args, { cwd: root, env: { ...env, FIXTURE_INTERRUPT_ALWAYS: "1" } })
  expect(broken.exitCode).toBe(1)
  expect(broken.stderr.toString()).toContain("Git blob contents do not match the object ID: skills/common/SKILL.md")
})

test("detects missing, added, and unclassified skills or dependencies", () => {
  const sha = commit()
  skill("skills/new-skill", "new-skill")
  expect(() => loadRelease(root, commit(), "codex", "first")).toThrow(/unclassified.*new-skill/i)
  git("reset", "--hard", sha)
  skill("bots/skills/new-skill", "new-skill")
  expect(() => loadRelease(root, commit(), "claude", "first")).toThrow(/Unclassified skill: bots\/skills\/new-skill/)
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

test("a directory reference can end with a slash", () => {
  skill("skills/common", "common", "[Reference directory](./references/)")
  expect(loadRelease(root, commit(), "codex", "second").skills).toContain("common")
  skill("skills/common", "common", "[Missing directory](./references/missing/)")
  expect(() => loadRelease(root, commit(), "codex", "second")).toThrow(/Missing skill reference/)
})

test("public tag names and advertised tag object SHAs resolve to the checkout commit", () => {
  const actual = commit()
  git("tag", "-am", "Release", "release")
  const tag = git("rev-parse", "refs/tags/release")
  const refs = git("ls-remote", "--tags", root)
  expect(tag).not.toBe(actual)
  for (const ref of ["release", "refs/tags/release", tag, actual]) {
    const resolved = selectPublicCommit(refs, ref)
    expect(resolved).toBe(actual)
    expect(loadRelease(root, resolved, "codex", "second").revision).toStartWith(`${actual}.`)
  }
  expect(() => loadRelease(root, tag, "codex", "second")).toThrow(/commit SHA/)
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

function linkNativeFixtures() {
  for (const provider of [".agents", ".claude"]) {
    mkdirSync(join(root, provider, "skills"), { recursive: true })
    symlinkSync("../../skills/common", join(root, provider, "skills/common"))
    symlinkSync("../../skills/cloud-skills/cloud-skill-probe", join(root, provider, "skills/cloud-skill-probe"))
  }
}

function installWorkspace(sha: string, revision: string, provider = "codex", bot = "public") {
  return Bun.spawnSync(
    [
      process.execPath,
      cli,
      "--provider",
      provider,
      "--repo",
      "posaune0423/dotagents",
      "--ref",
      sha,
      "--bot",
      bot,
      "--json",
      "--install",
      "--workspace-root",
      workspace,
      "--expect",
      revision,
    ],
    { cwd: root },
  )
}

test("publishes a pinned public snapshot from the workspace root for Codex", () => {
  linkNativeFixtures()
  const first = commit(".agents", ".claude")
  const initial = loadRelease(root, first, "codex", "public")
  const destination = join(workspace, ".agents/skills")
  const file = join(destination, "common/references/data.md")
  expect(installWorkspace(first, `${first}.${"0".repeat(64)}`).stderr.toString()).toContain("Release content")
  expect(() => readFileSync(file)).toThrow()
  const installed = installWorkspace(first, initial.revision)
  expect(installed.stderr.toString()).toBe("")
  expect(installed.exitCode).toBe(0)
  expect(JSON.parse(installed.stdout.toString())).toEqual({
    revision: initial.revision,
    skills: initial.skills,
    status: "installed",
  })
  const link = readlinkSync(destination)
  expect(JSON.parse(installWorkspace(first, initial.revision).stdout.toString()).status).toBe("already-current")
  expect(readlinkSync(destination)).toBe(link)
  expect(() => readFileSync(join(destination, "private/SKILL.md"))).toThrow()
  expect(git("status", "--porcelain", "--untracked-files=all")).toBe("")

  put("skills/common/references/data.md", "second release")
  const second = commit()
  const next = loadRelease(root, second, "codex", "public")
  expect(installWorkspace(first, initial.revision).stderr.toString()).toContain("Checkout SHA")
  expect(installWorkspace(second, next.revision).stderr.toString()).toContain("different release")
  expect(readFileSync(file, "utf8")).toBe("first release")
  rmSync(join(workspace, ".agents"), { recursive: true })
  expect(installWorkspace(second, next.revision).exitCode).toBe(0)
  expect(readFileSync(file, "utf8")).toBe("second release")
  git("checkout", "--detach", first)
  rmSync(join(workspace, ".agents"), { recursive: true })
  expect(installWorkspace(first, initial.revision).exitCode).toBe(0)
  expect(readFileSync(file, "utf8")).toBe("first release")
  writeFileSync(file, "locally changed copy")
  expect(installWorkspace(first, initial.revision).stderr.toString()).toContain("content mismatch")
})

test("workspace setup rejects other repositories, unmanaged paths and Bot-scoped releases", () => {
  linkNativeFixtures()
  const sha = commit(".agents", ".claude")
  const publicRelease = loadRelease(root, sha, "codex", "public")
  const botRelease = loadRelease(root, sha, "codex", "first")
  const agents = join(workspace, ".agents")
  const destination = join(agents, "skills")
  const otherRepo = join(workspace, "other-repo")
  expect(installWorkspace(sha, publicRelease.revision, "claude").exitCode).toBe(1)
  expect(installWorkspace(sha, botRelease.revision, "codex", "first").exitCode).toBe(1)
  mkdirSync(join(otherRepo, ".git"), { recursive: true })
  expect(installWorkspace(sha, publicRelease.revision).stderr.toString()).toContain("dedicated workspace")
  expect(() => readlinkSync(destination)).toThrow()
  rmSync(otherRepo, { recursive: true })

  mkdirSync(destination, { recursive: true })
  const keep = join(destination, "keep.md")
  writeFileSync(keep, "leave in place")
  expect(installWorkspace(sha, publicRelease.revision).stderr.toString()).toContain("not managed")
  expect(readFileSync(keep, "utf8")).toBe("leave in place")
  rmSync(destination, { recursive: true })
  symlinkSync("../dotagents/.agents/skills", destination)
  expect(installWorkspace(sha, publicRelease.revision).stderr.toString()).toContain("not managed")
  expect(readlinkSync(destination)).toBe("../dotagents/.agents/skills")
})

test("workspace setup will not expose Bot-only skills offered to the public slug", () => {
  const path = "skills/cloud-skills/catalog.json"
  const catalog = JSON.parse(readFileSync(join(root, path), "utf8"))
  catalog.botOffers.public = ["private"]
  put(path, JSON.stringify(catalog))
  const sha = commit()
  const release = loadRelease(root, sha, "codex", "public")
  expect(installWorkspace(sha, release.revision).stderr.toString()).toContain("public Codex skills")
  expect(() => readlinkSync(join(workspace, ".agents/skills"))).toThrow()
})

test("both tracked native skill folders share one release and installation leaves Git clean", () => {
  linkNativeFixtures()
  const offer = loadRelease(root, commit(".agents", ".claude"), "claude", "second")
  verifyNative(root, offer)
  expect(install(root, offer)).toBe("already-current")
  expect(git("status", "--porcelain", "--untracked-files=all")).toBe("")
  expect(readFileSync(join(root, ".claude/skills/common/references/data.md"), "utf8")).toBe("first release")
})

test("rejects an untracked link, provider drift, or a dirty shared source", () => {
  const sha = commit()
  linkNativeFixtures()
  expect(() => verifyNative(root, loadRelease(root, sha, "codex", "second"))).toThrow(/tracked/)
  const good = commit(".agents", ".claude")
  const path = join(root, ".agents/skills/common")
  rmSync(path)
  symlinkSync("../../bots/skills/private", path)
  expect(() => verifyNative(root, loadRelease(root, good, "claude", "second"))).toThrow(/destination/)
  expect(() => verifyNative(root, loadRelease(root, commit(".agents", ".claude"), "claude", "second"))).toThrow(
    /destination/,
  )
  git("reset", "--hard", good)
  put("skills/common/references/data.md", "local change")
  expect(() => verifyNative(root, loadRelease(root, good, "claude", "second"))).toThrow(/content/)
})

test("verifies everything exposed by a tracked native skill link", () => {
  linkNativeFixtures()
  put("skills/common/tests/public-fixture.md", "public")
  const release = loadRelease(root, commit(".agents", ".claude"), "claude", "second")
  verifyNative(root, release)

  put(".git/info/exclude", "unreviewed.md\n")
  put("skills/common/unreviewed.md", "worktree-only")
  expect(git("status", "--porcelain", "--untracked-files=all")).toBe("")
  expect(() => verifyNative(root, release)).toThrow(/unreviewed\.md/)
  expect(() => install(root, release)).toThrow(/unreviewed\.md/)
  rmSync(join(root, "skills/common/unreviewed.md"))

  put("skills/common/tests/public-fixture.md", "uncommitted edit")
  expect(() => verifyNative(root, release)).toThrow(/public-fixture\.md/)
  rmSync(join(root, "skills/common/tests/public-fixture.md"))
  expect(() => verifyNative(root, release)).toThrow(/Missing native source entry: .*public-fixture\.md/)
})

test.each(["codex", "claude"] as const)(
  "%s resolves only the public skills from the tracked repository tree",
  provider => {
    const repo = join(import.meta.dir, "../../../..")
    const sha = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
    const release = loadRelease(repo, sha, provider, "public")
    expect(release.skills).toEqual([
      "cloud-skill-probe",
      "diagram-contrast",
      "grilling",
      "json-canvas",
      "mermaid-er-diagram",
      "obsidian-bases",
      "obsidian-markdown",
    ])
    expect(verifyNativeTree(repo, release).size).toBe(release.skills.length * 2)
  },
)
