import { hash } from "node:crypto"
import { type CandidateGroup, type IntakeRow, type ProseEvidence, type ProseRow, eventPattern } from "./model.ts"

export interface Comment {
  id: string
  text: string
}

const lineBreaks = "\n\r\u2028\u2029"
const space = "\\s"
const inline = `(?:(?![${lineBreaks}])${space})`
const listLayout = new RegExp(`(?:^|(?<=[${lineBreaks}]))${inline}*(?:[-*•]|[0-9]+[.)])${space}`)
const pathBoundary = "\\s\\\"'()\\[\\]{}<>,;:=|!?、。〈〉《》「」『』【】（）［］，；：＝！？“”‘’"

// Greedily capture the entire opening run, then prefer equal closing runs for inline spans.
const backtickCode =
  /(?<!`)(?:(?<fence>`{3,})(?!`)[\s\S]*?(?:(?<!`)\k<fence>`*|(?![\s\S]))|(?<span>`{1,2})(?!`)(?:[\s\S]*?(?<!`)\k<span>(?!`)|[\s\S]*?(?<!`)\k<span>`+))/g
const redactions: [RegExp, string][] = [
  [backtickCode, "[code]"],
  [/(?<![A-Za-z0-9_])(?:https?:\/\/|file:\/\/|www\.)\S+/gi, "[link]"],
  [/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]"],
  [new RegExp(String.raw`(?:(?<!\S)\.{1,2}/|(?<![^${pathBoundary}])(?:~?/|[A-Za-z]:\\))\S+`, "g"), "[path]"],
  [/\b[\w-]{24,}\b/g, "[identifier]"],
  [/[0-9]{5,}/g, "[number]"],
]

export function proseEvidence(comments: Comment[]): ProseEvidence | null {
  const substantial = comments.filter(({ text }) => text.trim().length >= 32)
  const latest = substantial.at(-1)?.text.trim()
  if (!latest) return null
  const layout = listLayout.test(latest) ? "list" : latest.includes("\n") ? "multiline" : "paragraph"
  return {
    shape: `${Math.min(substantial.length, 3)}:${layout}`,
    events: substantial.slice(-2).map(comment => comment.id),
  }
}

export function proseGroups(rows: IntakeRow[]): CandidateGroup[] {
  const groups = new Map<string, ProseRow[]>()
  for (const row of rows) {
    if (!row.prose) continue
    const group = groups.get(row.prose.shape) ?? []
    group.push(row)
    groups.set(row.prose.shape, group)
  }
  return [...groups].flatMap(([shape, group]) => {
    if (group.length < 2) return []
    const rows = group.toSorted((a, b) => b.closed.localeCompare(a.closed) || a.key.localeCompare(b.key)).slice(0, 6)
    const refs = rows.map(row => row.key.slice(0, 24))
    const evidence = rows.map(row => [row.key, row.prose.events])
    const id = hash("sha256", JSON.stringify([shape, evidence])).slice(0, 24)
    return [{ summary: { id, itemCount: group.length, refs }, rows }]
  })
}

export function reviewExcerpts(comments: Comment[], events: string[]): string[] {
  return comments
    .filter(({ id }) => eventPattern.test(id) && events.includes(id))
    .map(({ text }) => {
      // Keep the same code-point ceiling as the Python reader, before running any redaction regex.
      if (text.length > 8192 || (text.length > 4096 && [...text].length > 4096)) return "[omitted: comment too long]"
      for (const [pattern, replacement] of redactions) text = text.replace(pattern, replacement)
      return text.replace(/\s+/g, " ").trim().slice(0, 400)
    })
}
