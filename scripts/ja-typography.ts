import { lstatSync, readFileSync, writeFileSync } from "node:fs"
import type { Nodes } from "mdast"
import { fromMarkdown } from "mdast-util-from-markdown"
import { frontmatterFromMarkdown } from "mdast-util-frontmatter"
import { gfmFromMarkdown } from "mdast-util-gfm"
import { frontmatter } from "micromark-extension-frontmatter"
import { gfm } from "micromark-extension-gfm"

const parse = (source: string) =>
  fromMarkdown(source, {
    extensions: [frontmatter(["yaml", "toml"]), gfm()],
    mdastExtensions: [frontmatterFromMarkdown(["yaml", "toml"]), gfmFromMarkdown()],
  })

const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u
const japanese = "[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}々ー]"
const japaneseCharacter = new RegExp(japanese, "u")
const space = new RegExp(`(?<=${japanese})[ \u3000]+(?=[A-Za-z0-9])|(?<=[A-Za-z0-9])[ \u3000]+(?=${japanese})`, "gu")
const wide = /[！-／０-９：-＠［-｀｛-～]/g
const wordCharacter = /[A-Za-z0-9Ａ-Ｚａ-ｚ０-９]/
const quoted =
  /「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|＂[^＂\r\n]*＂|"[^"\r\n]*"|(?<!\w)'[^'\r\n]*'(?!\w)|<(code|pre|kbd|samp)\b[^>]*>[\s\S]*?<\/\1>/giu
const pathOrUrl =
  /(?:[\w+.-]+:\/\/|mailto:|[A-Za-z]:\\|(?:\.{1,2}|~)?\/)[^\s`<>()「」『』（）。，、]+|[\w.\p{L}\p{N}-]+(?:[/\\][^\s`<>()「」『』（）。，、]+|\.[A-Za-z][\w-]{0,8}\b)/gu
const entity = /[&＆](?:[#＃](?:[xX][0-9a-fA-F０-９]+|[0-9０-９]+)|[a-zA-Z][a-zA-Z0-9]+)[;；]/g
const command =
  /^[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+)?(?:[$%] |(?:git|gh|bun|npm|npx|pnpm|node|uv|curl|sudo|bash|sh|cd|just) [\w./-]+)/

type Range = { start: number; end: number }
type Replacement = Range & { value: string }

function textRanges(tree: ReturnType<typeof parse>, source: string) {
  const text: Range[] = []
  const exclusions: Range[] = []
  const bom = Number(source.startsWith("\uFEFF"))
  function visit(node: Nodes) {
    const point = node.position
    if (point?.start.offset === undefined || point.end.offset === undefined) return
    const start = point.start.offset + bom
    const end = point.end.offset + bom
    if (node.type === "text") text.push({ start, end })
    if (node.type === "paragraph" || node.type === "heading" || node.type === "tableCell") {
      const raw = source.slice(start, end)
      for (const match of raw.matchAll(quoted)) {
        exclusions.push({ start: start + match.index, end: start + match.index + match[0].length })
      }
    }
    if (
      node.type === "root" ||
      node.type === "heading" ||
      node.type === "paragraph" ||
      node.type === "list" ||
      node.type === "listItem" ||
      node.type === "table" ||
      node.type === "tableRow" ||
      node.type === "tableCell" ||
      node.type === "emphasis" ||
      node.type === "strong" ||
      node.type === "delete"
    ) {
      for (const child of node.children) visit(child)
    }
  }
  visit(tree)
  return { text, exclusions }
}

function normalize(text: string) {
  return text
    .replace(wide, (char: string, index: number) => {
      if (
        (char === "！" || char === "？") &&
        !(wordCharacter.test(text[index - 1] ?? "") && wordCharacter.test(text[index + 1] ?? ""))
      )
        return char
      return String.fromCharCode(char.charCodeAt(0) - 0xfee0)
    })
    .replace(space, "")
}

function outline(tree: ReturnType<typeof parse>) {
  return JSON.stringify(tree, function (key, value: unknown) {
    return key === "position" || (key === "value" && this.type === "text") ? undefined : value
  })
}

function applyReplacements(source: string, replacements: Replacement[]) {
  let result = ""
  let offset = 0
  for (const { start, end, value } of replacements) {
    result += source.slice(offset, start) + value
    offset = end
  }
  return result + source.slice(offset)
}

export function fixTypography(source: string, editable: readonly Range[] = [{ start: 0, end: source.length }]) {
  if (!editable.length || !kana.test(source) || !/[ \u3000！-／０-９：-＠［-｀｛-～]/.test(source)) return source
  const tree = parse(source)
  const { text, exclusions } = textRanges(tree, source)
  if (!text.some(({ start, end }) => kana.test(source.slice(start, end)))) return source

  const replacements: Replacement[] = []
  for (const { start, end } of text) {
    for (const line of source.slice(start, end).matchAll(/[^\r\n]+/g)) {
      const lineStart = start + line.index
      const lineEnd = lineStart + line[0].length
      const physicalStart =
        Math.max(source.lastIndexOf("\n", lineStart - 1), source.lastIndexOf("\r", lineStart - 1)) + 1
      const physicalLine = /^[^\r\n]*/.exec(source.slice(physicalStart))?.[0] ?? ""
      if (!japaneseCharacter.test(physicalLine) || command.test(physicalLine)) continue

      const protectedRanges = [
        ...exclusions.filter(range => range.start < lineEnd && range.end > lineStart),
        ...[pathOrUrl, entity]
          .flatMap(pattern => [...line[0].matchAll(pattern)])
          .map(match => ({
            start: lineStart + match.index,
            end: lineStart + match.index + match[0].length,
          })),
        { start: lineEnd, end: lineEnd },
      ].sort((a, b) => a.start - b.start)
      for (const range of editable) {
        let cursor = Math.max(lineStart, range.start)
        for (const excluded of protectedRanges) {
          const limit = Math.min(excluded.start, range.end)
          if (cursor < limit) {
            const plain = source.slice(cursor, limit)
            const value = normalize(plain)
            if (value !== plain) {
              replacements.push({ start: cursor, end: limit, value })
            }
          }
          cursor = Math.max(cursor, excluded.end)
        }
      }
    }
  }
  if (!replacements.length) return source

  const originalOutline = outline(tree)
  const result = applyReplacements(source, replacements)
  if (outline(parse(result)) === originalOutline) return result

  // Keep safe fixes elsewhere if one line would introduce a Markdown delimiter.
  const safe: Replacement[] = []
  for (const replacement of replacements) {
    safe.push(replacement)
    if (outline(parse(applyReplacements(source, safe))) !== originalOutline) safe.pop()
  }
  return applyReplacements(source, safe)
}

if (import.meta.main) {
  const [mode, ...files] = Bun.argv.slice(2)
  if (mode !== "--check" && mode !== "--fix") {
    console.error("Usage: bun scripts/ja-typography.ts --check|--fix [file.md ...]")
    process.exit(2)
  }
  const lockedSkills = JSON.parse(readFileSync(new URL("../skills-lock.json", import.meta.url), "utf8")).skills
  const candidates = files.length
    ? files
    : (await Bun.$`git ls-files -z -- '*.md' '*.markdown'`.text()).split("\0").filter(file => {
        const [directory, skill] = file.split("/")
        return (
          file &&
          !file.startsWith("ab/fixtures/") &&
          !(directory === "skills" && Object.hasOwn(lockedSkills, skill)) &&
          lstatSync(file, { throwIfNoEntry: false })?.isFile()
        )
      })
  for (const file of candidates) {
    if (!lstatSync(file).isFile()) continue
    const bytes = readFileSync(file)
    const source = bytes.toString("utf8")
    if (!Buffer.from(source).equals(bytes)) continue
    const result = fixTypography(source)
    if (source === result) continue
    if (mode === "--fix") writeFileSync(file, result)
    else process.exitCode = 1
    console.log(file)
  }
}
