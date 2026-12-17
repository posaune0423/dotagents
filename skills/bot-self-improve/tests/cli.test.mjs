import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import process from "node:process"
import { test } from "node:test"

const skill = resolve(import.meta.dirname, "..")
const cli = join(skill, "scripts", "self-improve.mjs")
const verifier = resolve(skill, "../../scripts/verify-project-links.sh")
const today = "2026-12-17"

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "bot-self-improve-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  function createBot(name) {
    const bot = join(root, name)
    mkdirSync(bot)
    writeFileSync(join(bot, "bot.json"), JSON.stringify({ id: name }))
    return bot
  }
  return { root, first: createBot("synthetic-a"), second: createBot("synthetic-b") }
}

function call(bot, args, { env = process.env, installed = false, code = 0 } = {}) {
  const script = installed ? ".bot-self-improve/skill/scripts/self-improve.mjs" : cli
  const result = spawnSync(process.execPath, [script, ...args], { cwd: bot, encoding: "utf8", env })
  assert.equal(result.status, code, result.stderr || result.stdout)
  return result.stdout ? JSON.parse(result.stdout) : result.stderr.trim()
}

function record(bot, item, links, proof, closed = today) {
  return call(bot, ["record", "--item", String(item), "--closed", closed, "--links", links, "--proof", proof], {
    installed: true,
  })
}

test("opt in, dry-run and rollback through the bot's own entry point", t => {
  const { first } = fixture(t)
  assert.deepEqual(call(first, ["install", "--dry-run"]), { status: "would-install" })
  assert.equal(existsSync(join(first, ".bot-self-improve")), false)
  assert.match(call(first, ["run", "--as-of", today], { code: 1 }), /opted in/)
  assert.deepEqual(call(first, ["install"]), { status: "installed" })
  assert.deepEqual(call(first, ["install"]), { status: "already-installed" })
  assert.equal(call(first, ["run", "--as-of", today], { installed: true }).status, "no-op")
  record(first, 1, "manual-pass", "first-delivery")
  assert.deepEqual(call(first, ["rollback", "--dry-run"]), { status: "would-roll-back" })
  assert.deepEqual(call(first, ["rollback"]), { status: "rolled-back" })
  assert.deepEqual(call(first, ["rollback"]), { status: "already-rolled-back" })
  assert.equal(existsSync(join(first, ".bot-self-improve", "skill")), false)
  assert.match(call(first, ["run", "--as-of", today], { code: 1 }), /opted in/)
  call(first, ["install"])
  assert.equal(call(first, ["run", "--as-of", today]).metrics.closedItems, 1)
})

test("propose reuse of the existing verifier and a skill edit on independent closed items", t => {
  const { root, first, second } = fixture(t)
  call(first, ["install"])
  call(second, ["install"])
  assert.equal(record(first, 1, "manual-pass", "after-feedback").status, "recorded")
  assert.equal(record(first, 1, "manual-pass", "after-feedback").status, "already-recorded")
  record(first, 9, "manual-pass", "after-feedback", "2026-11-17")
  record(first, 10, "manual-pass", "after-feedback", "2026-12-18")
  record(second, 1, "script-pass", "first-delivery")
  record(second, 2, "script-pass", "first-delivery")
  record(second, 3, "unknown", "unknown")

  const run = ["run", "--as-of", today]
  assert.equal(call(first, run).status, "no-op")
  record(first, 2, "manual-pass", "after-feedback")
  const dry = call(first, [...run, "--dry-run"])
  assert.equal(dry.status, "would-propose")
  assert.equal(existsSync(join(first, ".bot-self-improve", "proposals")), false)
  const result = call(first, run, { installed: true })
  assert.equal(result.status, "proposed")
  assert.deepEqual(
    result.proposals.map(p => p.kind),
    ["script", "skill"],
  )
  assert.deepEqual(result.proposals, dry.proposals)
  assert.equal(result.proposals[0].verify.script, "scripts/verify-project-links.sh")
  assert.equal(result.proposals[1].evidence.matchingItems, 2)
  assert.equal(result.proposals[1].nextRun.rate.numerator, "proofAfterFeedback")
  assert.equal(result.metrics.closedItems, 2)
  assert.equal(call(first, run).status, "no-op")
  const applied = [
    "applied",
    "--proposal",
    result.proposals[1].id,
    "--as-of",
    today,
    "--synthetic-cases",
    "3",
    "--before-pass",
    "1",
    "--after-pass",
    "3",
  ]
  assert.match(call(first, [...applied.slice(0, -1), "4"], { code: 1 }), /synthetic.*counts/i)
  assert.match(call(second, applied, { code: 1 }), /saved proposal/i)
  assert.equal(call(first, applied).status, "applied-recorded")
  assert.equal(call(first, applied).status, "already-applied")
  assert.deepEqual(call(first, run).comparisons, [
    {
      proposal: result.proposals[1].id,
      status: "review-synthetic-comparison",
      appliedOn: today,
      cases: 3,
      beforePassed: 1,
      afterPassed: 3,
    },
  ])
  record(first, 3, "manual-pass", "after-feedback")
  assert.equal(call(first, run).status, "no-op")
  const control = call(second, run)
  assert.equal(control.status, "no-op")
  assert.equal(control.metrics.linkChecksPassed, 2)
  assert.equal(control.metrics.linkChecksUnknown, 1)
  assert.equal(control.metrics.closedItems, 3)
  assert.equal(existsSync(join(second, ".bot-self-improve", "proposals")), false)

  const project = join(root, "linked-project")
  for (const folder of ["skills/sample", "commands", "rules"]) {
    mkdirSync(join(project, ".agents", folder), { recursive: true })
  }
  writeFileSync(join(project, ".agents/skills/sample/SKILL.md"), "# Synthetic")
  for (const host of [".cursor", ".claude", ".codex"]) {
    mkdirSync(join(project, host))
    for (const folder of ["skills", "commands", "rules"]) {
      symlinkSync(`../.agents/${folder}`, join(project, host, folder))
    }
  }
  const proposedScript = resolve(skill, "../..", result.proposals[0].verify.script)
  assert.equal(proposedScript, verifier)
  const verifyLinks = () => spawnSync("bash", [proposedScript, "--target", project], { encoding: "utf8" })
  assert.match(verifyLinks().stdout, /All checks passed/)
  rmSync(join(project, ".codex", "skills"))
  assert.equal(verifyLinks().status, 1)
})

test("reject conflicting evidence, arbitrary text, and a shared evidence directory", t => {
  const { first, second } = fixture(t)
  call(first, ["install"])
  call(second, ["install"])
  record(first, 1, "manual-pass", "first-delivery")
  const args = ["record", "--item", "1", "--closed", today, "--links", "script-pass", "--proof", "first-delivery"]
  assert.match(call(first, args, { code: 1 }), /different evidence/)
  args[4] = "DISCARD_THIS_UNTRUSTED_TEXT"
  const error = call(first, args, { code: 1 })
  assert.match(error, /invalid evidence/i)
  assert.doesNotMatch(error, /DISCARD_THIS/)
  symlinkSync(join(first, ".bot-self-improve", "evidence"), join(second, ".bot-self-improve", "evidence"))
  assert.match(call(second, ["run", "--as-of", today], { code: 1 }), /real directory/)
})

test("doctor distinguishes a missing CLI, install, capability, and version drift", t => {
  const { root } = fixture(t)
  const bin = join(root, "bin")
  const codex = join(root, "codex")
  const claude = join(root, "claude")
  const env = { PATH: bin, HOME: root, CODEX_HOME: codex, CLAUDE_CONFIG_DIR: claude, DOCTOR_FIXTURE: root }
  mkdirSync(bin)
  const missing = call(root, ["doctor"], { env, code: 1 })
  assert.deepEqual(missing.hosts, {
    codex: { status: "cli-unavailable" },
    claude: { status: "missing" },
    antigravity: { status: "cli-unavailable" },
  })

  const plugin = "pstack-orca"
  const id = `${plugin}@${plugin}`
  const codexPath = join(codex, "plugins/cache", plugin, plugin, "0.1.5")
  const claudePath = join(claude, "plugins/cache", plugin, plugin, "0.1.5")
  const agyPath = join(root, ".gemini/config/plugins", plugin)
  function write(path, value) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(value))
  }
  for (const [host, path, version, manifest] of [
    ["codex", codexPath, "0.1.5", ".claude-plugin/plugin.json"],
    ["claude", claudePath, "0.1.5", ".claude-plugin/plugin.json"],
    ["agy", agyPath, "0.1.0", "plugin.json"],
  ]) {
    const entry = { name: plugin, enabled: true, installed: true, version, path }
    write(join(path, manifest), { name: plugin, version })
    for (const skillName of [
      "poteto-mode",
      "reflect",
      "brainmaxxing-ruminate",
      "brainmaxxing-meditate",
      "principle-build-the-lever",
      "principle-encode-lessons-in-structure",
    ])
      write(join(path, "skills", skillName, "SKILL.md"), "synthetic")
    for (const support of [
      "docs/harness/runtime.md",
      "skills/poteto-mode/worker.md",
      "vendor/lauren/brainmaxxing/.agents/skills/ruminate/SKILL.md",
      "vendor/lauren/brainmaxxing/.agents/skills/meditate/SKILL.md",
    ])
      write(join(path, support), "synthetic")
    if (host === "claude") continue
    write(join(root, `${host}.json`), host === "codex" ? { installed: [entry] } : [entry])
    writeFileSync(join(bin, host), `#!/bin/sh\n/bin/cat "$DOCTOR_FIXTURE/${host}.json"\n`, { mode: 0o700 })
  }
  const registry = join(claude, "plugins/installed_plugins.json")
  const configureClaude = path =>
    write(registry, { plugins: { [id]: [{ installPath: path, version: "0.1.5", scope: "user" }] } })
  configureClaude(claudePath)
  write(join(claude, "plugins/known_marketplaces.json"), { [plugin]: {} })
  write(join(claude, "settings.json"), { enabledPlugins: { [id]: true } })
  const ready = call(root, ["doctor"], { env })
  assert.equal(ready.status, "ready")
  assert.equal(ready.versionDrift, true)
  assert.equal(ready.hosts.antigravity.version, "0.1.0")
  assert.equal(ready.hosts.claude.version, "0.1.5")
  const canonical = join(root, "shared-plugin-copy")
  const registeredAlias = join(root, "registered-plugin-alias")
  renameSync(claudePath, canonical)
  symlinkSync(canonical, claudePath)
  symlinkSync(canonical, registeredAlias)
  configureClaude(registeredAlias)
  assert.equal(call(root, ["doctor"], { env }).hosts.claude.status, "ready")
  rmSync(join(codexPath, "skills", "reflect", "SKILL.md"))
  configureClaude(codexPath)
  const incomplete = call(root, ["doctor"], { env, code: 1 })
  assert.deepEqual(incomplete.hosts.codex.missingCapabilities, ["reflect"])
  assert.equal(incomplete.hosts.claude.status, "registered-path-unverified")
  assert.deepEqual(incomplete.hosts.claude.missingCapabilities, [])
  assert.doesNotMatch(JSON.stringify(incomplete), /bot-self-improve-/)
})
