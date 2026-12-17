import { hash } from "node:crypto"

const commentId = /^e[1-9]\d{0,14}$/

export function proseEvidence(comments) {
  const substantial = comments.filter(({ id, text }) => commentId.test(id) && text.trim().length >= 32)
  if (!substantial.length) return null
  const latest = substantial.at(-1).text.trim()
  const layout = /^\s*(?:[-*•]|\d+[.)])\s+/m.test(latest) ? "list" : latest.includes("\n") ? "multiline" : "paragraph"
  return {
    shape: `${Math.min(substantial.length, 3)}:${layout}`,
    events: substantial.slice(-2).map(comment => comment.id),
  }
}

export function proseGroups(rows) {
  const groups = new Map()
  for (const row of rows) {
    if (!row.prose) continue
    const group = groups.get(row.prose.shape) ?? []
    group.push(row)
    groups.set(row.prose.shape, group)
  }
  return [...groups.values()].flatMap(group => {
    if (group.length < 2) return []
    const rows = group.toSorted((a, b) => b.closed.localeCompare(a.closed) || a.key.localeCompare(b.key)).slice(0, 6)
    const refs = rows.map(row => row.key.slice(0, 24))
    const evidence = rows.map(row => [row.key, row.prose.events])
    const id = hash("sha256", JSON.stringify([rows[0].prose.shape, evidence])).slice(0, 24)
    return [{ summary: { id, itemCount: group.length, refs }, rows }]
  })
}

export function reviewExcerpts(comments, events) {
  return comments
    .filter(comment => events.includes(comment.id))
    .map(({ text }) =>
      text
        .replace(/```[\s\S]*?(?:```|$)/g, "[code]")
        .replace(/\x60[^\x60\n]*\x60/g, "[code]")
        .replace(/\b(?:https?:\/\/|file:\/\/|www\.)[^\s]+/giu, "[link]")
        .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
        .replace(/(?<!\S)(?:\.{1,2}\/|~?\/|[A-Za-z]:\\)\S+/g, "[path]")
        .replace(/\b[\w-]{24,}\b/g, "[identifier]")
        .replace(/\d{5,}/g, "[number]")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 400),
    )
}
