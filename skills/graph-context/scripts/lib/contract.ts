// The graph the collector writes and the board reads. Both sides depend on this file only.

export type Provider = "claude" | "codex" | "antigravity" | "opencode" | "cursor" | "copilot" | "orca"

/**
 * chat: an Orca chat a person drives. bot: an Orca bot chat (~/.orca/bots/<slug>).
 * worker: an Orca session started by a dispatch. subagent: a Claude Agent-tool run or a Codex child thread.
 * external: a native transcript Orca does not track. system: a non-agent mailbox such as Orca items.
 */
export type Role = "chat" | "bot" | "worker" | "subagent" | "external" | "system"

/** Context kinds in the order the board stacks them: session-start kinds first, then what turns add. */
export const PART_KINDS = [
  "system", // harness system prompt
  "persona", // bot or agent definition (bot developer text, subagent type prompt)
  "instructions", // AGENTS.md, CLAUDE.md, GEMINI.md, rules files; items = files
  "skills", // skill listing; items = one per skill description
  "tools", // tool definitions; items = one per tool
  "mcp", // MCP server instructions; items = one per server
  "memory", // memory files
  "environment", // cwd, git status, date, permissions
  "harness", // other harness-injected text (reminders, mode notes)
  "prompt", // the person's prompt
  "message", // mail from another agent (dispatch task, worker report, question)
  "skill", // a SKILL.md body loaded during the turn
  "hook", // hook output added to context
  "tool-result", // tool output read back; items = one per call
  "output", // the model's own output (replies, tool inputs) carried into later calls; measured
] as const
export type PartKind = (typeof PART_KINDS)[number]

/** Orca message types plus the spawn links the transcripts record. */
export const EDGE_KINDS = [
  "dispatch", // coordinator -> worker (task brief)
  "worker_done", // worker -> coordinator
  "status",
  "question",
  "handoff",
  "escalation",
  "merge_ready",
  "decision_gate",
  "subagent", // Claude Agent tool or Codex spawn -> child session
  "subagent_done", // child result arriving back in the parent
] as const
export type EdgeKind = (typeof EDGE_KINDS)[number]

export type Graph = {
  version: 1
  range: { from: string; to: string } // ISO 8601
  generatedAt: string
  sessions: Session[] // sorted by startedAt
  edges: Edge[] // sorted by at
  blobs: Record<string, string> // content by hash; repeated prompts are stored once
  images: Record<string, string> // data URLs by key (bot pictures), each stored once
  warnings: string[] // sources that could not be read
}

export type Session = {
  id: string // Orca session id, or "<provider>:<native id>" when Orca does not track it
  provider: Provider
  role: Role
  title: string
  subtitle: string | null // bot name, subagent type, or Codex nickname
  avatar: string | null // key into Graph.images: the bot's picture
  cwd: string | null
  model: string | null
  startedAt: string // first turn in range
  endedAt: string // last activity in range
  parentId: string | null // session that spawned or dispatched this one
  nativeId: string | null // provider session or thread id
  source: string | null // transcript path, or "orca-journal"
  turnsBefore: number // turns before range.from that are left out
  carriedIn: number // estimated history those left-out turns carry into the first turn shown (see carryAfter)
  base: ContextPart[] // context present from the first request
  turns: Turn[]
}

export type Turn = {
  index: number // position in the whole session, so turnsBefore + i
  startedAt: string
  endedAt: string
  prompt: string // what started the turn, cut to a preview
  from: string | null // session id of the agent that sent the prompt; null for a person
  reply: string // last assistant text, cut to a preview
  tools: { name: string; count: number }[] // most used first
  usage: Usage | null // measured by the provider; null when the source has none
  added: ContextPart[] // context this turn put into the window
}

export type Usage = {
  requests: number // model calls in the turn
  peak: number // largest context of one call: input + cacheRead + cacheWrite
  input: number // fresh input tokens of the peak call
  cacheRead: number
  cacheWrite: number
  output: number // summed over the turn
  window: number | null // model context window when the source records it
  after: number // context left after the turn: the final call's context plus its output
}

export type ContextPart = {
  kind: PartKind
  label: string
  tokens: number // estimated with estimateTokens
  blob: string | null // key into Graph.blobs
  items?: PartItem[] // the pieces that make up the part, largest first
}

export type PartItem = { label: string; tokens: number; blob: string | null }

export type Edge = {
  id: string
  kind: EdgeKind
  from: string // session id
  to: string
  fromTurn: number | null // Turn.index in the sender, when one was active
  toTurn: number | null // Turn.index the receiver started for it
  at: string
  subject: string
  blob: string | null // body
}

/**
 * History a turn carries into the next one, beyond the base context. A measured turn resets it to what was
 * left after its final call; an unmeasured turn adds what it put into the window.
 */
export function carryAfter(carried: number, baseTokens: number, turn: Pick<Turn, "usage" | "added">): number {
  if (turn.usage) return Math.max(0, turn.usage.after - baseTokens)
  return carried + turn.added.reduce((n, p) => n + p.tokens, 0)
}

const CJK = /[　-鿿가-힯＀-￯]/gu

/** Rough token count: one per CJK character, one per four other characters. */
export function estimateTokens(text: string | null | undefined): number {
  if (!text) return 0
  const cjk = text.match(CJK)?.length ?? 0
  return cjk + Math.ceil((text.length - cjk) / 4)
}
