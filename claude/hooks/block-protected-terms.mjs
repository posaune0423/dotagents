#!/usr/bin/env bun
import { Buffer } from "node:buffer"
import { spawnSync } from "node:child_process"
import { readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"
import { cwd, env, stdout } from "node:process"

const config = join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "dotagents", "blocked-terms")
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
const ghOptions = new Set([...ghFiles, "-b", "--body", "-t", "--title", "--comment", "-R", "--repo"])
const branchOptions = new Set(["-b", "-B"])
const switchOptions = new Set(["-c", "-C", "--create", "--force-create", "--orphan"])
const gitGlobalValues = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"])
const gitInspectionEnv =
  /^GIT_(?:INDEX_FILE|DIR|WORK_TREE|COMMON_DIR|NAMESPACE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG(?:_.*)?)$/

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

function addedLines(diff) {
  if (diff === unknown) return unknown
  return diff
    .split("\n")
    .filter(line => line.startsWith("+"))
    .map(line => line.slice(1))
    .join("\n")
}

function gitPayloads(args, dir, stdin, pendingIndex, assignments) {
  const original = dir
  const location = []
  while (args[0]?.startsWith("-")) {
    const option = args.shift()
    const key = option.split("=", 1)[0]
    const value = key === option && gitGlobalValues.has(key) ? args.shift() : undefined
    if (["-C", "--git-dir", "--work-tree"].includes(key)) {
      location.push(option)
      if (value !== undefined) location.push(value)
      if (key === "-C" && value) dir = resolve(dir, value)
    }
  }
  const sub = args.shift()
  if (["add", "update-index"].includes(sub)) pendingIndex.add(dir)
  const changedInspection = assignments.some(name => gitInspectionEnv.test(name))
  if (sub === "commit") {
    const { values, flags, operands } = options(args, commitOptions, "aisqvnoep")
    if (flags.has("--dry-run") || flags.has("--help")) return []
    if (
      changedInspection ||
      pendingIndex.has(dir) ||
      ["--pathspec-from-file", "-p", "--interactive", "--patch"].some(flag => flags.has(flag))
    )
      return [unknown]
    // Git opens -F/-t relative to the last -C. Git plumbing uses the original cwd.
    const messages = values.map(([key, value]) => {
      if (commitFiles.has(key)) return value === "-" ? stdin() : fileText(dir, value)
      if (commitRefs.has(key)) {
        const ref = value?.replace(/^(amend|reword):/, "")
        return ref && !ref.startsWith("-")
          ? gitRead(original, location, ["show", "-s", "--format=%B", ref, "--"])
          : unknown
      }
      return value ?? unknown
    })
    if (
      flags.has("--amend") &&
      !values.some(([key]) => commitText.has(key) || commitFiles.has(key) || commitRefs.has(key))
    ) {
      messages.push(gitRead(original, location, ["show", "-s", "--format=%B", "HEAD", "--"]))
    }

    const diff = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "-U0"]
    const staged = () => gitRead(original, location, [...diff, "--cached", "--"])
    const stagedOrWorktree = flags.has("-a") || flags.has("--all") || operands.length > 0
    if (stagedOrWorktree) {
      const head = gitRead(original, location, ["rev-parse", "--verify", "HEAD"])
      const base = head === unknown ? gitRead(original, location, ["hash-object", "-t", "tree", "--stdin"]) : head
      messages.push(addedLines(gitRead(original, location, [...diff, base.trim(), "--", ...operands])))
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
  if (sub === "push") {
    const { flags, operands } = options(
      args,
      new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]),
      "ufvqnd",
    )
    if (["--delete", "-d", "--dry-run", "-n"].some(flag => flags.has(flag))) return []
    const refs = operands.slice(flags.has("--repo") ? 0 : 1).map(ref => ref.replace(/^\+/, ""))
    if (refs.some(ref => ref.includes("*"))) return [unknown]
    const mirror = flags.has("--mirror")
    const matching = flags.has("--all") || flags.has("--branches") || refs.includes(":")
    if (changedInspection && (mirror || matching || !refs.length)) return [unknown]
    if (mirror || matching) {
      const patterns = mirror ? [] : ["refs/heads/"]
      const names = gitRead(original, location, ["for-each-ref", "--format=%(refname)", ...patterns])
      return [names]
    }
    if (!refs.length) {
      const branch = gitRead(original, location, ["branch", "--show-current"])
      return branch === unknown ? [] : [branch.trim()]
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
      while (/^[\w]+=/u.test(args[0] ?? "")) assignments.push(args.shift().split("=", 1)[0])
    }
  }
  return args
}

function ghPayloads(tool, args, dir, stdin) {
  if (tool === "gh") {
    while (args[0] === "-R" || args[0] === "--repo" || args[0]?.startsWith("--repo=")) {
      args.splice(0, args[0].includes("=") ? 1 : 2)
    }
    const [group, action] = args.splice(0, 2)
    if (
      !["pr", "issue"].includes(group) ||
      !["create", "edit", "comment", "close", "reopen", "review"].includes(action)
    ) {
      return []
    }
    if (["close", "reopen"].includes(action)) {
      return options(args, new Set(["-c", "--comment"])).values.map(([, value]) => value ?? unknown)
    }
  }
  return options(args, ghOptions)
    .values.filter(([key]) => key !== "-R" && key !== "--repo")
    .map(([key, value]) => {
      if (!ghFiles.has(key)) return value ?? unknown
      return value === "-" ? stdin() : fileText(dir, value)
    })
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
    const assignments = cmd.Assigns?.map(assign => assign.Name.Value) ?? []
    const args = commandArgs(cmd.Args?.map(arg => text(arg.Parts)) ?? [], assignments)
    let tool = basename(args.shift() ?? "")
    if (tool === "cd" && args.length === 1 && !args[0].startsWith("-")) return resolve(dir, args[0])
    if (["bash", "sh"].includes(tool) && args[0] && !args[0].startsWith("-")) tool = basename(args.shift())
    const stdin = () => stdinText(redirs, dir, pipeInput, context.source)
    const payloads =
      tool === "git"
        ? gitPayloads(args, dir, stdin, context.pendingIndex, assignments)
        : ["gh", "gh-pr-create-with-meta.sh", "pr-body-update.sh"].includes(tool)
          ? ghPayloads(tool, args, dir, stdin)
          : []
    if (payloads.some(value => context.terms.some(term => value.toLowerCase().includes(term)))) throw blocked
    if (payloads.some(value => value.includes(unknown))) throw unverified
  }
  for (const value of Object.values(node)) checkTree(value, dir, context)
  return dir
}

function check() {
  const toolInput = readFileSync(0, "utf8")
  let terms
  try {
    terms = readFileSync(config, "utf8")
      .split(/\r?\n/)
      .map(term => term.trim().toLowerCase())
      .filter(Boolean)
  } catch (error) {
    if (error.code === "ENOENT") return
    throw unverified
  }
  if (!terms.length) return
  const input = JSON.parse(toolInput)
  const command = input.tool_input?.command
  if (typeof command !== "string" || !/\b(?:git|gh|pr-body-update\.sh)\b/.test(command)) return
  const parsed = spawnSync("shfmt", ["-ln", "bash", "-tojson"], { input: command, encoding: "utf8", timeout: 2000 })
  if (parsed.status !== 0) throw unverified
  checkTree(JSON.parse(parsed.stdout), input.cwd || cwd(), {
    terms,
    pendingIndex: new Set(),
    source: Buffer.from(command),
  })
}

try {
  check()
} catch (error) {
  deny(error === blocked ? blocked : unverified)
}
