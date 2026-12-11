import { createHash } from "node:crypto"
import { type ContextPart, estimateTokens, type PartItem, type PartKind } from "./contract"

/** Characters kept per blob, by what the text is. Token counts always use the full text. */
export const LIMITS = {
  base: 40_000,
  item: 8_000,
  skill: 12_000,
  prompt: 6_000,
  result: 1_000,
  reply: 2_000,
  preview: 600,
}

/** Content-addressed text store, so a system prompt shared by 300 sessions is written once. */
export class BlobStore {
  blobs: Record<string, string> = {}

  put(text: string | null | undefined, limit: number = LIMITS.item): string | null {
    if (!text) return null
    const kept = text.length > limit ? `${text.slice(0, limit)}\n… (${text.length - limit} more characters)` : text
    const key = createHash("sha1").update(kept).digest("base64url").slice(0, 12)
    this.blobs[key] ??= kept
    return key
  }
}

export function cut(text: string | null | undefined, limit: number = LIMITS.preview): string {
  if (!text) return ""
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
}

export function item(
  store: BlobStore,
  label: string,
  text: string,
  { limit = LIMITS.item, tokens }: { limit?: number; tokens?: number } = {},
): PartItem {
  return { label, tokens: tokens ?? estimateTokens(text), blob: store.put(text, limit) }
}

/** A part made of items stores no text of its own; its tokens are the items' sum. */
export function part(
  store: BlobStore,
  kind: PartKind,
  label: string,
  text: string | null,
  { items, limit = LIMITS.base }: { items?: PartItem[]; limit?: number } = {},
): ContextPart {
  if (items?.length) {
    const sorted = [...items].sort((a, b) => b.tokens - a.tokens)
    return { kind, label, tokens: sorted.reduce((sum, i) => sum + i.tokens, 0), blob: null, items: sorted }
  }
  return { kind, label, tokens: estimateTokens(text), blob: store.put(text, limit) }
}

/** A text split into sections when it has them (system prompt by heading); the sections carry the text. */
export function splitPart(
  store: BlobStore,
  kind: PartKind,
  label: string,
  text: string,
  items?: PartItem[],
): ContextPart {
  return items?.length ? part(store, kind, label, null, { items }) : part(store, kind, label, text)
}

/** Drop blobs nothing in the graph points at, such as text from turns outside the range. */
export function referencedBlobs(all: Record<string, string>, keys: Iterable<string | null>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of keys) if (k && all[k] !== undefined) out[k] = all[k]
  return out
}

/** Items at markdown headings, so a system prompt decomposes by section. */
export function sectionItems(store: BlobStore, text: string, heading = /^#{1,2} (.+)$/gm): PartItem[] | undefined {
  const marks = [...text.matchAll(heading)]
  if (marks.length < 2) return undefined
  const out: PartItem[] = []
  const first = marks[0].index ?? 0
  const limit = LIMITS.base
  if (first > 0 && text.slice(0, first).trim()) out.push(item(store, "(preamble)", text.slice(0, first), { limit }))
  marks.forEach((m, i) => {
    const start = m.index ?? 0
    out.push(item(store, m[1].trim(), text.slice(start, marks[i + 1]?.index ?? text.length), { limit }))
  })
  return out
}

/** Items from a "- name: description" listing, one per skill. */
export function listingItems(store: BlobStore, text: string): PartItem[] | undefined {
  const entries: { label: string; text: string }[] = []
  let preamble = ""
  for (const line of text.split("\n")) {
    const m = /^\s*- ([^:\s][^:]*?):\s/.exec(line)
    if (m) entries.push({ label: m[1], text: line })
    else if (entries.length) entries[entries.length - 1].text += `\n${line}`
    else preamble += `${line}\n`
  }
  if (entries.length < 2) return undefined
  const items = entries.map(e => item(store, e.label, e.text.trimEnd()))
  // The instructions before the first entry ("Use a matching skill…") are context too.
  return preamble.trim() ? [item(store, "(preamble)", preamble.trimEnd()), ...items] : items
}

/** How many listed entries a listing part holds, leaving out its preamble. */
export const entries = (items: PartItem[]) => items.filter(i => i.label !== "(preamble)").length

/** One part per turn for all tool output, with one item per call. */
export function toolResultPart(results: PartItem[]): ContextPart | null {
  if (!results.length) return null
  const sorted = [...results].sort((a, b) => b.tokens - a.tokens)
  return {
    kind: "tool-result",
    label: `${results.length} tool result${results.length === 1 ? "" : "s"}`,
    tokens: sorted.reduce((s, i) => s + i.tokens, 0),
    blob: null,
    items: sorted,
  }
}
