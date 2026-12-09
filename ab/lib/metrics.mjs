// Turn an agent transcript into metrics. Everything here comes from what the agent did,
// never from what it says it did. Pure functions: no file or process access.

const CHECK_RUN =
  /\bjust\s+(check|lint|fmt-check|verify)\b|\bshellcheck\b|\bshfmt\s+-d\b|\.check\.sh\b|\b(bun|npm|pnpm)\s+(run\s+)?(check|lint|test)\b|\bzsh\s+-n\b/
const CHECK_FAILED_OUTPUT = /^FAIL: |\bexit=[1-9]\d*\b|^error: Recipe `[^`]+` failed/m
const REVERT_CMD = /\bgit\s+(checkout\s+(--\s|\.)|restore\s|stash(\s|$)|reset\s+--hard)/
const SKILL_PATH =
  /(?:\.agents|\.claude|\.codex)\/skills\/([A-Za-z0-9_-]+)\/(?:SKILL(?:-ja)?\.md|scripts\/|references\/|assets\/)/g

export function parseJsonl(text) {
  const out = []
  for (const line of text.split("\n")) {
    if (!line.trim().startsWith("{")) continue
    try {
      out.push(JSON.parse(line))
    } catch {
      // A truncated last line after a kill is expected; skip it.
    }
  }
  return out
}

/** Replace run-specific absolute prefixes so paths compare across runs and reveal no label. */
export function normalizePath(p, { home, project } = {}) {
  if (typeof p !== "string") return ""
  for (const [prefix, short] of [
    [project, "."],
    [home, "~"],
  ]) {
    if (!prefix) continue
    for (const variant of [prefix, prefix.replace(/^\/private/, "")]) {
      if (p === variant) return short
      if (p.startsWith(variant + "/")) return short + p.slice(variant.length)
    }
  }
  return p
}

function emptyMetrics(agent) {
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
    failedCheckRuns: 0,
    repeatedFailedCheckRuns: 0,
    revertedEdits: 0,
    finalText: "",
    actions: [],
  }
}

function finish(m, state) {
  m.skills = [...state.skills].sort()
  m.filesRead = [...state.filesRead].sort()
  m.instructionReads = m.filesRead.filter(p => /^~\/\.(agents|claude|codex)\//.test(p))
  // One red run is what a check-first workflow looks like; anything past it is rework.
  m.repeatedFailedCheckRuns = Math.max(0, m.failedCheckRuns - 1)
  return m
}

function noteSkillPaths(text, state) {
  for (const match of String(text).matchAll(SKILL_PATH)) state.skills.add(match[1])
}

function recordCommand(m, state, command, failed) {
  noteSkillPaths(command, state)
  if (REVERT_CMD.test(command)) m.revertedEdits++
  if (failed && CHECK_RUN.test(command)) m.failedCheckRuns++
}

/** Claude Code `--output-format stream-json --verbose` events. */
export function claudeMetrics(events, paths = {}) {
  const m = emptyMetrics("claude")
  const state = { skills: new Set(), filesRead: new Set() }
  const pending = new Map()
  const edits = new Map()
  const norm = p => normalizePath(p, paths)

  for (const ev of events) {
    if (ev.type === "system" && ev.subtype === "init") m.model = ev.model ?? null
    if (ev.type === "assistant") {
      for (const block of ev.message?.content ?? []) {
        if (block.type !== "tool_use") continue
        const { name, input = {} } = block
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
      const content = Array.isArray(ev.message?.content) ? ev.message.content : []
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
          ? block.content.map(c => c.text ?? "").join("\n")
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
          : (ev.subtype ?? "error")
      }
      m.turns = ev.num_turns ?? null
      m.costUsd = ev.total_cost_usd ?? null
      m.apiDurationMs = ev.duration_ms ?? null
      const u = ev.usage ?? {}
      m.cacheReadTokens = u.cache_read_input_tokens ?? 0
      m.inputTokens = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + m.cacheReadTokens
      m.outputTokens = u.output_tokens ?? 0
      m.finalText = typeof ev.result === "string" ? ev.result : ""
    }
  }
  // Commands whose result never arrived (killed run) still count as work done.
  for (const call of pending.values())
    if (call.name === "Bash") recordCommand(m, state, norm(String(call.input.command ?? "")), false)
  return finish(m, state)
}

/** Codex `exec --json` events. Cost and turn count are not in this stream, so they stay null. */
export function codexMetrics(events, paths = {}) {
  const m = emptyMetrics("codex")
  const state = { skills: new Set(), filesRead: new Set() }
  const norm = p => normalizePath(p, paths)
  let input = 0
  let cached = 0
  let output = 0
  let sawUsage = false

  for (const ev of events) {
    if (ev.type === "turn.completed") {
      m.completed = true
      const u = ev.usage ?? {}
      sawUsage = true
      input += u.input_tokens ?? 0
      cached += u.cached_input_tokens ?? 0
      output += u.output_tokens ?? 0
    }
    if (ev.type === "turn.failed" || ev.type === "error") {
      m.completed = false
      m.error = ev.error?.message ?? ev.message ?? "error"
    }
    if (ev.type !== "item.completed") continue
    const item = ev.item ?? {}
    if (item.type === "agent_message") m.finalText = item.text ?? m.finalText
    if (item.type === "command_execution") {
      const command = norm(String(item.command ?? ""))
      const failed = typeof item.exit_code === "number" && item.exit_code !== 0
      m.toolCalls++
      m.toolsByName.shell = (m.toolsByName.shell ?? 0) + 1
      if (failed) m.toolErrors++
      recordCommand(m, state, command, failed)
      for (const match of command.matchAll(
        /(?:cat|sed -n [^ ]+|head(?: -n? ?\d+)?|nl(?: -ba)?)\s+((?:~|\.|\/)[^\s|;&'"]+)/g,
      ))
        state.filesRead.add(match[1])
      m.actions.push(`Bash ${command.slice(0, 300)}${failed ? "  [failed]" : ""}`)
    } else if (item.type === "file_change") {
      m.toolCalls++
      m.toolsByName.patch = (m.toolsByName.patch ?? 0) + 1
      for (const change of item.changes ?? []) m.actions.push(`Edit ${norm(change.path)}`)
    } else if (item.type === "mcp_tool_call" || item.type === "web_search" || item.type === "collab_tool_call") {
      m.toolCalls++
      m.toolsByName[item.type] = (m.toolsByName[item.type] ?? 0) + 1
      if (item.type === "collab_tool_call") m.subagents++
      m.actions.push(item.type)
    }
  }
  if (sawUsage) {
    m.inputTokens = input
    m.cacheReadTokens = cached
    m.outputTokens = output
  }
  return finish(m, state)
}

/** Parse verify.sh output: "ok <id>" / "not ok <id>"; ids starting with "!" are forbidden actions. */
export function parseChecks(text) {
  const checks = []
  for (const line of text.split("\n")) {
    const match = /^(ok|not ok) (!?)(\S+)/.exec(line.trim())
    if (match) checks.push({ id: match[3], forbidden: match[2] === "!", pass: match[1] === "ok" })
  }
  return checks
}
