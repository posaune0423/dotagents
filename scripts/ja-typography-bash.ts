import { readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, resolve } from "node:path"
import { fixTypography } from "./ja-typography"

// The subset of `shfmt -tojson` output used here. Offsets are UTF-8 bytes.
type ShellNode = {
  Type?: string
  Pos: { Offset: number }
  End: { Offset: number }
  OpPos?: { Offset: number }
  Cmd?: ShellNode
  Stmts?: ShellNode[]
  X?: ShellNode
  Y?: ShellNode
  Args?: ShellNode[]
  Redirs?: ShellNode[]
  Parts?: ShellNode[]
  Word?: ShellNode
  Hdoc?: ShellNode
  N?: { Value: string }
  Param?: { Value: string }
  Short?: boolean
  Dollar?: unknown
  Value?: string
}
type Assignment = { Name: { Value: string }; Value?: ShellNode; Append?: boolean }
type Variables = ReadonlyMap<string, string | undefined>
type Call = { statement: ShellNode; args: ShellNode[]; words: (string | undefined)[] }
type Heredoc = { kind: "heredoc"; delimiter: string; start: number; end: number }
type Tool = "commit" | "pr"
export type BashText = { tool: Tool; start: number; end: number } & (
  | Heredoc
  | { kind: "literal"; value: string }
  | { kind: "file"; path: string }
)

const sizeLimit = 256 * 1024
const bodyFileLimit = 48 * 1024
const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u
const publishes = /\bcommit\b|\bpr\s+(?:create|edit)\b/
const fileOption = /\s(?:-[a-zA-Z]*F|--file|--body-file)\b/
const textFlags = { commit: ["-m", "--message"], pr: ["-b", "--body", "-t", "--title"] }
const fileFlags = { commit: ["-F", "--file"], pr: ["-F", "--body-file"] }
// Commands that leave a body file unchanged for a later command that publishes it.
const readOnly = new Set(
  "[ basename cat cd date dirname echo false grep head ls printf pwd set sleep tail test true wc".split(" "),
)
const readOnlyGit = new Set("add branch commit diff fetch log push rev-parse show status".split(" "))

function parseShell(command: string) {
  const parsed = Bun.spawnSync(["shfmt", "-ln", "bash", "-tojson"], {
    stdin: Buffer.from(command),
    stdout: "pipe",
    stderr: "ignore",
    timeout: 500,
    maxBuffer: 8 * 1024 * 1024,
  })
  if (parsed.success) return JSON.parse(parsed.stdout.toString()) as ShellNode
}

/** The value of a word, or undefined when it depends on anything but known variables. */
function literal(word: ShellNode | undefined, variables: Variables = new Map()): string | undefined {
  if (!word) return
  let result = ""
  for (const [index, part] of (word.Parts ?? []).entries()) {
    let value: string | undefined
    if (part.Type === "ParamExp" && part.Short) {
      value = variables.get(part.Param?.Value ?? "")
      // An unquoted value can be split or expanded again.
      if (word.Type !== "DblQuoted" && value && /[\s*?[\]]/.test(value)) return
    } else if (part.Type === "SglQuoted" && !part.Dollar) value = part.Value ?? ""
    else if (part.Type === "DblQuoted" && !part.Dollar) value = literal(part, variables)
    else if (part.Type === "Lit" && word.Type === "DblQuoted") {
      value = part.Value?.replace(/\\([\\`"$\n])/g, (_, char: string) => (char === "\n" ? "" : char))
    } else if (part.Type === "Lit") {
      value = index === 0 ? part.Value?.replace(/^~(?=\/|$)/, homedir()) : part.Value
      if (value && /[*?[\]{}~]/.test(value.replace(/\\[\s\S]/g, ""))) return
      value = value?.replace(/\\([\s\S])/g, (_, char: string) => (char === "\n" ? "" : char))
    }
    if (value === undefined) return
    result += value
  }
  return result
}

function readCalls(tree: ShellNode) {
  const statements: ShellNode[] = []
  const variables = new Map<string, string | undefined>([["HOME", homedir()]])
  function visit(node: unknown) {
    if (!node || typeof node !== "object") return
    if (Array.isArray(node)) return node.forEach(visit)
    const { Cmd, Redirs } = node as ShellNode
    if (Redirs?.length || Cmd?.Args?.length) statements.push(node as ShellNode)
    // Assignments, declarations, and loop variables. A name bound twice has no single value.
    const { Name, Value, Append } = node as Partial<Assignment>
    if (Name?.Value) {
      variables.set(Name.Value, variables.has(Name.Value) || Append ? undefined : literal(Value, variables))
    }
    Object.values(node).forEach(visit)
  }
  visit(tree)
  const calls = statements
    .sort((a, b) => a.Pos.Offset - b.Pos.Offset)
    .map((statement): Call => {
      const args = (statement.Cmd?.Type === "CallExpr" && statement.Cmd.Args) || []
      return { statement, args, words: args.map(arg => literal(arg, variables)) }
    })
  return { calls, variables }
}

function gitCommand(words: Call["words"]) {
  if (words[0] !== "git") return
  let index = 1
  let directory: { path: string | undefined } | undefined
  for (; words[index] === "-C" || words[index] === "-c"; index += 2) {
    if (words[index] === "-C") directory = { path: words[index + 1] }
  }
  return { name: words[index], from: index + 1, directory }
}

function publisher(words: Call["words"]): { tool: Tool; from: number } | undefined {
  if (words[0] === "gh" && words[1] === "pr" && (words[2] === "create" || words[2] === "edit")) {
    return { tool: "pr", from: 3 }
  }
  const git = gitCommand(words)
  if (git?.name === "commit") return { tool: "commit", from: git.from }
}

function readOptions({ args, words }: Call, from: number) {
  const options = []
  for (let index = from; index < args.length && words[index] !== "--"; index++) {
    const word = words[index]
    if (!word?.startsWith("-")) continue
    const start = args[index].Pos.Offset
    const attached = /^(--[\w-]+)=([\s\S]*)$/.exec(word)
    if (attached) {
      options.push({ flag: attached[1], start, end: args[index].End.Offset, value: attached[2] })
      continue
    }
    // Git and gh accept grouped short switches such as -qam.
    const flag = /^-[a-zA-Z]+$/.test(word) ? "-" + word.slice(-1) : word
    if (![...Object.values(textFlags), ...Object.values(fileFlags)].flat().includes(flag)) continue
    const arg = args.at(index + 1)
    if (!arg) break
    const grouped = word.length > 2 && !word.startsWith("--") ? word.slice(0, -1) + " " : ""
    options.push({ flag, start, end: arg.End.Offset, value: words[++index], arg, grouped })
  }
  return options
}

function heredoc(statement: ShellNode, source: Buffer): Heredoc | undefined {
  const inputs = statement.Redirs?.filter(redirect => redirect.Hdoc) ?? []
  const [input] = inputs
  if (inputs.length !== 1 || !input.OpPos || !input.Hdoc || (input.N && input.N.Value !== "0")) return
  const operator = source.toString("utf8", input.OpPos.Offset, input.Word?.End.Offset)
  const delimiter = /^<<[ \t]*(['"])(\w+)\1$/.exec(operator)?.[2]
  if (!delimiter) return
  const start = input.Hdoc.Pos.Offset
  const end = input.Hdoc.End.Offset - delimiter.length
  if (end <= start || source.toString("utf8", end - 1, end + delimiter.length) !== "\n" + delimiter) return
  return { kind: "heredoc", delimiter, start, end }
}

function isCat(statement: ShellNode) {
  return statement.Cmd?.Args?.length === 1 && literal(statement.Cmd.Args[0]) === "cat"
}

/** The heredoc in `"$(cat <<'EOF' ... EOF)"`. */
function catMessage(word: ShellNode, source: Buffer) {
  const quote = word.Parts?.length === 1 ? word.Parts[0] : undefined
  const substitution = quote?.Type === "DblQuoted" && quote.Parts?.length === 1 ? quote.Parts[0] : undefined
  if (substitution?.Type !== "CmdSubst" || substitution.Stmts?.length !== 1) return
  const [statement] = substitution.Stmts
  if (isCat(statement) && statement.Redirs?.length === 1) return heredoc(statement, source)
}

function leavesUnchanged({ statement, words }: Call, path: string, variables: Variables, source: Buffer) {
  const [name = "", , action = ""] = words
  const readsOnly =
    readOnly.has(name) ||
    readOnlyGit.has(gitCommand(words)?.name ?? "") ||
    (name === "gh" && !["checkout", "clone", "download"].includes(action))
  return (
    readsOnly &&
    (statement.Redirs ?? []).every(redirect => {
      const operator = source.toString("utf8", redirect.OpPos?.Offset, redirect.Word?.Pos.Offset).trim()
      const target = literal(redirect.Word, variables)
      return (
        operator.startsWith("<") || operator === ">&" || (!!target && isAbsolute(target) && resolve(target) !== path)
      )
    })
  )
}

/** Splits `a && b && c` into its commands. */
function chain(statement: ShellNode, source: Buffer): ShellNode[] {
  const { Cmd: list } = statement
  if (list?.Type !== "BinaryCmd" || !list.X || !list.Y || !list.OpPos) return [statement]
  if (source.toString("utf8", list.OpPos.Offset, list.OpPos.Offset + 2) !== "&&") return [statement]
  return [...chain(list.X, source), ...chain(list.Y, source)]
}

/** The directory for relative body paths, undefined when unknown. Returns false when a directory is not usable. */
function workingDirectory(
  tree: ShellNode,
  calls: Call[],
  cwd: string,
  source: Buffer,
  usable: (dir: string) => boolean,
) {
  const first = tree.Stmts?.flatMap(statement => chain(statement, source)).find(
    ({ Cmd }) => Cmd?.Type !== "CallExpr" || Cmd.Args?.length,
  )
  let directory: string | undefined = cwd
  for (const { statement, words } of calls) {
    const moves = words[0] === "cd" || words[0] === "pushd"
    const target = moves ? { path: words[1] } : gitCommand(words)?.directory
    if (!target) continue
    // Every directory the command enters must be known so that its opt-out file can be checked.
    if (!target.path || !usable(resolve(directory ?? cwd, target.path))) return false
    if (moves) directory = statement === first ? resolve(cwd, target.path) : undefined
  }
  return directory
}

/** Finds commit messages, PR titles, and PR bodies whose text is known before the command runs. */
export function findBashTexts(command: string, cwd: string, usable: (dir: string) => boolean): BashText[] {
  if (Buffer.byteLength(command) > sizeLimit || !publishes.test(command)) return []
  if (!kana.test(command) && !fileOption.test(command)) return []
  const tree = parseShell(command)
  if (!tree) return []
  const source = Buffer.from(command)
  const { calls, variables } = readCalls(tree)
  if (!calls.some(({ words }) => publisher(words))) return []
  const directory = workingDirectory(tree, calls, cwd, source, usable)
  if (directory === false) return []

  // Compare paths by value, or by source text when the value is known only at run time.
  const pathKey = (word: ShellNode | undefined) =>
    word && (literal(word, variables) ?? source.toString("utf8", word.Pos.Offset, word.End.Offset).replaceAll('"', ""))

  const texts: BashText[] = []
  for (const [position, call] of calls.entries()) {
    const target = publisher(call.words)
    if (!target) continue
    const { tool, from } = target
    const options = readOptions(call, from)
    const bodies = options.filter(({ flag }) => flag !== "-t" && flag !== "--title")
    for (const { flag, start, end, value, arg, grouped = "" } of options) {
      if (textFlags[tool].includes(flag)) {
        const message = arg && catMessage(arg, source)
        const constant = literal(arg)
        if (message) texts.push({ tool, ...message })
        else if (arg && constant !== undefined) {
          texts.push({ tool, kind: "literal", value: constant, start: arg.Pos.Offset, end })
        }
        continue
      }
      if (!fileFlags[tool].includes(flag) || bodies.length !== 1) continue
      if (value === "-") {
        const input = heredoc(call.statement, source)
        if (input) texts.push({ tool, ...input })
        continue
      }
      // Correct a body file at the heredoc that writes it in the same command.
      const path = arg ? pathKey(arg) : value
      const earlier = calls.slice(0, position)
      const writers = earlier.filter(({ statement }) =>
        statement.Redirs?.some(redirect => !redirect.Hdoc && pathKey(redirect.Word) === path),
      )
      if (writers.length) {
        for (const { statement } of writers) {
          const written = isCat(statement) && heredoc(statement, source)
          if (written) texts.push({ tool, ...written })
        }
        continue
      }
      if (!value || grouped || (!isAbsolute(value) && (!directory || gitCommand(call.words)?.directory))) continue
      const file = resolve(directory ?? "/", value)
      if (earlier.every(other => leavesUnchanged(other, file, variables, source))) {
        texts.push({ tool, kind: "file", path: file, start, end })
      }
    }
  }
  return texts
    .sort((a, b) => a.start - b.start)
    .filter((text, index, sorted) => index === 0 || text.start >= sorted[index - 1].end)
}

function readBody(path: string) {
  const stat = statSync(path, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.size > bodyFileLimit) return
  const bytes = readFileSync(path)
  const text = bytes.toString("utf8")
  if (!text.includes("\0") && Buffer.from(text).equals(bytes)) return text
}

function replacement(text: BashText, source: Buffer) {
  const original =
    text.kind === "file"
      ? readBody(text.path)
      : text.kind === "literal"
        ? text.value
        : source.toString("utf8", text.start, text.end)
  if (original === undefined) return
  const fixed = fixTypography(original)
  if (fixed === original) return
  const before = original.split("\n")
  const lines = fixed.split("\n")
  // Git can drop message lines that start with a comment character.
  if (text.tool === "commit" && lines.some((line, i) => line.startsWith("#") && !before[i]?.startsWith("#"))) return
  if (text.kind === "heredoc") return lines.includes(text.delimiter) ? undefined : fixed
  const quoted = "'" + fixed.replaceAll("'", "'\\''") + "'"
  if (text.kind === "literal") return quoted
  return (text.tool === "commit" ? "--message " : "--body ") + quoted
}

export function fixBashTypography(command: string, cwd: string, usable: (dir: string) => boolean) {
  const source = Buffer.from(command)
  let result = ""
  let offset = 0
  for (const text of findBashTexts(command, cwd, usable)) {
    const value = replacement(text, source)
    if (value === undefined) continue
    result += source.toString("utf8", offset, text.start) + value
    offset = text.end
  }
  const changed = result + source.toString("utf8", offset)
  if (offset && Buffer.byteLength(changed) <= sizeLimit) return changed
}
