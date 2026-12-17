#!/usr/bin/env bun
import { Buffer } from "node:buffer"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"
import { cwd, env, stdout } from "node:process"

const config = join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "dotagents")
const unknown = "\0"
const blocked = "公開・記録する内容に使用できない名称が含まれています。仕事用に置き換えてから再実行してください。"
const unverified =
  "記録する内容を確認できません。仕事用と表記し、本文ファイルの生成やステージングを別の呼び出しで済ませてから再実行してください。"

function deny(reason) {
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
function text(parts, quoted = false) {
  return (parts ?? [])
    .map(part => {
      switch (part.Type) {
        case "Lit":
          return part.Value.replace(quoted ? /\\([\\`"$\n])/g : /\\(.)/gs, (_, ch) => (ch === "\n" ? "" : ch))
        case "SglQuoted":
          return part.Dollar ? unknown : part.Value
        case "DblQuoted":
          return text(part.Parts, true)
        default:
          return unknown
      }
    })
    .join("")
}

// Collect option values and positional operands without splitting shell words again.
function options(args, valued, switches = "") {
  const values = []
  const flags = new Set()
  const operands = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === "--") {
      operands.push(...args.slice(i + 1))
      break
    }
    if (arg.startsWith("--")) {
      const [key] = arg.split("=", 1)
      flags.add(key)
      if (valued.has(key)) values.push([key, key === arg ? args[++i] : arg.slice(key.length + 1)])
    } else if (arg.startsWith("-") && arg !== "-") {
      for (let j = 1; j < arg.length; j++) {
        const key = "-" + arg[j]
        flags.add(key)
        if (valued.has(key)) {
          values.push([key, arg.slice(j + 1) || args[++i]])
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
const pushValues = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec", "--recurse-submodules"])
const gitInspectionEnv =
  /^GIT_(?:INDEX_FILE|DIR|WORK_TREE|COMMON_DIR|NAMESPACE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG(?:_.*)?)$/
const repoName = /^[\da-z-]+\/[\da-z_.-]+$/i
const githubGitUrl =
  /^(?:(?:https?:\/\/(?:[^@/\s]+@)?|ssh:\/\/(?:[^@/\s]+@)?|git:\/\/)github\.com\/|git@github\.com:)([^/]+\/[^/]+)\/?$/i

function fileText(dir, path) {
  if (!path || path.includes(unknown)) return unknown
  try {
    const absolute = resolve(dir, path.startsWith("~/") ? join(homedir(), path.slice(2)) : path)
    const stat = statSync(absolute)
    return stat.isFile() && stat.size <= 16 * 1024 * 1024 ? readFileSync(absolute, "utf8") : unknown
  } catch {
    return unknown
  }
}

function operator(node, source) {
  if (typeof node.Op === "string") return node.Op
  // shfmt 3.13 serializes operator enums as numbers. OpPos is a UTF-8 byte offset.
  const offset = node.OpPos.Offset
  return /^(?:<<<|<<-|<<|<&|<>|<|&&|\|\||\|&|\|)/.exec(source.toString("utf8", offset, offset + 3))?.[0]
}

function stdinText(redirs, dir, pipeInput, source) {
  for (const redir of [...redirs].reverse()) {
    const op = operator(redir, source)
    if (op === "<") return fileText(dir, text(redir.Word.Parts))
    if (op === "<<<" || op === "<<" || op === "<<-") return text((redir.Hdoc ?? redir.Word).Parts, true)
  }
  return pipeInput ?? unknown
}

function gitRead(dir, location, args) {
  if (dir.includes(unknown) || location.some(arg => arg.includes(unknown))) return unknown
  const result = spawnSync("git", ["-c", "core.quotePath=false", "-c", "core.fsmonitor=false", ...location, ...args], {
    cwd: dir,
    env: { ...env, GIT_OPTIONAL_LOCKS: "0" },
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: 3000,
  })
  return result.status === 0 ? result.stdout : unknown
}

function githubRepo(url) {
  const repo = githubGitUrl.exec(url)?.[1].replace(/\.git$/i, "")
  return repoName.test(repo ?? "") ? repo.toLowerCase() : undefined
}

function slug(value, host = "github.com") {
  const parts = value?.toLowerCase().split("/") ?? []
  if (parts.length === 3) host = parts.shift()
  const name = parts.join("/")
  return host.toLowerCase() === "github.com" && repoName.test(name) ? name : undefined
}

function allowedRepo(repo, allowed) {
  return Boolean(repo && (allowed.has(repo) || allowed.has(repo.split("/", 1)[0])))
}

function addedLines(diff) {
  if (diff === unknown) return unknown
  return diff
    .split("\n")
    .filter(line => line.startsWith("+"))
    .map(line => line.slice(1))
    .join("\n")
}

function gitInvocation(args, dir, assignments) {
  const original = dir
  const location = []
  let overriddenConfig = false
  while (args[0]?.startsWith("-")) {
    const option = args.shift()
    const key = option.split("=", 1)[0]
    const value = key === option && gitGlobalValues.has(key) ? args.shift() : undefined
    if (key === "--config-env" || (key.startsWith("-c") && !/^user\.(?:name|email)=/i.test(value ?? ""))) {
      overriddenConfig = true
    }
    if (["-C", "--git-dir", "--work-tree"].includes(key)) {
      location.push(option)
      if (value !== undefined) location.push(value)
      if (key === "-C" && value) dir = resolve(dir, value)
    }
  }
  const sub = args.shift()
  const push = sub === "push" ? options(args, pushValues, "ufvqnd") : undefined
  const changedInspection = [...assignments.keys()].some(name => gitInspectionEnv.test(name))
  const read = (...params) => gitRead(original, location, params)
  return { args, sub, dir, read, push, changedInspection, overriddenConfig }
}

function gitRepoAllowed({ read, push, overriddenConfig, changedInspection }, allowed) {
  if (overriddenConfig || changedInspection) return false
  let remote = push?.operands[0] ?? push?.values.findLast(([key]) => key === "--repo")?.[1]
  if (!remote) {
    const branch = read("branch", "--show-current").trim()
    if (branch === unknown) return false
    const configValue = key => {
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
    const name = `dotagents-${randomUUID()}`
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

function gitPayloads({ args, sub, dir, read, push, changedInspection }, stdin, pendingIndex) {
  if (["add", "update-index"].includes(sub)) pendingIndex.add(dir)
  if (sub === "commit") {
    const { values, flags, operands } = options(args, commitOptions, "aisqvnoep")
    if (flags.has("--dry-run") || flags.has("--help")) return []
    if (
      changedInspection ||
      pendingIndex.has(dir) ||
      ["--pathspec-from-file", "-p", "--interactive", "--patch"].some(flag => flags.has(flag))
    )
      return [unknown]
    // Git opens -F/-t relative to the last -C.
    const messages = values.map(([key, value]) => {
      if (commitFiles.has(key)) return value === "-" ? stdin() : fileText(dir, value)
      if (commitRefs.has(key)) {
        const ref = value?.replace(/^(amend|reword):/, "")
        return ref && !ref.startsWith("-") ? read("show", "-s", "--format=%B", ref, "--") : unknown
      }
      return value ?? unknown
    })
    if (
      flags.has("--amend") &&
      !values.some(([key]) => commitText.has(key) || commitFiles.has(key) || commitRefs.has(key))
    ) {
      messages.push(read("show", "-s", "--format=%B", "HEAD", "--"))
    }

    const diff = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "-U0"]
    const staged = () => read(...diff, "--cached", "--")
    const stagedOrWorktree = flags.has("-a") || flags.has("--all") || operands.length > 0
    if (stagedOrWorktree) {
      const head = read("rev-parse", "--verify", "HEAD")
      const base = head === unknown ? read("hash-object", "-t", "tree", "--stdin") : head
      messages.push(addedLines(read(...diff, base.trim(), "--", ...operands)))
    } else messages.push(addedLines(staged()))
    if (operands.length && (flags.has("-i") || flags.has("--include"))) {
      messages.push(addedLines(staged()))
    }
    return messages
  }
  if (sub === "checkout" || sub === "switch") {
    const names = sub === "checkout" ? new Set([...branchOptions, "--orphan"]) : switchOptions
    return options(args, names, "fq").values.map(([, name]) => name ?? unknown)
  }
  if (sub === "branch") {
    const { flags, operands } = options(args, new Set(["--set-upstream-to", "-u"]), "dDmMcClafq")
    if (["-m", "-M", "-c", "-C", "--move", "--copy"].some(flag => flags.has(flag))) return operands.slice(-1)
    if ([...flags].some(flag => !/^(-f|-q|--force|--quiet|-t|--track|--no-track|--(?:no-)?create-reflog)$/.test(flag)))
      return []
    return operands.slice(0, 1)
  }
  if (sub === "worktree" && args.shift() === "add") {
    const { values, operands, flags } = options(args, new Set([...branchOptions, "--reason"]), "fq")
    const named = values.filter(([key]) => branchOptions.has(key)).map(([, value]) => value ?? unknown)
    return !named.length && operands.length === 1 && !flags.has("--detach") ? [basename(operands[0])] : named
  }
  if (push) {
    const { flags, operands } = push
    if (["--delete", "-d", "--dry-run", "-n"].some(flag => flags.has(flag))) return []
    const refs = operands.slice(1).map(ref => ref.replace(/^\+/, ""))
    if (refs.some(ref => ref.includes("*"))) return [unknown]
    const mirror = flags.has("--mirror")
    const matching = flags.has("--all") || flags.has("--branches") || refs.includes(":")
    if (changedInspection && (mirror || matching || !refs.length)) return [unknown]
    if (mirror || matching) {
      const patterns = mirror ? [] : ["refs/heads/"]
      const names = read("for-each-ref", "--format=%(refname)", ...patterns)
      return [names]
    }
    if (!refs.length) {
      const branch = read("branch", "--show-current")
      return branch === unknown ? [unknown] : [branch.trim()]
    }
    return refs.filter(ref => !ref.startsWith(":")).map(ref => ref.split(":").at(-1))
  }
  return []
}

function commandArgs(args, assignments) {
  while (["command", "exec", "env"].includes(args[0])) {
    const wrapper = args.shift()
    if (args[0] === "--") args.shift()
    if (wrapper === "env") {
      while (/^[\w]+=/u.test(args[0] ?? "")) {
        const assignment = args.shift()
        const separator = assignment.indexOf("=")
        assignments.set(assignment.slice(0, separator), assignment.slice(separator + 1))
      }
    }
  }
  return args
}

function ghInvocation(tool, args) {
  const leadingRepo = []
  let action
  if (tool === "gh") {
    while (/^(?:-R|--repo(?:=|$))/.test(args[0] ?? "")) {
      const flag = args.shift()
      leadingRepo.push(flag === "-R" || flag === "--repo" ? args.shift() : flag.replace(/^(?:-R=?|--repo=)/, ""))
    }
    const group = args.shift()
    action = args.shift()
    if (
      !["pr", "issue"].includes(group) ||
      !["create", "edit", "comment", "close", "reopen", "review"].includes(action)
    ) {
      return
    }
  }
  const closing = ["close", "reopen"].includes(action)
  const { values, operands } = options(args, closing ? new Set([...ghRepoOptions, "-c", "--comment"]) : ghOptions)
  const repos = [...leadingRepo, ...values.filter(([key]) => ghRepoOptions.has(key)).map(([, value]) => value)]
  const content = values.filter(([key]) => !ghRepoOptions.has(key))
  return { repos, content, operands: tool === "gh" && action !== "create" ? operands : [] }
}

function ghCurrentRepos(dir) {
  const remotes = gitRead(dir, [], ["remote", "-v"])
  const repos = new Map()
  for (const [, name, url] of remotes.matchAll(/^([^\t\n]+)\t(.+) \(fetch\)$/gm)) {
    if (!repos.has(name)) repos.set(name, githubRepo(url))
  }
  const defaults = gitRead(dir, [], ["config", "--get-regexp", "^remote\\..*\\.gh-resolved$"])
  const selected = [...defaults.matchAll(/^remote\.(.+)\.gh-resolved (.+)$/gm)].map(([, name, value]) =>
    repos.get(name) ? (value === "base" ? repos.get(name) : slug(value)) : undefined,
  )
  return selected.length ? selected : [...repos.values()]
}

function ghRepoAllowed({ repos, operands }, dir, assignments, allowed) {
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

function checkPayloads(payloads, context, exempt) {
  const { terms, repoSelectionChanged } = context
  let reason
  if (payloads.some(value => terms.some(term => value.toLowerCase().includes(term)))) reason = blocked
  else if (payloads.some(value => value.includes(unknown))) reason = unverified
  if (!reason) return
  const allowed = context.allowedRepos()
  if (repoSelectionChanged || !allowed.size || !exempt(allowed)) throw reason
}

function checkTree(node, dir, context, pipeInput) {
  if (!node || typeof node !== "object") return dir
  if (Array.isArray(node)) {
    for (const item of node) dir = checkTree(item, dir, context)
    return dir
  }
  const { Cmd: cmd, Redirs: redirs = [] } = node
  if (cmd?.Type === "BinaryCmd") {
    const op = operator(cmd, context.source)
    const leftDir = checkTree(cmd.X, dir, context)
    const piped = ["|", "|&"].includes(op)
    const left = cmd.X.Cmd?.Args?.map(arg => text(arg.Parts)) ?? []
    const fromCat = piped && left[0] === "cat" && left.length === 2 ? fileText(dir, left[1]) : undefined
    const rightDir = checkTree(cmd.Y, op === "&&" ? leftDir : dir, context, fromCat)
    return op === "&&" ? rightDir : dir
  }
  if (cmd?.Type === "Block") return checkTree(cmd.Stmts, dir, context)
  if (cmd?.Type === "CallExpr") {
    const assignments = new Map(cmd.Assigns?.map(assign => [assign.Name.Value, text(assign.Value?.Parts)]))
    const args = commandArgs(cmd.Args?.map(arg => text(arg.Parts)) ?? [], assignments)
    let tool = basename(args.shift() ?? "")
    if (!tool || tool === "export" || tool === "unset") {
      const names = [...assignments.keys(), ...args.map(arg => arg.split("=", 1)[0])]
      if (names.some(name => name === "GH_REPO" || name === "GH_HOST" || gitInspectionEnv.test(name))) {
        context.repoSelectionChanged = true
      }
    }
    if (tool === "cd" && args.length === 1 && !args[0].startsWith("-")) return resolve(dir, args[0])
    if (["bash", "sh"].includes(tool) && args[0] && !args[0].startsWith("-")) tool = basename(args.shift())
    const stdin = () => stdinText(redirs, dir, pipeInput, context.source)
    if (tool === "git") {
      const git = gitInvocation(args, dir, assignments)
      checkPayloads(gitPayloads(git, stdin, context.pendingIndex), context, allowed => gitRepoAllowed(git, allowed))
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
      const gh = ghInvocation(tool, args)
      if (gh) {
        const payloads = gh.content.map(([key, value]) => {
          if (!ghFiles.has(key)) return value ?? unknown
          return value === "-" ? stdin() : fileText(dir, value)
        })
        checkPayloads(payloads, context, allowed => ghRepoAllowed(gh, dir, assignments, allowed))
      }
    }
  }
  for (const value of Object.values(node)) checkTree(value, dir, context)
  return dir
}

function readLines(name, optional = false) {
  try {
    return readFileSync(join(config, name), "utf8")
      .split(/\r?\n/)
      .map(term => term.trim().toLowerCase())
      .filter(Boolean)
  } catch (error) {
    if (optional || error.code === "ENOENT") return []
    throw unverified
  }
}

function check() {
  const toolInput = readFileSync(0, "utf8")
  const terms = readLines("blocked-terms")
  if (!terms.length) return
  const input = JSON.parse(toolInput)
  const command = input.tool_input?.command
  if (typeof command !== "string" || !/\b(?:git|gh|pr-body-update\.sh)\b/.test(command)) return
  const parsed = spawnSync("shfmt", ["-ln", "bash", "-tojson"], { input: command, encoding: "utf8", timeout: 2000 })
  if (parsed.status !== 0) throw unverified
  let allowed
  checkTree(JSON.parse(parsed.stdout), input.cwd || cwd(), {
    terms,
    allowedRepos: () => (allowed ??= new Set(readLines("blocked-terms-allowed-repos", true))),
    pendingIndex: new Set(),
    source: Buffer.from(command),
  })
}

try {
  check()
} catch (error) {
  deny(error === blocked ? blocked : unverified)
}
