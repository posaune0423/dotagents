import { stripVTControlCharacters } from "node:util"

export type Provider = "codex" | "claude"
export type Remote = { id: string; url: string }
type TaskStatus = "succeeded" | "failed" | "refused" | "approval_required" | "quota_exceeded"
export type Outcome = {
  status:
    | "succeeded"
    | "failed"
    | "refused"
    | "blocked"
    | "approval_required"
    | "quota_exceeded"
    | "timed_out"
    | "cancelled"
    | "cancel_unconfirmed"
    | "interrupted"
    | "launch_unconfirmed"
    | "result_unavailable"
    | "unverified_result"
  response?: string
  collection?: "verified"
  taskStatus?: TaskStatus
  detail?:
    | "repo_mismatch"
    | "commit_mismatch"
    | "final_response_missing"
    | "invalid_final_response"
    | "restricted_final_response"
    | "task_status_unverified"
    | "workspace_trust_required"
    | "cli_exited_without_receipt"
    | "receipt_wait_deadline_elapsed"
  observedCommit?: string
}

export function parseObject(text: string): Record<string, unknown> {
  try {
    return object(JSON.parse(text))
  } catch {
    return {}
  }
}

export function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

export function providerArgs(provider: Provider, environment: string, prompt: string) {
  if (provider === "codex") {
    return {
      argv: ["codex", "exec", "--cloud", "--env", environment, "--skip-git-repo-check", "--json", "-"],
      stdin: prompt,
    }
  }
  return {
    argv: [
      "claude",
      "--setting-sources",
      "",
      "--strict-mcp-config",
      "--no-chrome",
      "--settings",
      JSON.stringify({ remote: { defaultEnvironmentId: environment } }),
      "--cloud",
      prompt,
    ],
    stdin: "",
  }
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i

export function claudeReceipts(output: string): Remote[] {
  const urls = Array.from(
    // OSC 8 links may contain a receipt whose URL is hidden behind the terminal's visible label.
    // eslint-disable-next-line no-control-regex
    output.matchAll(/\u001b\]8;[^;\r\n]*;(https:\/\/claude\.ai\/code\/[^\u0007\u001b]+)(?:\u0007|\u001b\\)/g),
    match => match[1],
  )
  const text = stripVTControlCharacters(output)
  const ids = new Set([
    ...Array.from(
      `${text}\n${urls.join("\n")}`.matchAll(
        /(?:^|\s)https:\/\/claude\.ai\/code\/((?:session|cse)_[A-Za-z0-9]{8,80})(?:\?[^\s]*)?(?=\s|$)/gm,
      ),
      match => match[1],
    ),
    ...Array.from(text.matchAll(/^\s*Session ID:\s*((?:session|cse)_[A-Za-z0-9]{8,80})\s*$/gm), match => match[1]),
  ])
  return Array.from(ids, id => ({ id, url: `https://claude.ai/code/${id}` }))
}

export function claudeReceipt(output: string): Remote | null {
  const receipts = claudeReceipts(output)
  return receipts.length === 1 ? receipts[0] : null
}

export function claudeTrustPrompt(output: string) {
  return /do you trust the files in this folder|yes, i trust this folder|workspace not trusted/i.test(
    stripVTControlCharacters(output),
  )
}

export function failureStatus(diagnostic: string): Outcome["status"] | undefined {
  diagnostic = stripVTControlCharacters(diagnostic)
  if (/\b(?:usage|rate|session|weekly) limit\b|\b(?:usage|quota) exceeded\b|\binsufficient_quota\b/i.test(diagnostic)) {
    return "quota_exceeded"
  }
  if (
    /\b(?:needs?|requires?|waiting for|awaiting|pending) (?:human |user |an )?approval\b|\b(?:human|user) approval (?:is )?required\b/i.test(
      diagnostic,
    )
  ) {
    return "approval_required"
  }
  return undefined
}

// Only the final answer's public result is eligible for persistence. Drop common credential forms.
export function containsRestrictedText(text: string) {
  return /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[\w]{15,}|github_pat_[\w]{15,}|sk-[\w-]{15,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b|\b(?:api[_ -]?key|password|authorization|secret|access[_ -]?token)\s*[:=]/i.test(
    text,
  )
}

export function verifiedAnswer(answer: Record<string, unknown>, repo: string, commit: string): Outcome {
  const response = answer.result
  if (typeof answer.repo === "string" && answer.repo !== repo) {
    return { status: "unverified_result", detail: "repo_mismatch" }
  }
  if (typeof answer.commit === "string" && /^[a-f0-9]{40}$/.test(answer.commit) && answer.commit !== commit) {
    return { status: "unverified_result", detail: "commit_mismatch", observedCommit: answer.commit }
  }
  if (
    answer.repo !== repo ||
    answer.commit !== commit ||
    typeof response !== "string" ||
    !response.trim() ||
    response.length > 12_000
  ) {
    return { status: "unverified_result", detail: "invalid_final_response" }
  }
  if (containsRestrictedText(response)) return { status: "unverified_result", detail: "restricted_final_response" }
  switch (answer.taskStatus) {
    case "succeeded":
    case "failed":
    case "refused":
    case "approval_required":
    case "quota_exceeded":
      return { status: answer.taskStatus, taskStatus: answer.taskStatus, collection: "verified", response }
    default:
      return { status: "unverified_result", detail: "task_status_unverified", collection: "verified", response }
  }
}

export class CodexEvents {
  private thread?: string
  private started = false
  private completed = false
  private invalid = false
  private failure?: Outcome["status"]
  private answer = ""

  constructor(
    private readonly repo: string,
    private readonly commit: string,
    private readonly onRemote: (remote: Remote) => void,
  ) {}

  read(line: string) {
    if (!line.trim()) return
    const event = parseObject(line)
    switch (event.type) {
      case "thread.started": {
        const id = event.thread_id
        if (typeof id !== "string" || !uuid.test(id) || (this.thread && this.thread !== id)) {
          this.invalid = true
          return
        }
        this.thread = id
        this.onRemote({ id, url: `https://chatgpt.com/local/${id}` })
        break
      }
      case "turn.started":
        if (!this.thread || this.started) this.invalid = true
        this.started = true
        break
      case "item.completed": {
        if (!this.started || this.completed) break
        const item = object(event.item)
        if (item.type === "agent_message" && typeof item.text === "string" && item.phase !== "commentary") {
          this.answer = item.text
        }
        break
      }
      case "turn.completed":
        if (!this.started || this.completed) this.invalid = true
        this.completed = true
        break
      case "turn.failed":
      case "error": {
        const message = object(event.error).message ?? event.message
        this.failure = failureStatus(typeof message === "string" ? message : "") ?? "failed"
        break
      }
      case undefined:
        this.invalid = true
    }
  }

  finish(exitCode: number | null, diagnostic: string): Outcome {
    const failure = this.failure ?? failureStatus(diagnostic)
    if (failure) return { status: failure }
    if (!this.thread) return { status: "launch_unconfirmed" }
    if (!this.started || this.invalid || !this.completed || exitCode !== 0) {
      return { status: "interrupted" }
    }
    if (!this.answer.trim()) return { status: "unverified_result", detail: "final_response_missing" }
    const answer = parseObject(this.answer.trim().replace(/^```(?:json)?\s*\n([\s\S]+)\n```$/, "$1"))
    return verifiedAnswer(answer, this.repo, this.commit)
  }
}
