import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, posix } from "node:path"

export const repository = "posaune0423/dotagents"
export const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const shaPattern = /^[0-9a-f]{40}$/
export const discoveryPaths = { codex: ".agents/skills", claude: ".claude/skills" } as const
export type Provider = keyof typeof discoveryPaths

const catalogPath = "skills/cloud-skills/catalog.json"
const filePattern = /^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/
const probeName = "cloud-skill-probe"
const probePath = `skills/cloud-skills/${probeName}`
const originalProbePath = "skills/cloud-skills/probe"
const reasons = ["dependency", "orca", "mac", "account", "side-effect", "personal", "operator"] as const
type Reason = (typeof reasons)[number]
type Available = { files: string[]; requires?: string[]; tools?: string[] }
type Definition = Available | { held: Reason[] }
type File = { path: string; data: Buffer }
type Release = {
  provider: Provider
  sha: string
  revision: string
  skills: string[]
  files: File[]
  tools: string[]
  sources: Map<string, string>
}
type GitEntry = { mode: string; oid: string; path: string }

export function git(root: string, ...args: string[]) {
  return execFileSync("git", ["--no-replace-objects", "-C", root, ...args], { stdio: ["ignore", "pipe", "pipe"] })
}

function entries(root: string, sha: string, paths: string[], includeDirectories = false): GitEntry[] {
  return git(root, "ls-tree", includeDirectories ? "-rzt" : "-rz", "--full-tree", sha, "--", ...paths)
    .toString()
    .split("\0")
    .filter(Boolean)
    .map(row => {
      const separator = row.indexOf("\t")
      const path = row.slice(separator + 1)
      const [mode, , oid] = row.slice(0, separator).split(" ")
      return { mode, oid, path }
    })
}

function blob(root: string, entry: GitEntry) {
  if (!isRegularBlob(entry.mode)) {
    throw new Error(`Expected a regular Git file: ${entry.path}`)
  }
  return readGitBlob(root, entry)
}

function isRegularBlob(mode: string) {
  return mode === "100644" || mode === "100755"
}

function blobId(data: Buffer) {
  return createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex")
}

function readGitBlob(root: string, { oid, path }: GitEntry) {
  // A successful Git subprocess can still return incomplete output.
  for (let attempt = 0; attempt < 2; attempt++) {
    const data = git(root, "cat-file", "blob", oid)
    if (blobId(data) === oid) return data
  }
  throw new Error(`Git blob contents do not match the object ID: ${path}`)
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Invalid skill catalog object")
  return value as Record<string, unknown>
}

function list(value: unknown, pattern: RegExp): string[] {
  if (
    !Array.isArray(value) ||
    value.some(item => typeof item !== "string" || !pattern.test(item)) ||
    new Set(value).size !== value.length
  ) {
    throw new Error("Invalid skill catalog list")
  }
  return value as string[]
}

function definitions(value: unknown) {
  const result = new Map<string, Definition>()
  for (const [name, raw] of Object.entries(object(value))) {
    if (!slug.test(name) || name === probeName) throw new Error("Invalid skill catalog name")
    const definition = object(raw)
    if ("held" in definition) {
      result.set(name, { held: list(definition.held, new RegExp(`^(?:${reasons.join("|")})$`)) as Reason[] })
      continue
    }
    const files = list(definition.files, filePattern)
    if (!files.includes("SKILL.md")) throw new Error(`Missing SKILL.md in the catalog for ${name}`)
    result.set(name, {
      files,
      requires: list(definition.requires ?? [], slug),
      tools: list(definition.tools ?? [], slug),
    })
  }
  return result
}

function assertCoverage(paths: GitEntry[], directory: string, catalog: Map<string, Definition>) {
  const skillNames = new Set(
    paths
      .filter(
        entry =>
          entry.path.startsWith(`${directory}/`) &&
          entry.path.slice(directory.length + 1).split("/").length === 2 &&
          entry.path.endsWith("/SKILL.md"),
      )
      .map(entry => entry.path.slice(directory.length + 1).split("/")[0]),
  )
  for (const name of skillNames) {
    if (!catalog.has(name)) throw new Error(`Unclassified skill: ${directory}/${name}`)
  }
  for (const name of catalog.keys()) {
    if (!skillNames.has(name)) throw new Error(`Catalog skill missing from Git: ${directory}/${name}`)
  }
}

function readPackage(root: string, source: string, name: string, definition: Available, paths: GitEntry[]) {
  const packagePaths = paths.filter(entry => entry.path.startsWith(`${source}/`))
  const approved = new Set(definition.files)
  for (const entry of packagePaths) {
    const relative = entry.path.slice(source.length + 1)
    if (!approved.has(relative) && !relative.startsWith("tests/")) {
      throw new Error(`Unclassified package file: ${entry.path}`)
    }
  }
  return definition.files.map(relative => {
    const entry = packagePaths.find(entry => entry.path === `${source}/${relative}`)
    if (!entry) throw new Error(`Missing package file: ${source}/${relative}`)
    return { path: `${name}/${relative}`, data: blob(root, entry) }
  })
}

function assertReferences(files: File[]) {
  const supplied = new Set(files.map(file => file.path))
  for (const { path, data } of files.filter(file => file.path.endsWith(".md"))) {
    for (const [, target] of data.toString().matchAll(/\]\(([^\s)#]+)(?:#[^\s)]*)?\)/g)) {
      if (!/^(?:\.\.?\/|references\/|scripts\/|assets\/)/.test(target)) continue
      const resolved = posix.join(posix.dirname(path), target).replace(/\/$/, "")
      const isFile = !target.endsWith("/") && supplied.has(resolved)
      if (!isFile && !files.some(file => file.path.startsWith(`${resolved}/`))) {
        throw new Error(`Missing skill reference from ${path}: ${target}`)
      }
    }
  }
}

function fingerprint(files: File[]) {
  const manifest = files.map(({ path, data }) => [path, createHash("sha256").update(data).digest("hex")])
  return createHash("sha256").update(JSON.stringify(manifest)).digest("hex")
}

export function loadRelease(root: string, sha: string, provider: Provider, bot: string): Release {
  if (!shaPattern.test(sha) || !slug.test(bot)) throw new Error("Expected a Git commit SHA and Bot slug")
  if (git(root, "rev-parse", "--verify", `${sha}^{commit}`).toString().trim() !== sha) {
    throw new Error("Expected a Git commit SHA, not a tag object")
  }
  const paths = entries(root, sha, ["skills", "bots/skills"])
  const catalogEntry = paths.find(entry => entry.path === catalogPath)
  if (!catalogEntry) throw new Error("Cloud skill catalog missing from Git commit")
  const catalog = object(JSON.parse(blob(root, catalogEntry).toString()))
  const shared = definitions(catalog.shared)
  const botOnly = definitions(catalog.botOnly)
  assertCoverage(paths, "skills", shared)
  assertCoverage(paths, "bots/skills", botOnly)
  const botOffers = new Map<string, string[]>()
  for (const [scope, names] of Object.entries(object(catalog.botOffers))) {
    if (!slug.test(scope)) throw new Error("Invalid Bot scope in the cloud skill catalog")
    botOffers.set(scope, list(names, slug))
  }
  for (const names of botOffers.values()) {
    for (const name of names) {
      const definition = botOnly.get(name)
      if (!definition || "held" in definition || shared.has(name)) throw new Error(`Invalid Bot skill offer: ${name}`)
    }
  }
  const selected = new Map<string, Available>()
  for (const [name, definition] of shared) {
    if (!("held" in definition)) selected.set(name, definition)
  }
  const scoped = botOffers.get(bot) ?? []
  for (const name of scoped) selected.set(name, botOnly.get(name) as Available)
  const probeSources = [probePath, originalProbePath].filter(source =>
    paths.some(entry => entry.path === `${source}/SKILL.md`),
  )
  if (probeSources.length !== 1) throw new Error("Expected one cloud-skill-probe source in the public release")
  const probeFiles = ["SKILL.md", "references/result.md"]
  if (paths.some(entry => entry.path === `${probeSources[0]}/agents/openai.yaml`)) {
    probeFiles.push("agents/openai.yaml")
  }
  selected.set(probeName, { files: probeFiles })
  const skills = [...selected.keys()].sort()
  const tools = new Set<string>()
  const sources = new Map<string, string>()
  const files = skills.flatMap(name => {
    const definition = selected.get(name)!
    for (const requirement of definition.requires ?? []) {
      if (!selected.has(requirement)) throw new Error(`Missing skill dependency for ${name}: ${requirement}`)
    }
    for (const tool of definition.tools ?? []) tools.add(tool)
    const source =
      name === probeName ? probeSources[0] : scoped.includes(name) ? `bots/skills/${name}` : `skills/${name}`
    sources.set(name, source)
    return readPackage(root, source, name, definition, paths)
  })
  assertReferences(files)
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return { sha, provider, skills, revision: `${sha}.${fingerprint(files)}`, files, tools: [...tools].sort(), sources }
}

export function verifyNativeTree(root: string, release: Release) {
  const expected = new Map<string, string>()
  for (const directory of Object.values(discoveryPaths)) {
    for (const [name, source] of release.sources) {
      expected.set(`${directory}/${name}`, posix.relative(directory, source))
    }
  }
  const tracked = entries(root, release.sha, Object.values(discoveryPaths))
  if (tracked.length !== expected.size) throw new Error("Incomplete or unexpected tracked native skill links")
  for (const entry of tracked) {
    const { path, mode } = entry
    if (mode !== "120000" || expected.get(path) !== readGitBlob(root, entry).toString()) {
      throw new Error(`Invalid tracked native skill destination: ${path}`)
    }
  }
  return expected
}

export function verifyNative(root: string, release: Release) {
  const targets = verifyNativeTree(root, release)
  for (const directory of Object.values(discoveryPaths)) {
    for (const part of [dirname(directory), directory]) {
      if (!lstatSync(join(root, part), { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error(`Invalid native skill directory: ${part}`)
      }
    }
    const actual = readdirSync(join(root, directory)).sort()
    if (actual.join("\0") !== release.skills.join("\0")) {
      throw new Error(`Unexpected native skill entries: ${directory}`)
    }
  }
  for (const [path, target] of targets) {
    const link = join(root, path)
    if (!lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() || readlinkSync(link) !== target) {
      throw new Error(`Invalid native skill destination: ${path}`)
    }
  }
  verifyNativeSources(realpathSync(root), release)
}

function verifyNativeSources(root: string, release: Release) {
  const sources = [...release.sources.values()]
  const expected = new Map<string, GitEntry>()
  for (const entry of entries(root, release.sha, sources, true)) {
    if (sources.some(source => entry.path === source || entry.path.startsWith(`${source}/`))) {
      expected.set(entry.path, entry)
    }
  }

  function scan(path: string) {
    const target = join(root, path)
    const entry = expected.get(path)
    if (!entry) throw new Error(`Unexpected native source entry: ${path}`)
    expected.delete(path)
    const info = lstatSync(target)
    if (entry.mode === "040000" && info.isDirectory()) {
      for (const name of readdirSync(target)) scan(posix.join(path, name))
    } else if (!isRegularBlob(entry.mode) || !info.isFile() || blobId(readFileSync(target)) !== entry.oid) {
      throw new Error(`Native skill content mismatch: ${path}`)
    }
  }

  for (const source of sources) {
    const target = join(root, source)
    if (realpathSync(target) !== target) throw new Error(`Invalid native source directory: ${source}`)
    scan(source)
  }
  const missing = expected.keys().next()
  if (!missing.done) throw new Error(`Missing native source entry: ${missing.value}`)
}

function checkInstalled(directory: string, files: File[], digest: string) {
  const marker = join(directory, ".cloud-skills")
  if (!lstatSync(marker, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("The existing provider skills directory is not managed by cloud-skills")
  }
  if (readFileSync(marker, "utf8") !== `${digest}\n`) {
    throw new Error("A different release is installed. Start a fresh checkout for the selected release")
  }
  const found: string[] = []
  function scan(relative: string) {
    for (const entry of readdirSync(join(directory, relative), { withFileTypes: true })) {
      const path = posix.join(relative, entry.name)
      if (entry.isDirectory()) scan(path)
      else if (entry.isFile()) found.push(path)
      else throw new Error(`Installed skill content mismatch: ${path}`)
    }
  }
  scan("")
  if (found.length !== files.length + 1 || files.some(({ path }) => !found.includes(path))) {
    throw new Error("Installed skill file list mismatch")
  }
  for (const { path, data } of files) {
    if (!readFileSync(join(directory, path)).equals(data)) throw new Error(`Installed skill content mismatch: ${path}`)
  }
}

export function install(root: string, release: Release) {
  if (entries(root, release.sha, Object.values(discoveryPaths)).length > 0) {
    verifyNative(root, release)
    return "already-current"
  }
  const destination = join(root, discoveryPaths[release.provider])
  const parent = dirname(destination)
  ensureProviderDirectory(parent)
  const digest = release.revision.split(".")[1]
  const existing = lstatSync(destination, { throwIfNoEntry: false })
  if (existing) {
    if (!existing.isDirectory()) throw new Error("Provider skills path is a symlink or not a directory")
    checkInstalled(destination, release.files, digest)
    return "already-current"
  }
  const staged = mkdtempSync(join(parent, ".cloud-skills-"))
  try {
    populateSnapshot(staged, release.files, digest)
    renameSync(staged, destination)
  } finally {
    rmSync(staged, { recursive: true, force: true })
  }
  return "installed"
}

function ensureProviderDirectory(directory: string) {
  const info = lstatSync(directory, { throwIfNoEntry: false })
  if (info && !info.isDirectory()) throw new Error("Provider settings path is a symlink or not a directory")
  if (!info) mkdirSync(directory)
}

function populateSnapshot(directory: string, files: File[], digest: string) {
  for (const { path, data } of files) {
    const target = join(directory, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, data, { flag: "wx" })
  }
  writeFileSync(join(directory, ".cloud-skills"), `${digest}\n`)
  checkInstalled(directory, files, digest)
}

export function installWorkspace(root: string, workspaceRoot: string, release: Release) {
  const workspace = realpathSync(workspaceRoot)
  const canonicalRoot = realpathSync(root)
  if (canonicalRoot !== join(workspace, "dotagents") || workspace === realpathSync(homedir())) {
    throw new Error("Expected a dedicated workspace with dotagents as its direct child")
  }
  for (let ancestor = workspace; ; ancestor = dirname(ancestor)) {
    if (lstatSync(join(ancestor, ".git"), { throwIfNoEntry: false })) {
      throw new Error("Expected a dedicated workspace outside any Git checkout")
    }
    if (ancestor === dirname(ancestor)) break
  }
  if (
    readdirSync(workspace, { withFileTypes: true }).some(
      entry => entry.name !== "dotagents" && entry.name !== ".agents" && !entry.isFile(),
    )
  ) {
    throw new Error("Expected a dedicated workspace containing only the dotagents checkout")
  }
  if (release.provider !== "codex" || [...release.sources.values()].some(source => source.startsWith("bots/"))) {
    throw new Error("Workspace installation is limited to public Codex skills")
  }

  const destination = join(workspace, discoveryPaths.codex)
  const parent = dirname(destination)
  ensureProviderDirectory(parent)
  if (lstatSync(join(parent, ".git"), { throwIfNoEntry: false })) {
    throw new Error("Expected a dedicated workspace without a Git checkout in .agents")
  }
  const digest = release.revision.split(".")[1]
  const existing = lstatSync(destination, { throwIfNoEntry: false })
  if (existing) {
    const target = existing.isSymbolicLink() ? readlinkSync(destination) : ""
    const snapshot = join(parent, target)
    if (
      !/^\.cloud-skills-[a-zA-Z0-9]{6}$/.test(target) ||
      !lstatSync(snapshot, { throwIfNoEntry: false })?.isDirectory()
    ) {
      throw new Error("The existing workspace skills path is not managed by cloud-skills")
    }
    checkInstalled(snapshot, release.files, digest)
    return "already-current"
  }

  const snapshot = mkdtempSync(join(parent, ".cloud-skills-"))
  try {
    populateSnapshot(snapshot, release.files, digest)
    chmodSync(snapshot, 0o755)
    symlinkSync(basename(snapshot), destination)
  } catch (error) {
    rmSync(snapshot, { recursive: true, force: true })
    throw error
  }
  return "installed"
}
