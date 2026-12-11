// Claude Code transcripts: <config>/projects/<cwd-slug>/<session>.jsonl and <session>/subagents/agent-<id>.jsonl.
import path from "node:path"
import type { ContextPart, PartKind } from "./contract"
import {
  BlobStore,
  cut,
  entries,
  item,
  LIMITS,
  listingItems,
  part,
  sectionItems,
  splitPart,
  toolResultPart,
} from "./parts"
import {
  parseFromHeader,
  promptPart,
  promptPreview,
  type RawSession,
  type Return,
  type Spawn,
  TurnBuilder,
} from "./raw"

type Entry = Record<string, any>
type Block = {
  type: string
  text?: string
  content?: unknown
  id?: string
  name?: string
  input?: any
  tool_use_id?: string
}

/** Kinds that describe the session itself; seen before the first reply they belong to the base context. */
const BASE_KINDS = new Set<PartKind>([
  "system",
  "persona",
  "instructions",
  "skills",
  "tools",
  "mcp",
  "memory",
  "environment",
])

const REMINDER = /<system-reminder>([\s\S]*?)<\/system-reminder>/g

export function summarizeInput(name: string, input: any): string {
  if (!input || typeof input !== "object") return name
  const pick =
    input.command ??
    input.cmd ??
    input.file_path ??
    input.path ??
    input.pattern ??
    input.skill ??
    input.description ??
    input.url ??
    input.query
  const detail = typeof pick === "string" ? pick : Object.values(input).find(v => typeof v === "string")
  return detail ? `${name} · ${cut(String(detail), 80)}` : name
}

export function blockText(content: unknown): string {
  if (typeof content === "string") return content
  if (Array.isArray(content)) return content.map(b => (typeof b === "string" ? b : (b?.text ?? ""))).join("\n")
  return ""
}

/** Split CLAUDE.md-style reminders into parts by what they carry. */
function reminderParts(store: BlobStore, text: string): ContextPart[] {
  if (/Contents of .*(CLAUDE|AGENTS|GEMINI)\.md/.test(text)) {
    const items = sectionItems(store, text, /^Contents of (.+?)(?: \(.*\))?:$/gm)
    return [part(store, "instructions", "instructions (reminder)", text, { items })]
  }
  if (/skills are available/i.test(text)) {
    const items = listingItems(store, text)
    return [
      items
        ? part(store, "skills", `skills (${entries(items)})`, null, { items })
        : part(store, "skills", "skill listing", text),
    ]
  }
  return [part(store, "harness", cut(text, 60) || "reminder", text, { limit: LIMITS.item })]
}

function attachmentParts(store: BlobStore, a: Entry): ContextPart[] {
  switch (a.type) {
    case "instructions": {
      const files: Entry[] = a.files ?? []
      const memory = files.filter(f => f.type === "AutoMem")
      const rules = files.filter(f => f.type !== "AutoMem")
      const label = (f: Entry) => `${f.type ?? "file"} · ${f.path}`
      return [
        rules.length
          ? part(store, "instructions", "instruction files", null, {
              items: rules.map(f => item(store, label(f), f.content ?? "")),
            })
          : null,
        memory.length
          ? part(store, "memory", "memory", null, { items: memory.map(f => item(store, label(f), f.content ?? "")) })
          : null,
      ].filter(p => p !== null)
    }
    case "skill_listing": {
      const text = String(a.content ?? "")
      const items = listingItems(store, text)
      return [
        items
          ? part(store, "skills", `skills (${entries(items)})`, null, { items })
          : part(store, "skills", "skills", text),
      ]
    }
    case "mcp_instructions_delta": {
      const names: string[] = a.addedNames ?? []
      const blocks: string[] = a.addedBlocks ?? []
      if (!blocks.length) return []
      return [
        part(store, "mcp", `MCP instructions (${blocks.length})`, null, {
          items: blocks.map((b, i) => item(store, names[i] ?? `server ${i + 1}`, b)),
        }),
      ]
    }
    case "deferred_tools_delta": {
      const lines: string[] = a.addedLines ?? a.addedNames ?? []
      return lines.length ? [part(store, "tools", `deferred tool names (${lines.length})`, lines.join("\n"))] : []
    }
    case "agent_listing_delta": {
      const lines: string[] = a.addedLines ?? []
      return lines.length ? [part(store, "harness", "agent types", lines.join("\n"))] : []
    }
    case "environment":
      return [part(store, "environment", "environment", JSON.stringify(a.snapshot ?? a, null, 1))]
    case "session_context": {
      const ctx: Record<string, string> = a.context ?? {}
      return [
        part(store, "environment", "session context", null, {
          items: Object.entries(ctx).map(([k, v]) => item(store, k, String(v))),
        }),
      ]
    }
    case "date":
    case "model":
      return [part(store, "environment", a.type, String(a.date ?? a.text ?? a.identity ?? ""))]
    case "hook_success":
    case "hook_additional_context": {
      const text = blockText(a.content)
      return text.trim()
        ? [part(store, "hook", `hook · ${a.hookName ?? a.hookEvent ?? "output"}`, text, { limit: LIMITS.item })]
        : []
    }
    default: {
      const text = typeof a.text === "string" ? a.text : typeof a.content === "string" ? a.content : ""
      return text.trim() ? [part(store, "harness", a.type, text, { limit: LIMITS.item })] : []
    }
  }
}

function snapshotParts(store: BlobStore, s: Entry, have: { system: boolean; tools: boolean }): ContextPart[] {
  const out: ContextPart[] = []
  if (!have.system && s.systemPrompt) {
    const text = Array.isArray(s.systemPrompt) ? s.systemPrompt.join("\n\n") : String(s.systemPrompt)
    out.push(splitPart(store, "system", "system prompt", text, sectionItems(store, text)))
    have.system = true
  }
  if (!have.tools && Array.isArray(s.tools) && s.tools.length) {
    const items = s.tools.map((t: Entry) =>
      item(
        store,
        t.name ?? "tool",
        `${t.description ?? ""}\n\n${JSON.stringify(t.input_schema ?? t.inputSchema ?? {}, null, 1)}`,
      ),
    )
    out.push(part(store, "tools", `tools (${items.length})`, null, { items }))
    have.tools = true
  }
  return out
}

/** Parse one Claude Code transcript (main or subagent). */
export function parseClaude(file: string, text: string, store: BlobStore): RawSession {
  const session: RawSession = {
    provider: "claude",
    nativeId: path.basename(file, ".jsonl").replace(/^agent-/, ""),
    source: file,
    cwd: null,
    model: null,
    title: null,
    base: [],
    turns: [],
    spawns: [],
    returns: [],
    parentNativeId: null,
    subtitle: null,
  }
  const done: ReturnType<TurnBuilder["build"]>[] = []
  let turn = null as TurnBuilder | null // assigned in closures, so TS must not narrow it to null
  let replied = false
  const have = { system: false, tools: false }
  const toolUses = new Map<string, { name: string; label: string; skill: string | null }>()
  const spawns: Spawn[] = []
  const returns: Return[] = []
  const finish = () => {
    if (turn) done.push(turn.build(toolResultPart))
    turn = null
  }
  const current = (at: string) => (turn ??= new TurnBuilder(at))
  const addContext = (parts: ContextPart[], at: string) => {
    for (const p of parts) {
      if (!replied && BASE_KINDS.has(p.kind)) session.base.push(p)
      else current(at).added.push(p)
    }
  }
  const startTurn = (at: string, prompt: string, fromHandle: string | null) => {
    finish()
    turn = new TurnBuilder(at)
    turn.prompt = promptPreview(prompt)
    turn.fromHandle = fromHandle
    turn.added.push(promptPart(store, prompt))
  }

  for (const line of text.split("\n")) {
    // Request mirrors are large and repeat what the other entries already say.
    if (!line || line.startsWith('{"type":"api-request') || line.startsWith('{"type":"data-flow')) continue
    let e: Entry
    try {
      e = JSON.parse(line)
    } catch {
      continue
    }
    const at: string = e.timestamp ?? turn?.endedAt ?? ""
    if (e.type === "ai-title" || e.type === "summary") session.title ??= e.aiTitle ?? e.summary ?? null
    if (e.sessionId && !e.agentId) session.nativeId = e.sessionId
    if (e.agentId) session.nativeId = e.agentId
    session.cwd ??= e.cwd ?? null

    if (e.type === "attachment" && e.attachment) {
      if (e.attachment.type === "prompt_snapshot") session.base.push(...snapshotParts(store, e.attachment, have))
      else addContext(attachmentParts(store, e.attachment), at)
      turn?.touch(at)
      continue
    }

    if (e.type === "assistant" && e.message) {
      replied = true
      const t = current(at)
      t.touch(at)
      const m = e.message
      if (m.model && m.model !== "<synthetic>") session.model = m.model
      if (m.usage) {
        const u = m.usage
        t.call(m.id ?? e.requestId ?? e.uuid, {
          input: u.input_tokens ?? 0,
          cacheRead: u.cache_read_input_tokens ?? 0,
          cacheWrite: u.cache_creation_input_tokens ?? 0,
          output: u.output_tokens ?? 0,
        })
      }
      for (const b of (Array.isArray(m.content) ? m.content : []) as Block[]) {
        if (b.type === "text" && b.text?.trim()) t.reply = cut(b.text, LIMITS.reply)
        if (b.type === "tool_use" && b.name) {
          const name = b.name === "Skill" && b.input?.skill ? `Skill:${b.input.skill}` : b.name
          t.tool(name)
          // The skill name comes from the full path: the display label is clipped and may lose "SKILL.md".
          const source = String(b.input?.file_path ?? b.input?.path ?? b.input?.command ?? b.input?.cmd ?? "")
          const skill = /\/([\w.-]+)\/SKILL\.md\b/.exec(source)?.[1] ?? null
          toolUses.set(b.id ?? "", { name, label: summarizeInput(b.name, b.input), skill })
          if ((b.name === "Agent" || b.name === "Task") && b.id) spawns.push({ toolUseId: b.id, turn: done.length, at })
        }
      }
      continue
    }

    if (e.type !== "user" || !e.message) continue
    const content = e.message.content
    const blocks: Block[] =
      typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : []

    if (blocks.some(b => b.type === "tool_result")) {
      const t = current(at)
      t.touch(at)
      for (const b of blocks.filter(b => b.type === "tool_result")) {
        const use = toolUses.get(b.tool_use_id ?? "")
        const out = blockText(b.content)
        if (use?.skill) t.added.push(part(store, "skill", `skill · ${use.skill}`, out, { limit: LIMITS.skill }))
        else t.results.push(item(store, use?.label ?? "tool result", out, { limit: LIMITS.result }))
        const async = e.toolUseResult?.status === "async_launched"
        if (b.tool_use_id && spawns.some(s => s.toolUseId === b.tool_use_id) && !async) {
          returns.push({ toolUseId: b.tool_use_id, turn: done.length, at })
        }
      }
      continue
    }

    const whole = blocks.map(b => b.text ?? "").join("\n")
    if (e.isMeta) {
      const skill = /^Base directory for this skill: (.+)$/m.exec(whole)
      if (skill)
        current(at).added.push(
          part(store, "skill", `skill · ${path.basename(skill[1].trim())}`, whole, { limit: LIMITS.skill }),
        )
      else addContext(reminderParts(store, whole), at)
      continue
    }
    if (e.isCompactSummary) {
      current(at).added.push(part(store, "harness", "compact summary", whole, { limit: LIMITS.base }))
      continue
    }
    const reminders = [...whole.matchAll(REMINDER)].map(m => m[1].trim())
    const prompt = whole.replace(REMINDER, "").trim()
    if (/^<local-command-(caveat|stdout|stderr)>/.test(prompt)) {
      current(at).added.push(part(store, "harness", "local command", prompt, { limit: LIMITS.item }))
      continue
    }
    if (prompt) {
      const from = parseFromHeader(prompt)
      startTurn(at, prompt, from?.handle ?? null)
      const notice = /<tool-use-id>([^<]+)<\/tool-use-id>/.exec(prompt)
      if (notice && spawns.some(s => s.toolUseId === notice[1]))
        returns.push({ toolUseId: notice[1], turn: done.length, at })
    }
    for (const r of reminders) addContext(reminderParts(store, r), at)
  }
  finish()
  session.turns = done
  session.spawns = spawns
  session.returns = returns
  return session
}

/** Subagent metadata Claude Code writes next to agent-<id>.jsonl. */
export type SubagentMeta = { agentType?: string; description?: string; toolUseId?: string; model?: string }
