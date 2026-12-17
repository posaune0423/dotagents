import { basename } from "node:path"

export const hosts = ["claude", "codex", "antigravity"] as const
export type Host = (typeof hosts)[number]
export type TitleSettings = { titleFormat: string; maxTitle: number }

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

export function titleProblem(title: string, maxTitle = 40, lastAsked?: string): string | null {
  const text = title.normalize("NFKC").trim()
  if (!text || /^home(?: chat)?$/iu.test(text)) return "Use a specific topic title."
  if (/https?:\/\/|[\p{Cc}\p{Zl}\p{Zp}]/iu.test(text)) return "Keep URLs and line breaks out of the title."
  if (/(?:…|\.{3})$/u.test(text) || (lastAsked && titleKey(lastAsked) === titleKey(text))) {
    return "Replace the automatic first-message title with a topic title."
  }
  if ([...graphemes.segment(title.trim())].length > maxTitle) return "Shorten the title to " + maxTitle + " graphemes."
  return null
}

export function formatTitle(topic: string, settings: TitleSettings): string {
  const title = settings.titleFormat.replace("{topic}", () => topic.trim()).trim()
  const issue = titleProblem(topic, settings.maxTitle) ?? titleProblem(title, settings.maxTitle)
  if (issue) throw new Error(issue)
  return title
}

export function titleKey(title: string): string {
  return title
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\s*:\s*/gu, ": ")
}

function identifiers(title: string): string {
  return [...title.matchAll(/(?:[\p{L}]+-)?\d+/gu)].map(match => match[0]).join("/")
}

function pairs(text: string): Set<string> {
  const chars = [...text.replace(/[\p{P}\p{Z}\s]/gu, "")]
  return new Set(chars.slice(1).map((char, i) => chars[i] + char))
}

export function compareTopics(left: string, right: string): "exact" | "near" | "different" {
  const a = titleKey(left)
  const b = titleKey(right)
  if (a === b) return "exact"
  if (identifiers(a) !== identifiers(b)) return "different"
  const first = pairs(a)
  const second = pairs(b)
  const shared = [...first].filter(pair => second.has(pair)).length
  return shared >= 3 && (2 * shared) / (first.size + second.size) >= 0.72 ? "near" : "different"
}

export function linkKey(input: string): string {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new Error("--link requires an absolute HTTP(S) URL.")
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("--link requires an HTTP(S) URL without credentials.")
  }
  const path = url.pathname.replace(/\/+$/u, "") || "/"
  if (/\.slack\.com$/u.test(url.hostname)) {
    const thread = url.searchParams.get("thread_ts")
    const parts = path.match(/^\/archives\/([^/]+)\/p(\d+)$/u)
    if (parts) return url.origin + "/archives/" + parts[1] + "/p" + (thread?.replace(".", "") ?? parts[2])
  }
  if (url.hostname === "github.com") {
    const github = path.match(/^\/([^/]+\/[^/]+)\/(pull|issues)\/(\d+)(?:\/.*)?$/u)
    if (github) return url.origin + "/" + github[1].toLowerCase() + "/" + github[2] + "/" + github[3]
  }
  if (url.hostname === "linear.app") {
    const linear = path.match(/^\/([^/]+)\/issue\/([^/]+)(?:\/.*)?$/u)
    if (linear) return url.origin + "/" + linear[1] + "/issue/" + linear[2]
  }
  return url.origin + path + url.search + url.hash
}

type ShellWord = { value: string; bare: boolean; assignment: boolean }
const assignmentPrefix = /^[A-Za-z_][A-Za-z0-9_]*=/u

// Redirect operands and heredoc contents never become executable command words.
function shellCommands(input: string): ShellWord[][] {
  const commands: ShellWord[][] = []
  const heredocs: { end: string; tabs: boolean }[] = []
  const source = input.replace(/\\\r?\n/g, "")
  let words: ShellWord[] = []
  let word = ""
  let bare = true
  let assignment = false
  let started = false
  let quote = ""
  let redirect: string | undefined

  function flushWord() {
    if (!started) return
    if (redirect === "<<" || redirect === "<<-") heredocs.push({ end: word, tabs: redirect === "<<-" })
    if (!redirect) words.push({ value: word, bare, assignment })
    redirect = undefined
    word = ""
    bare = true
    assignment = false
    started = false
  }

  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    const next = source[i + 1]
    if (quote) {
      if (char === quote) quote = ""
      else if (quote === '"' && char === "\\" && ['"', "\\", "$", "\x60"].includes(next)) word += source[++i]
      else word += char
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      bare = false
      started = true
    } else if (char === "\\" && next !== undefined) {
      word += source[++i]
      bare = false
      started = true
    } else if (char === "#" && !started) {
      i = source.indexOf("\n", i)
      if (i < 0) break
      i--
    } else if (char === "<" || char === ">") {
      if (/^\d+$/u.test(word)) {
        word = ""
        bare = true
        assignment = false
        started = false
      }
      flushWord()
      redirect = char
      if (next === char) {
        redirect += source[++i]
        if (char === "<" && ["-", "<"].includes(source[i + 1])) redirect += source[++i]
      } else if (next === "&" || next === "|") {
        redirect += source[++i]
      }
    } else if (/[\n;&|()]/u.test(char)) {
      flushWord()
      commands.push(words)
      words = []
      redirect = undefined
      if (char === "\n") {
        for (const { end, tabs } of heredocs.splice(0)) {
          while (++i < source.length) {
            const newline = source.indexOf("\n", i)
            const line = source.slice(i, newline < 0 ? undefined : newline)
            i = newline < 0 ? source.length : newline
            if ((tabs ? line.replace(/^\t+/u, "") : line) === end) break
          }
        }
      }
    } else if (/\s/u.test(char)) {
      flushWord()
    } else {
      if (char === "=" && bare && assignmentPrefix.test(word + char)) assignment = true
      word += char
      started = true
    }
  }
  flushWord()
  commands.push(words)
  return commands
}

const switches = new Set([
  "--help",
  "--json",
  "--full",
  "--once",
  "--keep-open",
  "--interrupt",
  "--paused",
  "--enabled",
  "--disabled",
  "--no-precheck",
  "--no-on",
  "--no-once",
  "--no-by",
  "--no-item",
])

export function readOptions(args: string[]) {
  const options = new Map<string, string | true>()
  const positional: string[] = []
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (!arg.startsWith("--")) {
      positional.push(arg)
      continue
    }
    const equals = arg.indexOf("=")
    if (equals >= 0) {
      options.set(arg.slice(0, equals), arg.slice(equals + 1))
    } else {
      const next = args[index + 1]
      options.set(arg, !switches.has(arg) && next !== undefined && !next.startsWith("--") ? args[++index] : true)
    }
  }
  return { options, positional }
}

type Target = "item" | "worker" | "automation" | "open" | "rename"
type BotIdentity = { id: string; name: string }

export function isSelf(address: string, bot: BotIdentity): boolean {
  const value = address.replace(/^bot:/iu, "").trim().toLowerCase()
  return value === bot.id.toLowerCase() || value === bot.name.toLowerCase()
}

const shellPrefixes = new Set(["{", "!", "then", "do", "else", "if"])

function commandPosition(words: ShellWord[]): number {
  let index = 0
  for (let word = words[index]; word; word = words[index]) {
    const { value, bare, assignment } = word
    if (assignment || (bare && shellPrefixes.has(value))) {
      index++
    } else if (value === "command" || value === "exec" || (bare && value === "time")) {
      index++
      if ((value === "command" || value === "time") && words[index]?.value === "-p") index++
      if (words[index]?.value === "--") index++
    } else if (basename(value) === "env") {
      index++
      while (true) {
        const option = words[index]?.value ?? ""
        if (/^(?:-i|--ignore-environment|-[uC].+|--(?:unset|chdir)=.+)$/u.test(option)) index++
        else if (/^(?:-[uC]|--unset|--chdir)$/u.test(option)) index += 2
        else break
      }
      if (words[index]?.value === "--") index++
      while (assignmentPrefix.test(words[index]?.value ?? "")) index++
    } else {
      break
    }
  }
  return index
}

export function commandTargets(command: string, bot?: BotIdentity, executable?: string): Target[] {
  const targets = new Set<Target>()
  for (const words of shellCommands(command)) {
    const index = commandPosition(words)
    const bin = words[index]?.value
    if (
      !bin ||
      !(
        /^(?:orca|orca-ide|orca-dev)(?:\.exe|\.cmd)?$/u.test(basename(bin)) ||
        bin === executable ||
        /^\$(?:ORCA_CLI_COMMAND|\{ORCA_CLI_COMMAND(?::?-orca)?\})$/u.test(bin)
      )
    )
      continue
    const { options, positional } = readOptions(words.slice(index + 1).map(word => word.value))
    if (options.has("--help") || positional.includes("-h")) continue
    const [area, verb, subject] = positional
    if (area === "bot" && verb === "item" && subject === "add") targets.add("item")
    if (area === "chat" && verb === "rename") targets.add("rename")
    if (area === "orchestration" && verb === "worker-start") targets.add("worker")
    if (area === "automations" && (verb === "edit" || (verb === "create" && options.has("--bot")))) {
      if (!options.has("--once") || options.has("--schedule") || options.has("--trigger")) targets.add("automation")
    }
    const to = options.get("--to")
    if (
      area === "orchestration" &&
      verb === "send" &&
      options.get("--chat") === "new" &&
      options.get("--type") !== "worker_done" &&
      typeof to === "string" &&
      (/^bot:/iu.test(to) || /\$/u.test(to)) &&
      (!bot || /\$/u.test(to) || isSelf(to, bot))
    )
      targets.add("open")
  }
  return [...targets]
}
