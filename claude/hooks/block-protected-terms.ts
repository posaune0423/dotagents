#!/usr/bin/env bun
import { Buffer } from "node:buffer"
import { accessSync, constants, lstatSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import { cwd, env, stdout } from "node:process"

const config = join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "dotagents")
const unknown = "\0"
const maxFileSize = 16 * 1024 * 1024
const blocked = "公開・記録する内容に使用できない名称が含まれています。仕事用に置き換えてから再実行してください。"
const bashSyntax =
  "Bash コマンドを解析できません。コマンドの構文と shfmt のインストールを確認してから再実行してください。"
const hookInput = "フックへの入力を読み取れません。Bash ツールからコマンドを再実行してください。"
const termsFile = "blocked-terms を読み取れません。設定ファイルの読み取り権限を確認してから再実行してください。"
const indexDiff = "コミットする Git 差分"
const stageFirst = "別の呼び出しで対象ファイルをステージしてから再実行してください。"
const staticText = "確認できない箇所を固定の文字列で指定してから再実行してください。"

type Fields = Record<string, unknown>
function isObject(v: unknown): v is Fields {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}
function fields(v: unknown): Fields {
  if (!isObject(v)) throw bashSyntax
  return v
}
function nodes(v: unknown): Fields[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || !v.every(isObject)) throw bashSyntax
  return v
}
function literal(v: unknown): string {
  if (typeof v !== "string") throw bashSyntax
  return v
}
type Context = {
  source: Buffer
  functions: Set<string>
  terms: string[]
  allowedRepos: () => Set<string>
  pendingIndex: PendingIndex
  files: Map<string, string[]>
  variables: Map<string, string>
  opaqueFiles?: boolean
  concurrentFiles?: boolean
  unmodeledControlFlow?: boolean
  shellChanged?: boolean
  repoSelectionChanged?: boolean
}
type Git = ReturnType<typeof gitInvocation>
type Payload = ReturnType<typeof payload>
type Staging = { read: Git["read"]; paths: string[]; trackedOnly: boolean; force: boolean } | { reason: Payload }
type PendingIndex = Map<string, Staging[]>
function deny(reason: string) {
  stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    }) + "\n",
  )
}

// Use the shell AST to preserve quoted arguments and distinguish commands from message text.
function text(parts: unknown, context: Context, quoted = false): string {
  return nodes(parts)
    .map(part => {
      switch (part.Type) {
        case "Lit":
          return literal(part.Value).replace(quoted ? /\\([\\`"$\n])/g : /\\(.)/gs, (_, ch: string) =>
            ch === "\n" ? "" : ch,
          )
        case "SglQuoted":
          return part.Dollar ? unknown : literal(part.Value ?? "")
        case "DblQuoted":
          return text(part.Parts, context, true)
        case "ParamExp": {
          if (part.Excl || part.Length || part.Width || part.Index || part.Slice || part.Repl || part.Names || part.Exp)
            return unknown
          const value = context.shellChanged ? undefined : context.variables.get(literal(fields(part.Param).Value))
          return value !== undefined && (quoted || /^[\w./:@%+-]+$/.test(value)) ? value : unknown
        }
        case "CmdSubst": {
          const output = literalSubstitution(part, context)
          // Unquoted output can change the argument list through splitting or globbing.
          return quoted || /^[\w./:@%+-]+$/.test(output) ? output : unknown
        }
        default:
          return unknown
      }
    })
    .join("")
}

// Collect option values and positional operands without splitting shell words again.
function options(
  args: string[],
  valued: Set<string>,
  switches = "",
  files?: { flags: Set<string>; words: Map<string, string> },
) {
  const values: [string, string | undefined][] = []
  const flags = new Set<string>()
  const operands = []
  const optionValue = (key: string, arg: string | undefined, start = 0) => {
    if (arg === undefined) return
    const value = files?.flags.has(key) ? (files.words.get(arg) ?? arg) : arg
    return value === unknown ? unknown : value.slice(start)
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === "--") {
      operands.push(...args.slice(i + 1))
      break
    }
    if (arg.startsWith("--")) {
      const [key] = arg.split("=", 1)
      flags.add(key)
      if (valued.has(key))
        values.push([key, key === arg ? optionValue(key, args[++i]) : optionValue(key, arg, key.length + 1)])
    } else if (arg.startsWith("-") && arg !== "-") {
      for (let j = 1; j < arg.length; j++) {
        const key = "-" + arg[j]
        flags.add(key)
        if (valued.has(key)) {
          values.push([key, j + 1 < arg.length ? optionValue(key, arg, j + 1) : optionValue(key, args[++i])])
          break
        }
        if (!switches.includes(arg[j])) break
      }
    } else {
      operands.push(arg)
    }
  }
  return { values, flags, operands }
}

const commitText = new Set(["-m", "--message"])
const commitFiles = new Set(["-F", "--file", "-t", "--template"])
const commitRefs = new Set(["-C", "--reuse-message", "-c", "--reedit-message", "--fixup", "--squash"])
const commitOptions = new Set([...commitText, ...commitFiles, ...commitRefs, "--author", "--date", "--trailer"])
const ghFiles = new Set(["-F", "--body-file", "--template", "--file"])
const ghText = new Set(["-b", "--body", "-t", "--title", "--comment"])
const ghRepoOptions = new Set(["-R", "--repo"])
const ghOptions = new Set([...ghFiles, ...ghText, ...ghRepoOptions])
const branchOptions = new Set(["-b", "-B"])
const switchOptions = new Set(["-c", "-C", "--create", "--force-create", "--orphan"])
const gitGlobalValues = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"])
const addSwitches = new Set([
  "-A",
  "--all",
  "--no-ignore-removal",
  "-u",
  "--update",
  "-f",
  "--force",
  "-v",
  "--verbose",
  "--ignore-errors",
])
const diffOptions = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--no-relative", "-U0"]
const pushValues = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec", "--recurse-submodules"])
const gitInspectionEnv =
  /^GIT_(?:INDEX_FILE|DIR|WORK_TREE|COMMON_DIR|NAMESPACE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG(?:_.*)?)$/
const shellManagedVariables =
  /^(?:_|BASH.*|E?UID|PPID|SHELLOPTS|S?RANDOM|LINENO|SECONDS|EPOCH(?:SECONDS|REALTIME)|HISTCMD|PIPESTATUS|pipestatus|status|GROUPS|FUNCNAME|DIRSTACK|PWD|OLDPWD)$/
const repoName = /^[\da-z-]+\/[\da-z_.-]+$/i
const githubGitUrl =
  /^(?:(?:https?:\/\/(?:[^@/\s]+@)?|ssh:\/\/(?:[^@/\s]+@)?|git:\/\/)github\.com\/|git@github\.com:)([^/]+\/[^/]+)\/?$/i

function fileText(dir: string, path: string | undefined) {
  if (!path || path.includes(unknown)) return unknown
  try {
    const absolute = resolve(dir, path.startsWith("~/") ? join(homedir(), path.slice(2)) : path)
    const stat = statSync(absolute)
    return stat.isFile() && stat.size <= maxFileSize ? readFileSync(absolute, "utf8") : unknown
  } catch {
    return unknown
  }
}

function operator(node: Fields, source: Buffer) {
  if (typeof node.Op === "string") return node.Op
  // shfmt 3.13 serializes operator enums as numbers. OpPos is a UTF-8 byte offset.
  const offset = fields(node.OpPos).Offset
  if (typeof offset !== "number") throw bashSyntax
  return /^(?:<<<|<<-|<<|<&|<>|<|&>>|&>|>>|>\||>&|>|&&|\|\||\|&|\|)/.exec(
    source.toString("utf8", offset, offset + 3),
  )?.[0]
}

function shellFunctions(node: unknown, names = new Set<string>()) {
  if (!node || typeof node !== "object") return names
  if (isObject(node) && node.Type === "FuncDecl") names.add(literal(fields(node.Name).Value))
  for (const value of Object.values(node)) shellFunctions(value, names)
  return names
}

function literalSubstitution(part: Fields, { source, functions, shellChanged }: Context): string {
  if (shellChanged) return unknown
  const statements = nodes(part.Stmts)
  if (statements?.length !== 1) return unknown
  const { Background, Coprocess, Negated } = statements[0]
  const cmd = statements[0].Cmd
  const redirs = nodes(statements[0].Redirs)
  if (Background || Coprocess || Negated || !isObject(cmd) || cmd.Type !== "CallExpr" || nodes(cmd.Assigns).length)
    return unknown
  const args = nodes(cmd.Args)
  const [name, format, value] = args
    .map(arg => nodes(arg.Parts))
    .map(parts => (parts.length === 1 ? parts[0] : undefined))
  if (name?.Type !== "Lit" || functions.has(literal(name.Value))) return unknown
  if (
    name.Value === "printf" &&
    args.length === 3 &&
    !redirs.length &&
    format?.Type === "SglQuoted" &&
    !format.Dollar &&
    format.Value === "%s" &&
    value?.Type === "SglQuoted" &&
    !value.Dollar
  ) {
    return literal(value.Value ?? "").replace(/\n+$/, "")
  }
  if (name.Value !== "cat" || args.length !== 1 || redirs.length !== 1) return unknown

  return heredocText(redirs[0], source).replace(/\n+$/, "")
}

function heredocText(redir: Fields, source: Buffer) {
  const op = operator(redir, source)
  if ((op !== "<<" && op !== "<<-") || (redir.N && fields(redir.N).Value !== "0")) return unknown
  const parts = nodes(isObject(redir.Hdoc) ? redir.Hdoc.Parts : undefined)
  if (parts.some(part => part.Type !== "Lit")) return unknown
  const body = parts.map(part => literal(part.Value)).join("")
  const quoted = nodes(fields(redir.Word).Parts).some(
    part =>
      ["SglQuoted", "DblQuoted"].includes(String(part.Type)) ||
      (part.Type === "Lit" && literal(part.Value).includes("\\")),
  )
  if (!quoted && /[$`\\]/.test(body)) return unknown
  return op === "<<-" ? body.replace(/^\t+/gm, "") : body
}

function messagePath(dir: string, path: string | undefined) {
  if (!path || path.includes(unknown) || (!isAbsolute(path) && dir.includes(unknown))) return
  const absolute = isAbsolute(path) ? path : `${dir}/${path}`
  try {
    const real = realpathSync(absolute)
    const stat = statSync(real, { bigint: true })
    if (stat.isFile()) return { key: `inode:${stat.dev}:${stat.ino}`, path: real, exists: true }
  } catch (error) {
    if (!isObject(error) || error.code !== "ENOENT") return
    try {
      if (lstatSync(absolute, { throwIfNoEntry: false })) return
      const real = join(realpathSync(dirname(absolute)), basename(absolute))
      return { key: real, path: real, exists: false }
    } catch {
      return
    }
  }
}

function messageVersions(file: NonNullable<ReturnType<typeof messagePath>>, context: Context) {
  if (context.concurrentFiles || context.unmodeledControlFlow) return [unknown]
  const versions = context.files.get(file.key)
  if (versions) return versions
  if (context.opaqueFiles) return [unknown]
  return file.exists ? [fileText("", file.path)] : []
}

function containsTerm(value: string, terms: string[]) {
  const lower = value.toLowerCase()
  return terms.some(term => lower.includes(term))
}

function messageText(dir: string, path: string | undefined, context: Context) {
  const file = messagePath(dir, path)
  const versions = file ? messageVersions(file, context) : []
  const match = versions.find(value => containsTerm(value, context.terms))
  const unverifiable = !versions.length || versions.includes(unknown)
  return unverifiable ? (match ?? "") + unknown : (match ?? versions[0])
}

function opaqueFiles(context: Context) {
  context.files = new Map()
  context.opaqueFiles = true
}

function staticWord(word: Fields, context: Context) {
  const parts = nodes(word.Parts)
  const value = text(parts, context)
  if (parts.some(part => part.Type === "Lit" && /[?*[\]{}]/.test(literal(part.Value).replace(/\\./gs, "")))) {
    // Keep option names visible even when a joined value cannot be resolved.
    return value.startsWith("-") ? value.replace(/[?*[\]{}].*$/s, unknown) : unknown
  }
  const first = parts[0]
  if (first?.Type === "Lit" && literal(first.Value).startsWith("~")) {
    return value.startsWith("~/") && !context.shellChanged
      ? (context.variables.get("HOME") ?? homedir()) + value.slice(1)
      : unknown
  }
  return value
}

function assignmentValue(assign: Fields, context: Context) {
  return assign.Append || assign.Index || assign.Array
    ? unknown
    : staticWord(isObject(assign.Value) ? assign.Value : {}, context)
}

function rememberAssignment(assign: Fields, context: Context) {
  const key = literal(fields(assign.Name).Value)
  if (key === "PATH" || key === "IFS" || key === "CDPATH") context.shellChanged = true
  if (key === "GH_REPO" || key === "GH_HOST" || gitInspectionEnv.test(key)) context.repoSelectionChanged = true
  if (assign.Naked || shellManagedVariables.test(key)) return
  const value = assignmentValue(assign, context)
  if (value.includes(unknown)) context.variables.delete(key)
  else if (!context.shellChanged) context.variables.set(key, value)
}

function checkedDirectory(dir: string, path: string) {
  if (path.includes(unknown) || (dir.includes(unknown) && !isAbsolute(path))) return unknown
  if (env.CDPATH && !/^(?:\/|\.{1,2}(?:\/|$))/.test(path)) return unknown
  const candidate = resolve(dir, path)
  try {
    accessSync(candidate, constants.X_OK)
    return statSync(candidate).isDirectory() ? candidate : unknown
  } catch {
    return unknown
  }
}

function stdoutText(tool: string, args: string[], redirs: Fields[], context: Context) {
  if (tool === "cat" && !args.length && redirs.length === 1) return heredocText(redirs[0], context.source)
  if (redirs.length || args.some(arg => arg.includes(unknown))) return unknown
  if (tool === "echo" && !args[0]?.startsWith("-") && args.every(arg => !arg.includes("\\"))) {
    return args.join(" ") + "\n"
  }
  if (tool === "printf") {
    const [format, ...values] = args
    if (format === undefined || format.startsWith("-") || /%(?![%s])|\\(?![nrt\\])/.test(format)) return unknown
    let i = 0
    const rendered = format.replace(/%[%s]|\\[nrt\\]/g, token => {
      if (token === "%s") return values[i++] ?? ""
      return { "%%": "%", "\\n": "\n", "\\r": "\r", "\\t": "\t", "\\\\": "\\" }[token] ?? ""
    })
    return i === values.length ? rendered : unknown
  }
  return unknown
}

function appendVersions(previous: string[], body: string) {
  if (previous.includes(unknown)) return [unknown]
  if (!previous.length) return [body]
  if (previous.length === 1) return previous[0].length + body.length <= maxFileSize ? [previous[0] + body] : [unknown]
  // A failed prior write can leave any prefix. Bound the number and size of the candidates.
  const prefixes = previous.reduce((count, value) => count + value.length + 1, 0)
  if (prefixes > 256 || prefixes * (prefixes + body.length) > maxFileSize) return [unknown]
  const versions = new Set<string>()
  for (const value of previous) {
    for (let length = 0; length <= value.length; length++) versions.add(value.slice(0, length) + body)
  }
  return [...versions]
}

function rememberFileWrites(
  redirs: Fields[],
  dir: string,
  context: Context,
  contents: (inputs: Fields[]) => string,
  succeeded: boolean,
) {
  const writes = redirs.filter(redir =>
    [">", ">>", ">|", "&>", "&>>", "<>", ">&"].includes(operator(redir, context.source) ?? ""),
  )
  for (const redir of writes) {
    const path = staticWord(fields(redir.Word), context)
    const op = operator(redir, context.source)
    if (path === "/dev/null" || (op === ">&" && /^(?:\d+-?|-)$/.test(path))) continue
    const file = messagePath(dir, path)
    if (!file) {
      opaqueFiles(context)
      continue
    }
    if (!file.exists) {
      const folded = file.key.normalize("NFD").toLowerCase()
      const ambiguous = [...context.files.keys()].filter(
        key => key !== file.key && key.normalize("NFD").toLowerCase() === folded,
      )
      if (ambiguous.length) {
        for (const key of [...ambiguous, file.key]) context.files.set(key, [unknown])
        continue
      }
    }
    const previous = messageVersions(file, context)
    const body =
      writes.length === 1 && (!redir.N || fields(redir.N).Value === "1") && (op === ">" || op === ">>")
        ? contents(redirs.filter(input => input !== redir))
        : unknown
    if (body.includes(unknown)) {
      context.files.set(file.key, [unknown])
    } else if (op === ">>") {
      const versions = appendVersions(previous, body)
      context.files.set(file.key, succeeded ? versions : [...versions, ...previous, ""])
    } else {
      context.files.set(file.key, succeeded ? [body] : [body, ...previous, ""])
    }
  }
}

function stdinText(redirs: Fields[], dir: string, pipeInput: string | undefined, context: Context) {
  for (const redir of [...redirs].reverse()) {
    const op = operator(redir, context.source)
    if (op === "<") return messageText(dir, staticWord(fields(redir.Word), context), context)
    if (op === "<<<" || op === "<<" || op === "<<-") return text(fields(redir.Hdoc ?? redir.Word).Parts, context, true)
  }
  return pipeInput ?? unknown
}

function gitRead(dir: string, location: string[], args: string[]) {
  if ([dir, ...location, ...args].some(arg => arg.includes(unknown))) return unknown
  try {
    const result = Bun.spawnSync(
      ["git", "-c", "core.quotePath=false", "-c", "core.fsmonitor=false", ...location, ...args],
      {
        cwd: dir,
        env: { ...env, GIT_OPTIONAL_LOCKS: "0" },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        maxBuffer: 16 * 1024 * 1024,
        timeout: 3000,
      },
    )
    return result.success ? result.stdout.toString("utf8") : unknown
  } catch {
    return unknown
  }
}

function githubRepo(url: string) {
  const repo = githubGitUrl.exec(url)?.[1].replace(/\.git$/i, "")
  return repo && repoName.test(repo) ? repo.toLowerCase() : undefined
}

function slug(value: string | undefined, host = "github.com") {
  const parts = value?.toLowerCase().split("/") ?? []
  if (parts.length === 3) host = parts.shift() ?? host
  const name = parts.join("/")
  return host.toLowerCase() === "github.com" && repoName.test(name) ? name : undefined
}

function allowedRepo(repo: string | undefined, allowed: Set<string>) {
  return Boolean(repo && (allowed.has(repo) || allowed.has(repo.split("/", 1)[0])))
}

function addedLines(diff: string) {
  if (diff === unknown) return unknown
  return diff
    .split("\n")
    .filter(line => line.startsWith("+"))
    .map(line => line.slice(1))
    .join("\n")
}

function payload(value: string | undefined, subject: string, action = staticText) {
  value ??= unknown
  return { value, reason: value.includes(unknown) ? `${subject}を確認できません。${action}` : undefined }
}

function filePayload(dir: string, path: string | undefined, stdin: () => string, subject: string, context: Context) {
  if (path === "-") {
    return payload(stdin(), `${subject}の標準入力`, "読み取れる本文ファイルを指定してから再実行してください。")
  }
  return payload(
    messageText(dir, path, context),
    `${subject}のファイル`,
    "本文ファイルの作成・更新を別の呼び出しで済ませ、読み取れるパスを指定してから再実行してください。",
  )
}

function gitInvocation(args: string[], dir: string, assignments: Map<string, string>) {
  let original = dir
  let directories: string[] = []
  const location: string[] = []
  let absoluteGitDir = false
  let overriddenConfig = false
  while (args[0]?.startsWith("-")) {
    const option = args.shift() ?? ""
    const key = option.split("=", 1)[0]
    const value = key === option && gitGlobalValues.has(key) ? args.shift() : undefined
    if (key === "--config-env" || (key.startsWith("-c") && !/^user\.(?:name|email)=/i.test(value ?? ""))) {
      overriddenConfig = true
    }
    if (key === "-C" && value !== undefined) {
      if (dir.includes(unknown) && isAbsolute(value) && !value.includes(unknown)) {
        original = value
        directories = []
      } else {
        directories.push(option, value)
      }
      if (value) dir = isAbsolute(value) ? value : `${dir}/${value}`
    }
    if (key === "--git-dir" || key === "--work-tree") {
      location.push(option)
      if (value !== undefined) location.push(value)
      const path = value ?? (key === option ? "" : option.slice(key.length + 1))
      if (key === "--git-dir") absoluteGitDir = isAbsolute(path) && !path.includes(unknown)
    }
  }
  const sub = args.shift() ?? ""
  const push = sub === "push" ? options(args, pushValues, "ufvqnd") : undefined
  const changedInspection = [...assignments.keys()].some(name => gitInspectionEnv.test(name))
  const worktreeKnown = !dir.includes(unknown)
  const explicitLocation = location.length > 0
  const read = (...params: string[]) =>
    !worktreeKnown && absoluteGitDir
      ? gitRead(cwd(), location, params)
      : gitRead(original, [...directories, ...location], params)
  return { args, sub, dir, read, push, changedInspection, overriddenConfig, worktreeKnown, explicitLocation }
}

function gitRepoAllowed({ read, push, overriddenConfig, changedInspection }: Git, allowed: Set<string>) {
  if (overriddenConfig || changedInspection) return false
  let remote = push?.operands[0] ?? push?.values.findLast(([key]) => key === "--repo")?.[1]
  if (!remote) {
    const branch = read("branch", "--show-current").trim()
    if (branch === unknown) return false
    const configValue = (key: string) => {
      const value = read("config", "--get", key).trim()
      return value === unknown ? undefined : value
    }
    remote =
      (push && branch && configValue(`branch.${branch}.pushRemote`)) ||
      (push && configValue("remote.pushDefault")) ||
      (branch && configValue(`branch.${branch}.remote`)) ||
      "origin"
  }
  if (remote.startsWith("-") || remote.includes(unknown)) return false
  const urlOptions = push ? ["--push", "--all"] : ["--all"]
  let urls = read("remote", "get-url", ...urlOptions, "--", remote)
  if (urls === unknown && push && githubRepo(remote)) {
    // Let Git apply its URL rewrites to an explicit URL as it does to a named remote.
    const name = `dotagents-${crypto.randomUUID()}`
    const prefix = `${name}\t`
    urls = read("-c", `remote.${name}.url=${remote}`, "remote", "-v")
      .split("\n")
      .filter(line => line.startsWith(prefix) && line.endsWith(" (push)"))
      .map(line => line.slice(prefix.length, -" (push)".length))
      .join("\n")
  }
  return urls
    .trim()
    .split("\n")
    .every(url => allowedRepo(githubRepo(url), allowed))
}

function indexKey({ read, dir }: Git) {
  const path = read("rev-parse", "--path-format=absolute", "--git-path", "index").replace(/\n$/, "")
  return path === unknown ? dir : path
}

function rememberStaging(git: Git, pendingIndex: PendingIndex) {
  const { flags, operands } = options(git.args, new Set(["--pathspec-from-file", "--chmod"]), "AuinpvfN")
  if (git.sub === "add" && ["-n", "--dry-run", "--help", "--refresh"].some(flag => flags.has(flag))) return
  const paths = operands.length ? operands : [":/"]
  const trackedOnly = flags.has("-u") || flags.has("--update")
  const all = ["-A", "--all", "--no-ignore-removal"].some(flag => flags.has(flag))
  const force = flags.has("-f") || flags.has("--force")
  const dynamic = operands.some(path => path.includes(unknown))
  const unsupported =
    !git.worktreeKnown ||
    git.changedInspection ||
    git.overriddenConfig ||
    [...flags].some(flag => !addSwitches.has(flag))
  if (git.sub === "add" && !unsupported && !dynamic && !operands.length && !all && !trackedOnly) return
  const key = indexKey(git)
  const pending = pendingIndex.get(key) ?? []
  const reason = dynamic ? payload(unknown, "git add のパス") : payload(unknown, indexDiff, stageFirst)
  pending.push(
    git.sub === "add" && !dynamic && !unsupported ? { read: git.read, paths, trackedOnly, force } : { reason },
  )
  pendingIndex.set(key, pending)
}

function nameList(value: string) {
  return value.split("\0").filter(Boolean)
}

function worktreeFile(root: string, path: string) {
  const absolute = resolve(root, path)
  try {
    if (lstatSync(absolute).isSymbolicLink()) return readlinkSync(absolute)
  } catch {
    return unknown
  }
  return fileText(root, absolute)
}

function commitDiffs(
  { read, worktreeKnown, explicitLocation }: Git,
  flags: Set<string>,
  operands: string[],
  pending: Staging[],
) {
  const all = flags.has("-a") || flags.has("--all")
  const include = flags.has("-i") || flags.has("--include")
  const needsWorktree = all || operands.length > 0
  const includeIndex = !needsWorktree || include
  const modified = new Set<string>()
  const newFiles = new Set<string>()
  const errors = []
  for (const stage of pending) {
    if ("reason" in stage) {
      errors.push(stage.reason)
      continue
    }
    const { read: readAdd, paths, trackedOnly, force } = stage
    const changed = readAdd(...diffOptions, "--name-only", "-z", "--", ...paths)
    const untracked = trackedOnly
      ? ""
      : readAdd("ls-files", "--others", ...(force ? [] : ["--exclude-standard"]), "--full-name", "-z", "--", ...paths)
    if (changed === unknown || untracked === unknown) errors.push(payload(unknown, indexDiff, stageFirst))
    if (changed !== unknown) for (const path of nameList(changed)) modified.add(path)
    if (untracked !== unknown) for (const path of nameList(untracked)) newFiles.add(path)
  }

  const diffs = []
  if (needsWorktree || (includeIndex && modified.size)) {
    const head = read("rev-parse", "--verify", "HEAD")
    const base = head === unknown ? read("hash-object", "-t", "tree", "--stdin") : head
    if (needsWorktree) diffs.push(worktreeKnown ? read(...diffOptions, base.trim(), "--", ...operands) : unknown)
    if (!all && includeIndex && modified.size) {
      diffs.push(
        worktreeKnown
          ? read(...diffOptions, base.trim(), "--", ...[...modified].map(path => `:(top,literal)${path}`))
          : unknown,
      )
    }
  }
  if (includeIndex) {
    if (include && operands.length) {
      const changed = worktreeKnown ? read(...diffOptions, "--name-only", "-z", "--", ...operands) : unknown
      if (changed === unknown) errors.push(payload(unknown, indexDiff, stageFirst))
      else for (const path of nameList(changed)) modified.add(path)
    }
    const exclusions = [...modified].map(path => `:(top,exclude,literal)${path}`)
    diffs.push(read(...diffOptions, "--cached", "--", ...exclusions))
  }

  let selected = newFiles
  if (!includeIndex && operands.length && newFiles.size) {
    const untracked = worktreeKnown ? read("ls-files", "--others", "--full-name", "-z", "--", ...operands) : unknown
    if (untracked === unknown) errors.push(payload(unknown, indexDiff, stageFirst))
    else selected = newFiles.intersection(new Set(nameList(untracked)))
  }
  const root = worktreeKnown && selected.size ? read("rev-parse", "--show-toplevel").replace(/\n$/, "") : unknown
  // A missing Git context cannot supply a diff. The explicit message still needs a check.
  const repoUnavailable = !explicitLocation && diffs.includes(unknown) && read("rev-parse", "--git-dir") === unknown
  return [
    ...errors,
    ...diffs
      .filter(diff => diff !== unknown || !repoUnavailable)
      .map(diff => payload(addedLines(diff), indexDiff, stageFirst)),
    ...[...selected].flatMap(path => [
      payload(path, indexDiff, stageFirst),
      payload(root === unknown ? unknown : worktreeFile(root, path), "ステージするファイルの内容", stageFirst),
    ]),
  ]
}

function gitPayloads(git: Git, stdin: () => string, context: Context, words: Map<string, string>) {
  const { pendingIndex } = context
  const { args, sub, dir, read, push, changedInspection } = git
  if (["add", "update-index"].includes(sub)) rememberStaging(git, pendingIndex)
  if (sub === "commit") {
    const { values, flags, operands } = options(args, commitOptions, "aisqvnoep", { flags: commitFiles, words })
    if (flags.has("--dry-run") || flags.has("--help")) return []
    // Git opens -F/-t relative to the last -C.
    const messages = values.map(([key, value]) => {
      if (commitFiles.has(key)) return filePayload(dir, value, stdin, "コミットメッセージ", context)
      if (commitRefs.has(key)) {
        const ref = value?.replace(/^(amend|reword):/, "")
        const message = ref && !ref.startsWith("-") ? read("show", "-s", "--format=%B", ref, "--") : unknown
        return payload(
          message,
          "参照先のコミットメッセージ",
          "確認できるコミットか固定のメッセージを指定してから再実行してください。",
        )
      }
      const subject = commitText.has(key) ? "コミットメッセージ" : `git commit の ${key}`
      return payload(value, subject)
    })
    if (
      flags.has("--amend") &&
      !values.some(([key]) => commitText.has(key) || commitFiles.has(key) || commitRefs.has(key))
    ) {
      messages.push(
        payload(
          read("show", "-s", "--format=%B", "HEAD", "--"),
          "HEAD のコミットメッセージ",
          "固定のメッセージを指定してから再実行してください。",
        ),
      )
    }
    if (changedInspection) {
      return [
        ...messages,
        payload(
          unknown,
          "Git 環境変数で指定されたコミット差分",
          "Git の環境変数を解除し、対象ファイルをステージしてから再実行してください。",
        ),
      ]
    }
    if (["--pathspec-from-file", "-p", "--interactive", "--patch"].some(flag => flags.has(flag))) {
      return [...messages, payload(unknown, indexDiff, stageFirst)]
    }
    if (operands.some(path => path.includes(unknown))) {
      return [...messages, payload(unknown, "コミット対象のパス")]
    }

    const pending = pendingIndex.size ? (pendingIndex.get(indexKey(git)) ?? []) : []
    return [...messages, ...commitDiffs(git, flags, operands, pending)]
  }
  if (sub === "checkout" || sub === "switch") {
    const names = sub === "checkout" ? new Set([...branchOptions, "--orphan"]) : switchOptions
    return options(args, names, "fq").values.map(([, name]) => payload(name, "ブランチ名"))
  }
  if (sub === "branch") {
    const { flags, operands } = options(args, new Set(["--set-upstream-to", "-u"]), "dDmMcClafq")
    if (["-m", "-M", "-c", "-C", "--move", "--copy"].some(flag => flags.has(flag))) {
      return operands.slice(-1).map(name => payload(name, "ブランチ名"))
    }
    if ([...flags].some(flag => !/^(-f|-q|--force|--quiet|-t|--track|--no-track|--(?:no-)?create-reflog)$/.test(flag)))
      return []
    return operands.slice(0, 1).map(name => payload(name, "ブランチ名"))
  }
  if (sub === "worktree" && args.shift() === "add") {
    const { values, operands, flags } = options(args, new Set([...branchOptions, "--reason"]), "fq")
    const named = values.filter(([key]) => branchOptions.has(key)).map(([, value]) => payload(value, "ブランチ名"))
    return !named.length && operands.length === 1 && !flags.has("--detach")
      ? [payload(basename(operands[0]), "ブランチ名")]
      : named
  }
  if (push) {
    const { flags, operands } = push
    if (["--delete", "-d", "--dry-run", "-n"].some(flag => flags.has(flag))) return []
    const refs = operands.slice(1).map(ref => ref.replace(/^\+/, ""))
    const pushPayload = (value: string | undefined) =>
      payload(value, "push 先の ref 名", "push 先の ref を展開なしで明示してから再実行してください。")
    if (refs.some(ref => ref.includes("*"))) return [pushPayload(unknown)]
    const mirror = flags.has("--mirror")
    const matching = flags.has("--all") || flags.has("--branches") || refs.includes(":")
    if (changedInspection && (mirror || matching || !refs.length)) return [pushPayload(unknown)]
    if (mirror || matching) {
      const patterns = mirror ? [] : ["refs/heads/"]
      const names = read("for-each-ref", "--format=%(refname)", ...patterns)
      return [pushPayload(names)]
    }
    if (!refs.length) {
      const branch = read("branch", "--show-current")
      return [pushPayload(branch.trim())]
    }
    return refs.filter(ref => !ref.startsWith(":")).map(ref => pushPayload(ref.split(":").at(-1)))
  }
  return []
}

function commandArgs(args: string[], assignments: Map<string, string>) {
  while (["command", "exec", "env"].includes(args[0])) {
    const wrapper = args.shift()
    if (args[0] === "--") args.shift()
    if (wrapper === "env") {
      while (/^[\w]+=/u.test(args[0] ?? "")) {
        const assignment = args.shift() ?? ""
        const separator = assignment.indexOf("=")
        assignments.set(assignment.slice(0, separator), assignment.slice(separator + 1))
      }
    }
  }
  return args
}

function ghInvocation(tool: string, args: string[], words: Map<string, string>) {
  const leadingRepo = []
  let action
  if (tool === "gh") {
    while (/^(?:-R|--repo(?:=|$))/.test(args[0] ?? "")) {
      const flag = args.shift() ?? ""
      leadingRepo.push(flag === "-R" || flag === "--repo" ? args.shift() : flag.replace(/^(?:-R=?|--repo=)/, ""))
    }
    const group = args.shift()
    action = args.shift()
    if (
      !["pr", "issue"].includes(group ?? "") ||
      !["create", "edit", "comment", "close", "reopen", "review"].includes(action ?? "")
    ) {
      return
    }
  }
  const closing = ["close", "reopen"].includes(action ?? "")
  const { values, operands } = options(args, closing ? new Set([...ghRepoOptions, "-c", "--comment"]) : ghOptions, "", {
    flags: ghFiles,
    words,
  })
  const repos = [...leadingRepo, ...values.filter(([key]) => ghRepoOptions.has(key)).map(([, value]) => value)]
  const content = values.filter(([key]) => !ghRepoOptions.has(key))
  return { repos, content, operands: tool === "gh" && action !== "create" ? operands : [] }
}

function ghCurrentRepos(dir: string) {
  const remotes = gitRead(dir, [], ["remote", "-v"])
  const repos = new Map<string, string | undefined>()
  for (const [, name, url] of remotes.matchAll(/^([^\t\n]+)\t(.+) \(fetch\)$/gm)) {
    if (!repos.has(name)) repos.set(name, githubRepo(url))
  }
  const defaults = gitRead(dir, [], ["config", "--get-regexp", "^remote\\..*\\.gh-resolved$"])
  const selected = [...defaults.matchAll(/^remote\.(.+)\.gh-resolved (.+)$/gm)].map(([, name, value]) =>
    repos.get(name) ? (value === "base" ? repos.get(name) : slug(value)) : undefined,
  )
  return selected.length ? selected : [...repos.values()]
}

function ghRepoAllowed(
  { repos, operands }: NonNullable<ReturnType<typeof ghInvocation>>,
  dir: string,
  assignments: Map<string, string>,
  allowed: Set<string>,
) {
  const host = assignments.get("GH_HOST") ?? env.GH_HOST ?? "github.com"
  const envRepo = assignments.get("GH_REPO") ?? env.GH_REPO
  const candidates = repos.map(value => slug(value, host))
  if (!repos.length) {
    if (envRepo) candidates.push(slug(envRepo, host))
    else if (
      host.toLowerCase() === "github.com" &&
      ![...assignments.keys()].some(name => gitInspectionEnv.test(name))
    ) {
      candidates.push(...ghCurrentRepos(dir))
    }
  }
  if (!candidates.length) return false
  for (const operand of operands) {
    if (operand.includes(unknown)) return false
    if (operand.includes("://")) {
      const target = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:pull|issues)\/\d+(?:[/?#].*)?$/i.exec(operand)
      candidates.push(slug(target?.[1]))
    }
  }
  return candidates.every(repo => allowedRepo(repo, allowed))
}

function checkPayloads(payloads: Payload[], context: Context, exempt: (allowed: Set<string>) => boolean) {
  const { terms, repoSelectionChanged } = context
  const matching = payloads.some(({ value }) => containsTerm(value, terms))
  if (matching) {
    const allowed = context.allowedRepos()
    if (repoSelectionChanged || !allowed.size || !exempt(allowed)) throw blocked
  }
  const reason = payloads.find(item => item.reason)?.reason
  if (reason) throw reason
}

function hasUnknownExpansion(node: unknown, context: Context): boolean {
  if (!node || typeof node !== "object") return false
  if (isObject(node)) {
    if (node.Type === "CmdSubst") return literalSubstitution(node, context).includes(unknown)
    if (node.Type === "ProcSubst") {
      context.concurrentFiles = true
      return true
    }
    if (node.Type === "ArithmExp" || (node.Type === "ParamExp" && node.Exp)) return true
  }
  return Object.values(node)
    .map(value => hasUnknownExpansion(value, context))
    .includes(true)
}

function checkSubtree(node: unknown, dir: string, context: Context, unmodeledControlFlow = false) {
  const nested = {
    ...context,
    unmodeledControlFlow: context.unmodeledControlFlow || unmodeledControlFlow,
    files: unmodeledControlFlow ? new Map<string, string[]>() : new Map(context.files),
    variables: unmodeledControlFlow ? new Map<string, string>() : new Map(context.variables),
  }
  checkTree(node, dir, nested)
  context.concurrentFiles ||= nested.concurrentFiles
  context.shellChanged ||= nested.shellChanged
  context.repoSelectionChanged ||= nested.repoSelectionChanged
}

function checkTree(node: unknown, dir: string, context: Context, pipeInput?: string, succeeded = false): string {
  if (!node || typeof node !== "object") return dir
  if (Array.isArray(node)) {
    for (const [index, item] of node.entries())
      dir = checkTree(item, dir, context, undefined, succeeded && index === node.length - 1)
    return dir
  }
  if (!isObject(node)) return dir
  const cmd = isObject(node.Cmd) ? node.Cmd : undefined
  const redirs = nodes(node.Redirs)
  if (node.Background || node.Coprocess) {
    context.concurrentFiles = true
    context.variables.clear()
  }
  if (node.Negated) succeeded = false
  if (cmd?.Type === "BinaryCmd") {
    const op = operator(cmd, context.source)
    if (op === "&&") {
      const files = new Map(context.files)
      const variables = new Map(context.variables)
      const leftDir = checkTree(cmd.X, dir, context, undefined, true)
      const rightDir = checkTree(cmd.Y, leftDir, context, undefined, succeeded)
      if (!succeeded) {
        for (const [key, versions] of context.files) {
          if (files.get(key) !== versions) context.files.set(key, [unknown])
        }
        for (const [key, value] of context.variables) {
          if (variables.get(key) !== value) context.variables.delete(key)
        }
      }
      const left = fields(cmd.X)
      const leftCmd = isObject(left.Cmd) ? left.Cmd : undefined
      const statements = nodes(leftCmd?.Stmts)
      const singleStatementBlock =
        leftCmd?.Type === "Block" && !left.Negated && !nodes(left.Redirs).length && statements.length === 1
      const cd = singleStatementBlock ? statements[0] : left
      const directCd =
        leftDir !== unknown && isObject(cd.Cmd) && cd.Cmd.Type === "CallExpr" && !cd.Negated && !nodes(cd.Redirs).length
      return rightDir === dir || succeeded || (directCd && rightDir === leftDir) ? rightDir : unknown
    }
    const piped = op === "|" || op === "|&"
    const left = fields(cmd.X)
    const leftCmd = isObject(left.Cmd) ? left.Cmd : undefined
    const words = nodes(leftCmd?.Args).map(word => staticWord(word, context))
    const catPipe =
      piped &&
      words[0] === "cat" &&
      words.length === 2 &&
      !words[1].startsWith("-") &&
      !nodes(leftCmd?.Assigns).length &&
      !nodes(left.Redirs).length &&
      !context.functions.has("cat") &&
      !context.shellChanged
    if (catPipe) {
      checkTree(cmd.X, dir, context)
      checkTree(cmd.Y, dir, context, messageText(dir, words[1], context))
    } else {
      const controlFlow = context.unmodeledControlFlow
      if (piped) {
        context.unmodeledControlFlow = true
        opaqueFiles(context)
        context.variables.clear()
      }
      const leftDir = checkTree(cmd.X, dir, context)
      opaqueFiles(context)
      context.variables.clear()
      const rightDir = checkTree(cmd.Y, piped ? dir : leftDir, context)
      opaqueFiles(context)
      context.variables.clear()
      if (piped) context.unmodeledControlFlow = controlFlow
      if (!piped && (leftDir !== dir || rightDir !== dir)) return unknown
    }
    return dir
  }
  if (cmd?.Type === "Block" || cmd?.Type === "Subshell") {
    if (redirs.length) rememberFileWrites(redirs, dir, context, () => unknown, false)
    const variables = cmd.Type === "Subshell" ? new Map(context.variables) : undefined
    const shellChanged = context.shellChanged
    const result = checkTree(cmd.Stmts, dir, context, undefined, succeeded && !redirs.length)
    if (!variables) return result
    context.variables = variables
    context.shellChanged = shellChanged
    return dir
  }
  if (cmd?.Type === "DeclClause" && fields(cmd.Variant).Value === "export" && !redirs.length) {
    const assignments = nodes(cmd.Args)
    if (assignments.every(assign => isObject(assign.Name) && !hasUnknownExpansion(assign, context))) {
      for (const assign of assignments) rememberAssignment(assign, context)
      return dir
    }
  }
  if (cmd?.Type === "CallExpr" || (!cmd && redirs.length)) {
    const assignmentNodes = nodes(cmd?.Assigns)
    const expansionEffects = [...nodes(cmd?.Args), ...assignmentNodes, ...redirs].map(value =>
      hasUnknownExpansion(value, context),
    )
    if (expansionEffects.includes(true)) {
      opaqueFiles(context)
      context.variables.clear()
    }
    const assignments = new Map(
      assignmentNodes.map(assign => [literal(fields(assign.Name).Value), assignmentValue(assign, context)]),
    )
    const argNodes = nodes(cmd?.Args)
    const words = argNodes.map(word => text(word.Parts, context))
    const staticArgs = argNodes.map(word => staticWord(word, context))
    const fileWords = new Map<string, string>()
    for (const [i, word] of words.entries()) {
      const prior = fileWords.get(word)
      fileWords.set(word, prior === undefined || prior === staticArgs[i] ? staticArgs[i] : unknown)
    }
    const args = commandArgs([...words], assignments)
    let tool = basename(args.shift() ?? "")
    const standard =
      !context.shellChanged && !context.functions.has(tool) && staticArgs[0] === tool && !assignmentNodes.length
    const writes = (input: Fields[]) => (standard ? stdoutText(tool, staticArgs.slice(1), input, context) : unknown)
    rememberFileWrites(redirs, dir, context, writes, succeeded && !node.Background)
    if (!tool || tool === "export" || tool === "unset") {
      const names = [...assignments.keys(), ...args.map(arg => arg.split("=", 1)[0])]
      if (names.some(name => name === "GH_REPO" || name === "GH_HOST" || gitInspectionEnv.test(name))) {
        context.repoSelectionChanged = true
      }
    }
    if (!tool && !words.length) {
      for (const assign of assignmentNodes) rememberAssignment(assign, context)
    }
    if (tool === "cd" && args.length === 1 && !args[0].startsWith("-") && standard) {
      return redirs.length && !succeeded ? unknown : checkedDirectory(dir, staticArgs[1])
    }
    if (["bash", "sh"].includes(tool) && args[0] && !args[0].startsWith("-")) tool = basename(args.shift() ?? "")
    const stdin = () => stdinText(redirs, dir, pipeInput, context)
    let readOnlyGit = false
    if (tool === "git") {
      const git = gitInvocation(args, dir, assignments)
      checkPayloads(gitPayloads(git, stdin, context, fileWords), context, allowed => gitRepoAllowed(git, allowed))
      if (
        standard &&
        words[1] === "rev-parse" &&
        git.sub === "rev-parse" &&
        git.args.length === 1 &&
        git.args[0] === "--show-toplevel" &&
        ![...Object.keys(env), ...context.variables.keys()].some(name => name.startsWith("GIT_TRACE"))
      ) {
        const config = git.read("config", "--null", "--list")
        readOnlyGit = config !== unknown && !/(?:^|\0)trace2\.(?:normaltarget|perftarget|eventtarget)\n/i.test(config)
      }
      // A following command may use a branch or remote that PreToolUse cannot inspect yet.
      if (
        ["config", "checkout", "switch"].includes(git.sub) ||
        (git.sub === "remote" && git.args[0] && !git.args[0].startsWith("-")) ||
        (git.sub === "branch" &&
          git.args.some(arg => /^(?:-[mMu]|--(?:move|unset-upstream|set-upstream-to))(?:=|$)/.test(arg))) ||
        git.push?.flags.has("-u") ||
        git.push?.flags.has("--set-upstream")
      ) {
        context.repoSelectionChanged = true
      }
    } else if (["gh", "gh-pr-create-with-meta.sh", "pr-body-update.sh"].includes(tool)) {
      if (tool === "gh" && args[0] === "repo" && args[1] === "set-default") context.repoSelectionChanged = true
      const gh = ghInvocation(tool, args, fileWords)
      if (gh) {
        const payloads = gh.content.map(([key, value]) => {
          const subject = ["--title", "-t"].includes(key) ? "GitHub のタイトル" : "GitHub の本文"
          return ghFiles.has(key) ? filePayload(dir, value, stdin, subject, context) : payload(value, subject)
        })
        checkPayloads(payloads, context, allowed => ghRepoAllowed(gh, dir, assignments, allowed))
      }
    }
    const shellFlags = tool === "set" && (/^-[eu]+$/.test(args.join(" ")) || /^-[eu]*o pipefail$/.test(args.join(" ")))
    const printfOutput = tool === "printf" && !writes([]).includes(unknown)
    if (
      tool &&
      !(
        standard &&
        (readOnlyGit ||
          shellFlags ||
          printfOutput ||
          ["cat", "echo", "true", "false", ":", "pwd", "test"].includes(tool))
      )
    ) {
      opaqueFiles(context)
      const shellScript =
        context.functions.has(tool) || ["eval", ".", "source"].includes(tool) || tool.includes(unknown)
      if (
        shellScript ||
        [
          "alias",
          "enable",
          "set",
          "shopt",
          "unset",
          "read",
          "export",
          "getopts",
          "mapfile",
          "readarray",
          "trap",
        ].includes(tool) ||
        tool === "printf"
      ) {
        context.variables.clear()
        context.shellChanged = true
      }
      if (tool === "trap") context.concurrentFiles = true
      if (shellScript || ["cd", "pushd", "popd"].includes(tool)) return unknown
    }
  } else if (cmd) {
    // Unsupported control flow can run nested statements zero or multiple times.
    for (const value of Object.values(node)) checkSubtree(value, dir, context, true)
    if (cmd.Type === "FuncDecl") return dir
    opaqueFiles(context)
    context.variables.clear()
    if (cmd.Type === "DeclClause" || cmd.Type === "LetClause") {
      context.shellChanged = true
      return dir
    }
    return unknown
  }
  if (node.Type === "File") return checkTree(node.Stmts, dir, context)

  for (const value of Object.values(node)) checkSubtree(value, dir, context)
  return dir
}

function readLines(name: string, optional = false) {
  try {
    return readFileSync(join(config, name), "utf8")
      .split(/\r?\n/)
      .map(term => term.trim().toLowerCase())
      .filter(Boolean)
  } catch (error) {
    if (optional || (isObject(error) && error.code === "ENOENT")) return []
    throw termsFile
  }
}

function check() {
  const toolInput = readFileSync(0, "utf8")
  const terms = readLines("blocked-terms")
  if (!terms.length) return
  const raw: unknown = JSON.parse(toolInput)
  if (raw == null) throw hookInput
  const input = isObject(raw) ? raw : {}
  const command = isObject(input.tool_input) ? input.tool_input.command : undefined
  if (typeof command !== "string" || !/\b(?:git|gh|pr-body-update\.sh)\b/.test(command)) return
  const source = Buffer.from(command)
  let output: Buffer
  try {
    const parsed = Bun.spawnSync(["shfmt", "-ln", "bash", "-tojson"], {
      stdin: source,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 2000,
      maxBuffer: 1024 * 1024,
    })
    if (!parsed.success) throw bashSyntax
    output = parsed.stdout
  } catch {
    throw bashSyntax
  }
  const tree: unknown = JSON.parse(output.toString("utf8"))
  let allowed: Set<string> | undefined
  if (input.cwd && typeof input.cwd !== "string") throw hookInput
  checkTree(tree, (typeof input.cwd === "string" && input.cwd) || cwd(), {
    terms,
    allowedRepos: () => (allowed ??= new Set(readLines("blocked-terms-allowed-repos", true))),
    pendingIndex: new Map(),
    files: new Map(),
    variables: new Map(),
    source,
    functions: shellFunctions(tree),
  })
}

try {
  check()
} catch (error) {
  deny(typeof error === "string" ? error : hookInput)
}
