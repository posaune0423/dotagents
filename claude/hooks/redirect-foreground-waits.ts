import { readFileSync } from "node:fs"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"

type Ast = Record<string, unknown>
type Args = Array<string | undefined>

const ciHint = "Use create-pr's scripts/wait-ci.ts to read CI once and hand off the wake-up, then end the turn."
const sleepHint = "Register an event or one-time wake-up, report the status, and end the turn."
const searchHint = "Search from the project or a named directory. Use rg --files <directory> to list files."

function object(value: unknown): Ast | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Ast
}

function nodes(value: unknown): Ast[] {
  if (!Array.isArray(value)) return []
  return (value as unknown[]).filter((item): item is Ast => object(item) !== undefined)
}

function word(value: unknown): string | undefined {
  const parts = nodes(object(value)?.Parts)
  const part = parts[0]
  if (parts.length !== 1) return
  if ((part.Type === "Lit" || (part.Type === "SglQuoted" && !part.Dollar)) && typeof part.Value === "string")
    return part.Value
  if (part.Type === "DblQuoted" && !part.Dollar && typeof part.Parts === "object") return word(part)
}

function commandName(name: string | undefined) {
  return name && basename(name)
}

function systemAccount() {
  // Bun's userInfo reads HOME and USER. Query the effective UID with a system tool instead.
  const uid = process.geteuid?.()
  if (uid === undefined) return
  const mac = process.platform === "darwin"
  const tool = mac
    ? "/usr/bin/dscacheutil"
    : (Bun.which("/usr/bin/getent") ?? Bun.which("/run/current-system/sw/bin/getent"))
  if (!tool) return
  const cmd = mac ? [tool, "-q", "user", "-a", "uid", String(uid)] : [tool, "passwd", String(uid)]
  const result = Bun.spawnSync(cmd, { env: {}, stdout: "pipe", stderr: "ignore", timeout: 750 })
  if (!result.success) return
  const record = result.stdout.toString().trim()
  if (mac) return { username: /^name: (.+)$/m.exec(record)?.[1], home: /^dir: (.+)$/m.exec(record)?.[1] }
  const fields = record.split(":")
  return { username: fields[0], home: fields[5] }
}

// Codex requires an approval with every rewrite, so rewrite only the gh that a known installer owns.
function resolvesToInstalledGh() {
  const gh = Bun.which("gh")
  if (!gh) return false
  const directory = dirname(resolve(gh))
  if (
    [
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/run/current-system/sw/bin",
      "/nix/var/nix/profiles/default/bin",
    ].includes(directory)
  )
    return true

  const account = systemAccount()
  if (!account) return false
  const { home, username } = account
  if (username && directory === join("/etc/profiles/per-user", username, "bin")) return true
  if (!home || !isAbsolute(home)) return false
  const mise = join(home, ".local/share/mise")
  return (
    [join(mise, "shims"), join(home, ".nix-profile/bin"), join(home, ".local/state/nix/profile/bin")].includes(
      directory,
    ) || directory.startsWith(join(mise, "installs/github-cli/"))
  )
}

function parse(command: string) {
  const result = Bun.spawnSync(["shfmt", "-ln", "bash", "-tojson"], {
    stdin: Buffer.from(command),
    stdout: "pipe",
    stderr: "ignore",
    maxBuffer: 1024 * 1024,
    timeout: 750,
  })
  if (!result.success) throw new Error()
  return object(JSON.parse(result.stdout.toString()))
}

const ciValueFlags = new Set(["-R", "--repo", "--json", "-q", "--jq", "-t", "--template"])

function booleanFlag(arg: string | undefined, flag: string) {
  if (arg === flag) return true
  if (!arg?.startsWith(`${flag}=`)) return
  // gh uses pflag, which accepts Go's strconv.ParseBool spellings.
  const value = arg.slice(flag.length + 1)
  if (["1", "t", "T", "true", "True", "TRUE"].includes(value)) return true
  if (["0", "f", "F", "false", "False", "FALSE"].includes(value)) return false
}

function intervalFitsDuration(value = ""): boolean | undefined {
  // pflag uses Go's base-0 integer syntax, including legacy octal and separators.
  const match = /^([+-]?)(0x(?:_?[\da-f])+|0o(?:_?[0-7])+|0b(?:_?[01])+|0(?:_?[0-7])*|[1-9](?:_?\d)*)$/i.exec(value)
  if (!match) return
  const [, sign, literal] = match
  const digits = literal.replaceAll("_", "")
  const magnitude = BigInt(/^0[0-7]+$/.test(digits) ? `0o${digits}` : digits)
  const seconds = sign === "-" ? -magnitude : magnitude
  // Each flag must parse as an int on 64-bit gh. Only the last becomes a duration.
  if (BigInt.asIntN(64, seconds) !== seconds) return
  return magnitude <= 9_223_372_036n
}

function readInterval(args: Args, index: number) {
  const arg = args[index]
  if (arg === "--interval" || arg === "-i")
    return { endIndex: index + 1, fitsDuration: intervalFitsDuration(args[index + 1]) }
  const attached = /^(?:--interval=|-i=?)(.*)$/.exec(arg ?? "")
  if (attached) return { endIndex: index, fitsDuration: intervalFitsDuration(attached[1]) }
}

function inspectGh([executable, group, action, ...args]: Args) {
  if (group !== "pr" || action !== "checks") {
    if (group !== "run" || action !== "watch") return
    const output = [executable, "run", "view"]
    let runId = false
    let fitsDuration = true
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]
      if (booleanFlag(arg, "--compact") !== undefined) continue
      if (arg && booleanFlag(arg, "--exit-status") !== undefined) {
        output.push(arg)
        continue
      }
      const interval = readInterval(args, index)
      if (interval) {
        if (interval.fitsDuration === undefined) return { hint: ciHint }
        fitsDuration = interval.fitsDuration
        index = interval.endIndex
        continue
      }
      if ((arg === "-R" || arg === "--repo") && /^[\w./-]+$/.test(args[index + 1] ?? "")) {
        output.push(arg, args[++index])
      } else if (!runId && arg && /^\d+$/.test(arg)) {
        output.push(arg)
        runId = true
      } else return { hint: ciHint }
    }
    return { hint: ciHint, replacement: runId && fitsDuration ? output : undefined }
  }
  let watch = false
  let safe = true
  let fitsDuration = true
  const output = [executable, "pr", "checks"]
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === "--") {
      output.push(...args.slice(index))
      break
    }
    const watchFlag = booleanFlag(arg, "--watch")
    if (watchFlag !== undefined) {
      watch = watchFlag
      continue
    }
    if (booleanFlag(arg, "--fail-fast") !== undefined) continue
    const interval = readInterval(args, index)
    if (interval) {
      if (interval.fitsDuration === undefined) safe = false
      else fitsDuration = interval.fitsDuration
      index = interval.endIndex
      continue
    }
    const flag = arg?.split("=", 1)[0]
    if (ciValueFlags.has(flag ?? "")) {
      const value = flag === arg ? args[++index] : undefined
      output.push(arg)
      if (flag === arg) output.push(value)
      safe &&= flag === "-R" || flag === "--repo"
    } else {
      output.push(arg)
      safe &&=
        booleanFlag(arg, "--required") !== undefined ||
        Boolean(arg && /^[\w./:@%+-]+$/.test(arg) && !arg.startsWith("-"))
    }
  }
  if (watch) return { hint: ciHint, replacement: safe && fitsDuration ? output : undefined }
}

function* walk(value: unknown, depth = 0): Generator<Ast> {
  if (depth > 80) return
  if (Array.isArray(value)) {
    for (const child of value as unknown[]) yield* walk(child, depth + 1)
    return
  }
  const node = object(value)
  if (!node || node.Type === "FuncDecl") return
  if (typeof node.Type === "string") yield node
  for (const [key, child] of Object.entries(node)) {
    if (key !== "Hdoc") yield* walk(child, depth + 1)
  }
}

function seconds(value: string | undefined) {
  return /^(?:\d+(?:\.\d+)?|\.\d+)s?$/.test(value ?? "") ? Number(value?.replace(/s$/, "")) : Infinity
}

function seqLength(items: Ast[]) {
  const [part, ...rest] = nodes(items[0]?.Parts)
  if (items.length !== 1 || rest.length || part?.Type !== "CmdSubst") return
  const [name, ...bounds] = nodes(object(nodes(part.Stmts)[0]?.Cmd)?.Args).map(word)
  if (name !== "seq" || !bounds.length || bounds.length > 2 || !bounds.every(bound => /^\d+$/.test(bound ?? ""))) return
  const last = Number(bounds.at(-1))
  return Math.max(0, last - (bounds.length === 2 ? Number(bounds[0]) : 1) + 1)
}

function boundedFor(loop: Ast) {
  const iterator = object(loop.Loop)
  if (iterator?.Type !== "WordIter") return Infinity
  const items = nodes(iterator.Items)
  const sequence = seqLength(items)
  if (sequence !== undefined) return sequence
  const words = items.map(word)
  const range = /^\{(\d+)\.\.(\d+)\}$/.exec(words[0] ?? "")
  if (words.length === 1 && range) return Math.abs(Number(range[1]) - Number(range[2])) + 1
  return words.length && words.every(item => item && /^[\w.-]+$/.test(item)) ? words.length : Infinity
}

function loopWait(loop: Ast, timeout: number) {
  const calls = [...walk([loop.Cond, loop.Do])]
    .filter(node => node.Type === "CallExpr")
    .map(node => nodes(node.Args).map(word))
  const sleeps = calls.filter(([name]) => commandName(name) === "sleep")
  if (!sleeps.length) return false
  const pauses = sleeps.reduce((total, [, duration]) => total + seconds(duration), 0)
  return timeout > 30 && (loop.Type !== "ForClause" || boundedFor(loop) * pauses > 30)
}

function inspect(
  command: string,
  background: boolean,
  timeout = Infinity,
  depth = 0,
):
  | {
      hint: string
      command?: string
    }
  | undefined {
  if (depth > 3 || !/\b(?:gh|sleep|find|bfs)\b/.test(command)) return
  const tree = parse(command)
  const statements = nodes(tree?.Stmts)
  const statement = statements.length === 1 ? statements[0] : undefined
  const simple = statement && !statement.Background && !statement.Negated && !nodes(statement.Redirs).length
  for (const node of walk(tree)) {
    if (!background && (node.Type === "WhileClause" || node.Type === "ForClause") && loopWait(node, timeout))
      return { hint: sleepHint }
    if (node.Type !== "CallExpr") continue
    const words = nodes(node.Args).map(word)
    const hasTimeout = /^g?timeout$/.test(commandName(words[0]) ?? "")
    const args = words.slice(hasTimeout ? 2 : 0)
    const name = commandName(args[0])
    if (name === "find" || name === "bfs") {
      for (const path of args.slice(1)) {
        if (/^\/+\.?\/*$/.test(path ?? "")) return { hint: searchHint }
        if (!path || (/^[-!(]/.test(path) && !/^-(?:H|L|P|E|X|s|x|d|f|-)$/.test(path))) break
      }
    }
    if (!background && name === "gh") {
      const ci = inspectGh(args)
      if (!ci) continue
      const replacement = ci.replacement
      if (
        simple &&
        !hasTimeout &&
        args[0] === "gh" &&
        statement.Cmd === node &&
        !nodes(node.Assigns).length &&
        replacement?.every(arg => arg && /^[\w./:@%+=,-]+$/.test(arg))
      )
        return { hint: ci.hint, command: replacement.join(" ") }
      return { hint: ci.hint }
    }
    const [shell, flag, script] = args
    if (/^(?:bash|sh|zsh)$/.test(commandName(shell) ?? "") && /^-[a-z]*c[a-z]*$/.test(flag ?? "") && script) {
      const inner = inspect(script, background, hasTimeout ? seconds(words[1]) : timeout, depth + 1)
      if (inner) return { hint: inner.hint }
    }
  }
}

try {
  const event = object(JSON.parse(readFileSync(0, "utf8")))
  const input = object(event?.tool_input)
  const command = input?.command
  if (input && typeof command === "string") {
    const host = process.argv[2]
    const result = inspect(command, host === "claude" && input.run_in_background === true)
    // In auto mode Claude Code can deny a rewrite that has no approval, so only the hint is safe there.
    const canRewrite =
      host !== "claude" || ["default", "acceptEdits", "bypassPermissions"].includes(String(event?.permission_mode))
    if (result) {
      console.log(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            additionalContext: result.hint,
            ...(result.command &&
              canRewrite &&
              resolvesToInstalledGh() && {
                ...(host === "codex" && { permissionDecision: "allow" }),
                updatedInput: { ...input, command: result.command },
              }),
          },
        }),
      )
    }
  }
} catch {
  // Leave the original call untouched when the input or shell syntax cannot be parsed.
}
