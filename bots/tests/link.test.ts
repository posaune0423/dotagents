import { afterEach, beforeEach, expect, test } from "bun:test"
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

let fixture: string
let checkout: string
let root: string
let home: string
let source: string
let other: string

beforeEach(() => {
  fixture = mkdtempSync(join(import.meta.dir, "../../node_modules/.bot-links-"))
  checkout = join(fixture, "checkout")
  root = join(fixture, "bot homes")
  home = join(root, "arbitrary folder")
  other = join(root, "other")
  source = join(checkout, "bots/skills/example-private")
  for (const path of [home, other, source]) mkdirSync(path, { recursive: true })
  writeFileSync(join(home, "bot.json"), '{"id":"selected","name":"Desk"}')
  writeFileSync(join(other, "bot.json"), '{"id":"other","name":"Desk"}')
  writeFileSync(join(source, "SKILL.md"), "private skill")
  cpSync(join(import.meta.dir, "../scripts"), join(checkout, "bots/scripts"), { recursive: true, force: true })
  manifest([{ id: "selected", note: "Desk", skills: [{ name: "example-private" }] }])
  expect(Bun.spawnSync(["git", "init", "-q", checkout]).exitCode).toBe(0)
})

afterEach(() => rmSync(fixture, { recursive: true, force: true }))

function manifest(bots: unknown[]) {
  writeFileSync(join(checkout, "bots/manifest.json"), JSON.stringify({ version: 1, bots }))
}

function run(...args: string[]) {
  return Bun.spawnSync([process.execPath, join(checkout, "bots/scripts/link.ts"), ...args, "--bots-root", root])
}

test("previews, links, verifies and unlinks a declared skill in the matching bot home only", () => {
  const link = join(home, "skills/example-private")
  mkdirSync(join(home, "skills"))
  mkdirSync(join(home, ".claude"))
  symlinkSync("../skills", join(home, ".claude/skills"))
  mkdirSync(join(home, ".agents/skills"), { recursive: true })
  writeFileSync(join(home, ".agents/skills/local"), "keep")

  const preview = run("install", "--dry-run")
  expect(preview.exitCode).toBe(0)
  expect(preview.stdout.toString()).toContain(link)
  expect(run("verify").exitCode).toBe(2)
  expect(existsSync(link)).toBe(false)

  expect(run("install").exitCode).toBe(0)
  expect(readlinkSync(link)).toBe(source)
  expect(readlinkSync(join(home, ".claude/skills"))).toBe("../skills")
  expect(readlinkSync(join(home, ".agents/skills/example-private"))).toBe(link)
  expect(existsSync(join(other, "skills"))).toBe(false)
  expect(existsSync(join(other, ".agents"))).toBe(false)
  expect(run("verify").exitCode).toBe(0)
  expect(run("install").stdout.toString()).toContain("No changes.")

  expect(run("uninstall", "--dry-run").exitCode).toBe(0)
  expect(lstatSync(link).isSymbolicLink()).toBe(true)
  expect(run("uninstall", "--bot", "selected").exitCode).toBe(0)
  expect(existsSync(link)).toBe(false)
  expect(existsSync(join(home, ".agents/skills/example-private"))).toBe(false)
  expect(existsSync(join(home, ".agents/skills/local"))).toBe(true)
  expect(readlinkSync(join(home, ".claude/skills"))).toBe("../skills")
  expect(run("uninstall").stdout.toString()).toContain("No changes.")
})

test("leaves unrelated files untouched and refuses conflicting discovery paths", () => {
  const outside = join(fixture, "outside")
  mkdirSync(outside)
  symlinkSync(outside, join(home, ".agents"))
  const result = run("install")
  expect(result.exitCode).toBe(2)
  expect(result.stderr.toString()).toContain("symlink")
  expect(existsSync(join(home, "skills"))).toBe(false)
  expect(existsSync(join(outside, "skills"))).toBe(false)
  expect(run("uninstall").exitCode).toBe(0)
  expect(readlinkSync(join(home, ".agents"))).toBe(outside)
})

test("rejects undeclared and ambiguous IDs and needs no profiles when the manifest is empty", () => {
  expect(run("install", "--bot", "other").exitCode).toBe(2)
  writeFileSync(join(other, "bot.json"), '{"id":"selected","name":"Other Desk"}')
  expect(run("install").stderr.toString()).toContain("exactly one")
  expect(existsSync(join(home, "skills"))).toBe(false)
  manifest([])
  rmSync(root, { recursive: true })
  expect(run("verify").exitCode).toBe(0)
})

test("refuses to install persistent links from a linked checkout", () => {
  const worktree = join(fixture, "disposable")
  for (const args of [
    ["add", "bots"],
    ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "fixture"],
    ["worktree", "add", "-q", "--detach", worktree],
  ])
    expect(Bun.spawnSync(["git", "-C", checkout, ...args]).exitCode).toBe(0)
  const result = Bun.spawnSync([
    process.execPath,
    join(worktree, "bots/scripts/link.ts"),
    "install",
    "--bots-root",
    root,
  ])
  expect(result.exitCode).toBe(2)
  expect(result.stderr.toString()).toContain("main dotagents checkout")
  expect(existsSync(join(home, "skills"))).toBe(false)
})

test("defaults to ~/.orca/bots, not Orca's app data folder", () => {
  const fakeHome = join(fixture, "user home")
  const appData = join(fixture, "app data")
  mkdirSync(join(fakeHome, ".orca"), { recursive: true })
  symlinkSync(root, join(fakeHome, ".orca/bots"))
  mkdirSync(appData)
  const result = Bun.spawnSync([process.execPath, join(checkout, "bots/scripts/link.ts"), "install", "--dry-run"], {
    env: { ...process.env, HOME: fakeHome, ORCA_USER_DATA_PATH: appData },
  })
  expect(result.exitCode).toBe(0)
  expect(result.stdout.toString()).toContain("example-private")
})

test("a batch run skips declared bots with no home here, but an explicit --bot still fails", () => {
  manifest([
    { id: "selected", skills: [{ name: "example-private" }] },
    { id: "elsewhere", skills: [{ name: "example-private" }] },
  ])
  const batch = run("install", "--dry-run")
  expect(batch.exitCode).toBe(0)
  expect(batch.stdout.toString()).toContain("elsewhere: skipped")
  expect(batch.stdout.toString()).toContain("example-private")
  const explicit = run("install", "--dry-run", "--bot", "elsewhere")
  expect(explicit.exitCode).toBe(2)
})
