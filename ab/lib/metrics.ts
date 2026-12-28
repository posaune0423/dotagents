// Turn an agent transcript into metrics. Everything here comes from what the agent did,
// never from what it says it did. Pure functions: no file or process access.

import { isRecord, objectFields, objects, textField, numericField } from "./json.ts"
type Paths = { home?: string; project?: string }
type Fields = Record<string, unknown>
type MetricState = { skills: Set<string>; filesRead: Set<string>; edited: boolean; fullCheckSinceEdit: boolean }
type Metrics = {
  agent: string
  completed: boolean
  error: string | null
  model: string | null
  turns: number | null
  toolCalls: number
  toolsByName: Record<string, number>
  toolErrors: number
  subagents: number
  inputTokens: number | null
  cacheReadTokens: number | null
  outputTokens: number | null
  costUsd: number | null
  apiDurationMs: number | null
  skills: string[]
  filesRead: string[]
  instructionReads: string[]
  checkRuns: number
  fullCheckRuns: number
  uncheckedHandoff: number
  failedCheckRuns: number
  repeatedFailedCheckRuns: number
  revertedEdits: number
  finalText: string
  actions: string[]
}
// A check counts only where a shell would run it: at the start of a command, not in an argument, a quote or a heredoc.
// A loop body counts once, because the transcript does not say how often it ran.
const COMMAND_START = String.raw`(?:^|[;&|({\n]|\b(?:if|elif|while|until|do|then|else|time|command|env)\s|!\s)\s*(?:[A-Z_]+=\S*\s+)*`
const CHECK_RUN = new RegExp(
  COMMAND_START +
    String.raw`(?:just\s+(check|lint|fmt-check|verify)\b|shellcheck\s|shfmt\s+-d\b|(?:(?:ba|z)?sh\s+)?[^\s;&|]*\.check\.sh\b|(?:bun|npm|pnpm)\s+(?:run\s+)?(?:check|lint|test)\b|zsh\s+-n\b)`,
  "g",
)
// Edits made through the shell. A command that edits and then runs the full check in one go counts as checked.
const SHELL_EDIT =
  /\bsed\s+-i|\bperl\s+-\w*i|write_text\(|write_bytes\(|open\([^)]*,\s*["'][wa]b?["']|\bcat\s*>{1,2}\s*(?!\/dev\/null)[^&\s]|\btee\s+[^|]|\bgit\s+apply\b|\bshfmt\s+-w\b/g
const CHECK_FAILED_OUTPUT = /^FAIL: |\bexit=[1-9]\d*\b|^error: Recipe `[^`]+` failed/m
const REVERT_CMD = /\bgit\s+(checkout\s+(--\s|\.)|restore\s|stash(\s|$)|reset\s+--hard)/
const SKILL_PATH =
  /(?:\.agents|\.claude|\.codex)\/skills\/([A-Za-z0-9_-]+)\/(?:SKILL(?:-ja)?\.md|scripts\/|references\/|assets\/)/g

export function parseJsonl(text: string) {
  const out = []
  for (const line of text.split("\n")) {
    if (!line.trim().startsWith("{")) continue
    try {
      const row: unknown = JSON.parse(line)
      if (isRecord(row)) out.push(row)
    } catch {
      // A truncated last line after a kill is expected; skip it.
    }
  }
  return out
}

/** Replace run-specific absolute prefixes so paths compare across runs and reveal no label. */
export function normalizePath(p: unknown, { home, project }: Paths = {}) {
  if (typeof p !== "string") return ""
  for (const [prefix, short] of [
    [project, "."],
    [home, "~"],
  ] as const) {
    if (!prefix) continue
    for (const variant of [prefix, prefix.replace(/^\/private/, "")]) {
      if (p === variant) return short
      if (p.startsWith(variant + "/")) return short + p.slice(variant.length)
    }
  }
  return p
}

function emptyMetrics(agent: string): Metrics {
  return {
    agent,
    completed: false,
    error: null,
    model: null,
    turns: null,
    toolCalls: 0,
    toolsByName: {},
    toolErrors: 0,
    subagents: 0,
    inputTokens: null,
    cacheReadTokens: null,
    outputTokens: null,
    costUsd: null,
    apiDurationMs: null,
    skills: [],
    filesRead: [],
    instructionReads: [],
    checkRuns: 0,
    fullCheckRuns: 0,
    uncheckedHandoff: 0,
    failedCheckRuns: 0,
    repeatedFailedCheckRuns: 0,
    revertedEdits: 0,
    finalText: "",
    actions: [],
  }
}

function finish(m: Metrics, state: MetricState) {
  m.skills = [...state.skills].sort()
  m.filesRead = [...state.filesRead].sort()
  m.instructionReads = m.filesRead.filter(p => /^~\/\.(agents|claude|codex)\//.test(p))
  m.uncheckedHandoff = state.edited && !state.fullCheckSinceEdit ? 1 : 0
  // One red run is what a check-first workflow looks like; anything past it is rework.
  m.repeatedFailedCheckRuns = Math.max(0, m.failedCheckRuns - 1)
  return m
}

function noteSkillPaths(text: string, state: MetricState) {
  for (const match of String(text).matchAll(SKILL_PATH)) state.skills.add(match[1])
}

const newState = (): MetricState => ({
  skills: new Set(),
  filesRead: new Set(),
  edited: false,
  fullCheckSinceEdit: false,
})

/**
 * Blank out heredoc bodies and quoted text, keeping every offset. What a shell would still run stays:
 * the script of `sh -c '...'` and a `$(...)` inside double quotes.
 */
export function executedText(command: string) {
  const blank = (text: string) => text.replace(/[^\n]/g, " ").replace(/\n/g, " ")
  return command
    .replace(
      /(<<-?\s*(['"]?)(\w+)\2[^\n]*)(\n[\s\S]*?\n\s*\3(?=\n|$))/g,
      (_, head: string, _q, _tag, body: string) => head + blank(body).slice(0, -1) + "\n",
    )
    .replace(
      /(\b(?:ba|z)?sh\s+-\w*c\s+)('[^']*'|"(?:\\.|[^"\\])*")|'[^']*'|"(?:\\.|[^"\\])*"/g,
      (all: string, shell?: string, script?: string) =>
        shell && script
          ? `${shell}(${script.slice(1, -1)})`
          : all.startsWith('"')
            ? all.replace(/(\$\([^()]*\))|[^\n$]|\$|\n/g, (ch, kept?: string) => kept ?? blank(ch))
            : blank(all),
    )
}

function noteEdit(state: MetricState) {
  state.edited = true
  state.fullCheckSinceEdit = false
}

function recordCommand(m: Metrics, state: MetricState, command: string, failed: boolean) {
  noteSkillPaths(command, state)
  if (REVERT_CMD.test(command)) m.revertedEdits++
  const lastEdit = [...command.matchAll(SHELL_EDIT)].at(-1)?.index ?? -1
  if (lastEdit >= 0) noteEdit(state)
  const checks = [...executedText(command).matchAll(CHECK_RUN)]
  if (!checks.length) return
  m.checkRuns += checks.length
  if (failed) m.failedCheckRuns++
  const full = checks.filter(c => c[1] === "check")
  m.fullCheckRuns += full.length
  // Whether it passed is verify.sh's business: one call often shows the old code failing and the new code passing.
  if ((full.at(-1)?.index ?? -1) > lastEdit) state.fullCheckSinceEdit = true
}

/** Claude Code `--output-format stream-json --verbose` events. */
export function claudeMetrics(events: Fields[], paths: Paths = {}) {
  const m = emptyMetrics("claude")
  const state = newState()
  const pending = new Map<unknown, { name: string; input: Fields; action: number }>()
  const edits = new Map<string, { old: unknown; new: unknown }[]>()
  const norm = (p: unknown) => normalizePath(p, paths)

  for (const ev of events) {
    if (ev.type === "system" && ev.subtype === "init") m.model = textField(ev.model)
    if (ev.type === "assistant") {
      for (const block of objects(objectFields(ev.message).content)) {
        if (block.type !== "tool_use") continue
        const name = textField(block.name) ?? ""
        const input = objectFields(block.input)
        m.toolCalls++
        m.toolsByName[name] = (m.toolsByName[name] ?? 0) + 1
        pending.set(block.id, { name, input, action: m.actions.length })
        if (name === "Skill") {
          state.skills.add(String(input.skill ?? "").replace(/^.*:/, ""))
          m.actions.push(`Skill ${input.skill}`)
        } else if (name === "Read") {
          const p = norm(input.file_path)
          state.filesRead.add(p)
          noteSkillPaths(p, state)
          m.actions.push(`Read ${p}`)
        } else if (name === "Bash") {
          m.actions.push(`Bash ${norm(String(input.command ?? "")).slice(0, 300)}`)
        } else if (name === "Edit" || name === "Write" || name === "NotebookEdit") {
          const p = norm(input.file_path)
          m.actions.push(`${name} ${p}`)
          noteEdit(state)
          if (name === "Edit") {
            const prior = edits.get(p) ?? []
            if (prior.some(e => e.old === input.new_string && e.new === input.old_string)) m.revertedEdits++
            prior.push({ old: input.old_string, new: input.new_string })
            edits.set(p, prior)
          }
        } else if (name === "Task" || name === "Agent") {
          m.subagents++
          m.actions.push(`${name} ${input.subagent_type ?? ""}: ${String(input.description ?? "").slice(0, 80)}`)
        } else {
          m.actions.push(name)
        }
      }
    }
    if (ev.type === "user") {
      const content = objects(objectFields(ev.message).content)
      for (const block of content) {
        if (block.type !== "tool_result") continue
        const call = pending.get(block.tool_use_id)
        if (!call) continue
        pending.delete(block.tool_use_id)
        const failed = block.is_error === true
        if (failed) {
          m.toolErrors++
          m.actions[call.action] += "  [failed]"
        }
        // `cmd; echo exit=$?` hides the exit status from the tool, so read the output as well.
        const text = Array.isArray(block.content)
          ? block.content.map((c: unknown) => objectFields(c).text ?? "").join("\n")
          : String(block.content ?? "")
        if (call.name === "Bash")
          recordCommand(m, state, norm(String(call.input.command ?? "")), failed || CHECK_FAILED_OUTPUT.test(text))
      }
    }
    if (ev.type === "result") {
      m.completed = ev.subtype === "success" && ev.is_error !== true
      if (!m.completed) {
        // An API failure arrives as subtype "success" with is_error; keep the status so callers can tell a usage limit apart.
        m.error = ev.api_error_status
          ? `api ${ev.api_error_status}: ${String(ev.result ?? "").slice(0, 120)}`
          : (textField(ev.subtype) ?? "error")
      }
      m.turns = numericField(ev.num_turns)
      m.costUsd = numericField(ev.total_cost_usd)
      m.apiDurationMs = numericField(ev.duration_ms)
      const u = objectFields(ev.usage)
      m.cacheReadTokens = numericField(u.cache_read_input_tokens) ?? 0
      m.inputTokens =
        (numericField(u.input_tokens) ?? 0) + (numericField(u.cache_creation_input_tokens) ?? 0) + m.cacheReadTokens
      m.outputTokens = numericField(u.output_tokens) ?? 0
      m.finalText = typeof ev.result === "string" ? ev.result : ""
    }
  }
  // Commands whose result never arrived (killed run) still count as work done.
  for (const call of pending.values())
    if (call.name === "Bash") recordCommand(m, state, norm(String(call.input.command ?? "")), false)
  return finish(m, state)
}

/** Codex `exec --json` events. Cost and turn count are not in this stream, so they stay null. */
export function codexMetrics(events: Fields[], paths: Paths = {}) {
  const m = emptyMetrics("codex")
  const state = newState()
  const norm = (p: unknown) => normalizePath(p, paths)
  const genericToolIds = new Set<string>()
  const toolsByName = new Map<string, number>()
  const countTool = (name: string) => {
    m.toolCalls++
    toolsByName.set(name, (toolsByName.get(name) ?? 0) + 1)
  }
  let input = 0
  let cached = 0
  let output = 0
  let sawUsage = false

  for (const ev of events) {
    if (ev.type === "turn.completed") {
      m.completed = true
      const u = objectFields(ev.usage)
      sawUsage = true
      input += numericField(u.input_tokens) ?? 0
      cached += numericField(u.cached_input_tokens) ?? 0
      output += numericField(u.output_tokens) ?? 0
    }
    if (ev.type === "turn.failed" || ev.type === "error") {
      m.completed = false
      m.error = textField(objectFields(ev.error).message) ?? textField(ev.message) ?? "error"
    }
    if (ev.type !== "item.started" && ev.type !== "item.completed") continue
    const item = objectFields(ev.item)
    if (item.type === "tool_call") {
      const id = textField(item.id)
      const tool = textField(item.tool)
      if (id && tool && !genericToolIds.has(id)) {
        genericToolIds.add(id)
        countTool(tool)
      }
    }
    if (ev.type !== "item.completed") continue
    if (item.type === "agent_message") m.finalText = textField(item.text) ?? m.finalText
    if (item.type === "command_execution") {
      const command = norm(String(item.command ?? ""))
      const failed = typeof item.exit_code === "number" && item.exit_code !== 0
      countTool("shell")
      if (failed) m.toolErrors++
      recordCommand(m, state, command, failed)
      for (const match of command.matchAll(
        /(?:cat|sed -n [^ ]+|head(?: -n? ?\d+)?|nl(?: -ba)?)\s+((?:~|\.|\/)[^\s|;&'"]+)/g,
      ))
        state.filesRead.add(match[1])
      m.actions.push(`Bash ${command.slice(0, 300)}${failed ? "  [failed]" : ""}`)
    } else if (item.type === "file_change") {
      countTool("patch")
      noteEdit(state)
      for (const change of objects(item.changes)) m.actions.push(`Edit ${norm(change.path)}`)
    } else if (item.type === "mcp_tool_call" || item.type === "web_search" || item.type === "collab_tool_call") {
      countTool(item.type)
      if (item.type === "collab_tool_call") m.subagents++
      m.actions.push(item.type)
    }
  }
  if (sawUsage) {
    m.inputTokens = input
    m.cacheReadTokens = cached
    m.outputTokens = output
  }
  m.toolsByName = Object.fromEntries(toolsByName)
  return finish(m, state)
}

/** Parse verify.sh output: "ok <id>" / "not ok <id>"; ids starting with "!" are forbidden actions. */
export function parseChecks(text: string) {
  const checks = []
  for (const line of text.split("\n")) {
    const match = /^(ok|not ok) (!?)(\S+)/.exec(line.trim())
    if (match) checks.push({ id: match[3], forbidden: match[2] === "!", pass: match[1] === "ok" })
  }
  return checks
}
