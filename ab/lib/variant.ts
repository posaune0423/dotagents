// A variant is one version of the global agent configuration: the instructions file,
// skills, commands, rules and subagent definitions that scripts/link-dotagents.sh links
// into a home directory. This module resolves a spec to a source tree and lays that tree
// out as a home directory.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

const MANAGED = ["skills", "commands", "rules", "claude", "codex"]
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 1 << 28 }).trim()

function copyTree(from: string, to: string) {
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true })
}

function exportRef(repoRoot: string, ref: string, dest: string) {
  const present = MANAGED.filter(dir => git(repoRoot, "ls-tree", "--name-only", ref, dir) !== "")
  const archive = execFileSync("git", ["-C", repoRoot, "archive", ref, ...present], { maxBuffer: 1 << 30 })
  execFileSync("tar", ["-x", "-C", dest], { input: archive })
}

function exportCheckout(dir: string, dest: string) {
  let files = null
  try {
    files = execFileSync("git", ["-C", dir, "ls-files", "-z", "-co", "--exclude-standard", "--", ...MANAGED], {
      encoding: "utf8",
      maxBuffer: 1 << 28,
    })
      .split("\0")
      .filter(Boolean)
  } catch {
    // Not a git checkout: copy the managed directories as they are.
  }
  if (!files) {
    for (const name of MANAGED)
      if (fs.existsSync(path.join(dir, name))) copyTree(path.join(dir, name), path.join(dest, name))
    return
  }
  for (const rel of files) {
    const from = path.join(dir, rel)
    if (!fs.existsSync(from) && !fs.lstatSync(from, { throwIfNoEntry: false })) continue
    fs.mkdirSync(path.dirname(path.join(dest, rel)), { recursive: true })
    fs.cpSync(from, path.join(dest, rel), { verbatimSymlinks: true })
  }
}

function treeHash(root: string) {
  const hash = createHash("sha256")
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(dir, entry.name)
      hash.update(path.relative(root, full) + "\0")
      if (entry.isSymbolicLink()) hash.update("-> " + fs.readlinkSync(full))
      else if (entry.isDirectory()) walk(full)
      else hash.update(fs.readFileSync(full))
    }
  }
  walk(root)
  return hash.digest("hex").slice(0, 16)
}

/**
 * Spec grammar: `<base>[,instructions=<file>][,skills=<dir>]`
 *   base: a git ref of this repository, or a path to a checkout of it.
 * Shortcuts: a bare file path means `HEAD,instructions=<file>`; a bare directory of
 * skills (children with SKILL.md) means `HEAD,skills=<dir>`.
 */
export function resolveVariant(spec: string, { repoRoot, dest }: { repoRoot: string; dest: string }) {
  const [head, ...rest] = spec.split(",")
  const overrides = Object.fromEntries(rest.map(part => part.split(/=(.*)/s).slice(0, 2)))
  for (const key of Object.keys(overrides))
    if (!["instructions", "skills"].includes(key)) throw new Error(`unknown variant override: ${key}`)

  let base = head
  if (fs.existsSync(head)) {
    const stat = fs.statSync(head)
    const isCheckout =
      stat.isDirectory() &&
      (fs.existsSync(path.join(head, "codex", "AGENTS.md")) || fs.existsSync(path.join(head, "skills")))
    if (stat.isFile()) {
      overrides.instructions = head
      base = "HEAD"
    } else if (!isCheckout) {
      overrides.skills = head
      base = "HEAD"
    }
  }

  fs.mkdirSync(dest, { recursive: true })
  let describe
  if (fs.existsSync(base) && fs.statSync(base).isDirectory()) {
    exportCheckout(path.resolve(base), dest)
    describe = `checkout ${path.resolve(base)}`
  } else {
    const sha = git(repoRoot, "rev-parse", "--verify", `${base}^{commit}`)
    exportRef(repoRoot, sha, dest)
    describe = `${base} (${sha.slice(0, 7)})`
  }

  if (overrides.instructions) {
    const text = fs.readFileSync(overrides.instructions)
    fs.mkdirSync(path.join(dest, "codex"), { recursive: true })
    fs.mkdirSync(path.join(dest, "claude"), { recursive: true })
    fs.writeFileSync(path.join(dest, "codex", "AGENTS.md"), text)
    fs.rmSync(path.join(dest, "claude", "CLAUDE.md"), { force: true })
    fs.writeFileSync(path.join(dest, "claude", "CLAUDE.md"), text)
    describe += ` + instructions ${overrides.instructions}`
  }
  if (overrides.skills) {
    fs.rmSync(path.join(dest, "skills"), { recursive: true, force: true })
    copyTree(path.resolve(overrides.skills), path.join(dest, "skills"))
    describe += ` + skills ${overrides.skills}`
  }
  return { spec, describe, src: dest, hash: treeHash(dest) }
}

/**
 * Lay a variant out the way link-dotagents.sh does for a real home:
 *   ~/.agents/{skills,commands,rules}, ~/.claude/{CLAUDE.md,agents,skills,commands,rules},
 *   ~/.codex/{AGENTS.md,agents,skills,prompts}.
 * Files are copied, so nothing in the run can reach back into a checkout.
 * Hooks and settings.json are left out: they are machine-local and not part of what is measured.
 */
export function materializeHome(src: string, home: string) {
  const from = (...p: string[]) => path.join(src, ...p)
  const to = (...p: string[]) => path.join(home, ...p)
  const copyIf = (a: string, b: string) => {
    if (fs.existsSync(a)) copyTree(a, b)
    else fs.mkdirSync(b, { recursive: true })
  }
  for (const dir of [".agents", ".claude", ".codex"]) fs.mkdirSync(to(dir), { recursive: true })
  for (const name of ["skills", "commands", "rules"]) copyIf(from(name), to(".agents", name))

  if (fs.existsSync(from("claude", "CLAUDE.md")))
    fs.writeFileSync(to(".claude", "CLAUDE.md"), fs.readFileSync(from("claude", "CLAUDE.md")))
  copyIf(from("claude", "agents"), to(".claude", "agents"))
  copyIf(from("rules"), to(".claude", "rules"))
  fs.symlinkSync("../.agents/skills", to(".claude", "skills"))
  fs.symlinkSync("../.agents/commands", to(".claude", "commands"))

  if (fs.existsSync(from("codex", "AGENTS.md")))
    fs.writeFileSync(to(".codex", "AGENTS.md"), fs.readFileSync(from("codex", "AGENTS.md")))
  copyIf(from("codex", "agents"), to(".codex", "agents"))
  fs.symlinkSync("../.agents/skills", to(".codex", "skills"))
  fs.symlinkSync("../.agents/commands", to(".codex", "prompts"))
}
