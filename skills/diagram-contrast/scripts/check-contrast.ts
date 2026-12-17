#!/usr/bin/env bun
// Reports text/surface pairs and canvas lines in Mermaid and draw.io sources that fall below
// WCAG AA on a light (#ffffff) or dark (#0d1117) page. Usage: check-contrast.ts [--json] <file>...

import { readFileSync } from "node:fs"
import process from "node:process"
import { inflateRawSync } from "node:zlib"

export const TEXT_MIN = 4.5
export const LINE_MIN = 3
export const CANVASES = ["#ffffff", "#0d1117"] as const

type Rgba = { r: number; g: number; b: number; a: number }
type Kind = "text" | "line" | "setup"

export type Check = {
  source: string
  element: string
  kind: Kind
  fg?: string
  bg?: string
  ratio?: number
  min?: number
  problem?: string
  pass: boolean
}

const NAMED: Record<string, string> = { white: "#ffffff", black: "#000000" }

export function parseColor(raw: string | undefined): Rgba | undefined {
  if (!raw) return undefined
  const value = (NAMED[raw.trim().toLowerCase()] ?? raw).trim().toLowerCase()
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(value)
  if (hex) {
    const digits = hex[1].length <= 4 ? [...hex[1]].map(d => d + d).join("") : hex[1]
    const channel = (i: number) => parseInt(digits.slice(i, i + 2), 16)
    return { r: channel(0), g: channel(2), b: channel(4), a: digits.length === 8 ? channel(6) / 255 : 1 }
  }
  const fn = /^rgba?\(([^)]*)\)$/.exec(value)
  if (fn) {
    const [r, g, b, a = "1"] = fn[1].split(/[\s,/]+/).filter(Boolean)
    return { r: Number(r), g: Number(g), b: Number(b), a: Number(a) }
  }
  return undefined
}

function luminance({ r, g, b }: Rgba): number {
  const linear = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

const toHex = ({ r, g, b }: Rgba) => "#" + [r, g, b].map(c => Math.round(c).toString(16).padStart(2, "0")).join("")

// `top` painted at `alpha` over an opaque `under`.
function blend(top: string | undefined, alpha: number, under: string): string | undefined {
  const [t, u] = [parseColor(top), parseColor(under)]
  if (!t || !u || isUnset(top)) return undefined
  const mix = (a: number, b: number) => a * alpha + b * (1 - alpha)
  return toHex({ r: mix(t.r, u.r), g: mix(t.g, u.g), b: mix(t.b, u.b), a: 1 })
}

export function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const isUnset = (raw: string | undefined) => raw === undefined || raw === "" || raw === "default"
const isFilled = (raw: string | undefined): raw is string => !isUnset(raw) && raw !== "none"

// One fg/bg comparison. Unset, unparsable or translucent colors fail: the viewer decides them.
function compare(source: string, element: string, kind: Kind, fg?: string, bg?: string): Check {
  const min = kind === "text" ? TEXT_MIN : LINE_MIN
  const base = { source, element, kind, fg, bg, min }
  const role = kind === "text" ? "text color" : "line color"
  if (isUnset(fg)) return { ...base, problem: `${role} unset (theme default)`, pass: false }
  if (isUnset(bg)) return { ...base, problem: "surface color unset (theme default)", pass: false }
  const fgColor = parseColor(fg)
  const bgColor = parseColor(bg)
  if (!fgColor || !bgColor) return { ...base, problem: `unparsable color ${!fgColor ? fg : bg}`, pass: false }
  if (bgColor.a < 1) return { ...base, problem: `translucent surface ${bg}`, pass: false }
  const ratio = Math.round(contrast(fgColor, bgColor) * 100) / 100
  return { ...base, ratio, pass: ratio >= min }
}

function onCanvases(source: string, element: string, kind: Kind, fg: string | undefined, canvases: readonly string[]) {
  return canvases.map(canvas => compare(source, `${element} on canvas`, kind, fg, canvas))
}

// ---------- Mermaid ----------

type MermaidConfig = { theme?: string; vars: Record<string, string> }

function parseLooseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    const quoted = text.replace(/'/g, '"').replace(/([{,]\s*)([A-Za-z_][\w-]*)\s*:/g, '$1"$2":')
    return JSON.parse(quoted)
  }
}

function readInitDirective(body: string): MermaidConfig | undefined {
  const match = /%%\{\s*(?:init|initialize)\s*:\s*([\s\S]*?)\}%%/.exec(body)
  if (!match) return undefined
  try {
    const parsed = parseLooseJson(match[1]) as { theme?: string; themeVariables?: Record<string, string> }
    return { theme: parsed.theme, vars: { ...parsed.themeVariables } }
  } catch {
    return { theme: "unreadable (fix the %%{init}%% JSON)", vars: {} }
  }
}

function readFrontmatter(body: string): MermaidConfig | undefined {
  const match = /^\s*---\n([\s\S]*?)\n---/.exec(body)
  if (!match) return undefined
  const config: MermaidConfig = { vars: {} }
  let inVars = false
  let varsIndent = 0
  for (const line of match[1].split("\n")) {
    const entry = /^(\s*)([\w-]+)\s*:\s*(.*?)\s*$/.exec(line)
    if (!entry) continue
    const [, indent, key, rawValue] = entry
    const value = rawValue.replace(/^["']|["']$/g, "")
    if (inVars && indent.length > varsIndent) config.vars[key] = value
    else inVars = false
    if (key === "theme" && !inVars) config.theme = value
    if (key === "themeVariables") {
      inVars = true
      varsIndent = indent.length
    }
  }
  return config.theme || Object.keys(config.vars).length ? config : undefined
}

// Mirrors the fallbacks in mermaid's theme-base.js for the variables checked here.
function resolveThemeVariables(vars: Record<string, string>): Record<string, string | undefined> {
  const v: Record<string, string | undefined> = { ...vars }
  const invert = (raw: string | undefined) => {
    const c = parseColor(raw)
    return c && !isUnset(raw) ? toHex({ r: 255 - c.r, g: 255 - c.g, b: 255 - c.b, a: 1 }) : undefined
  }
  v.secondaryTextColor ??= invert(v.secondaryColor)
  v.tertiaryTextColor ??= invert(v.tertiaryColor)
  v.textColor ??= v.primaryTextColor
  v.nodeTextColor ??= v.primaryTextColor
  v.mainBkg ??= v.primaryColor
  v.clusterBkg ??= v.tertiaryColor
  v.titleColor ??= v.tertiaryTextColor
  v.edgeLabelBackground ??= v.secondaryColor
  return v
}

function styleProps(list: string): Record<string, string> {
  const props: Record<string, string> = {}
  for (const part of list.split(/,(?![^(]*\))/)) {
    const [key, ...rest] = part.split(":")
    if (key && rest.length) props[key.trim()] = rest.join(":").trim().replace(/;$/, "")
  }
  return props
}

export function checkMermaid(body: string, source: string, canvases: readonly string[] = CANVASES): Check[] {
  const checks: Check[] = []
  const config = readInitDirective(body) ?? readFrontmatter(body)
  const theme = config?.theme
  if (theme !== "base" && theme !== "neutral") {
    checks.push({
      source,
      element: "theme",
      kind: "setup",
      problem: `theme ${theme ?? "unset"}: viewers swap default/dark palettes; pin "base" or "neutral" with themeVariables`,
      pass: false,
    })
  }
  const v = resolveThemeVariables(config?.vars ?? {})
  checks.push(
    compare(source, "node text (primaryTextColor on primaryColor)", "text", v.primaryTextColor, v.primaryColor),
    compare(source, "node label (nodeTextColor on mainBkg)", "text", v.nodeTextColor, v.mainBkg),
    ...onCanvases(source, "edges (lineColor)", "line", v.lineColor, canvases),
  )
  if (/^\s*erDiagram\b/m.test(body)) {
    // ER relationship labels sit on tertiaryColor at 50% alpha, so the canvas shows through.
    for (const canvas of canvases) {
      const element = `relationship label (nodeTextColor on tertiaryColor 50% over ${canvas})`
      const surface = isUnset(config?.vars.tertiaryColor) ? undefined : blend(v.tertiaryColor, 0.5, canvas)
      checks.push(compare(source, element, "text", v.nodeTextColor, surface))
    }
  } else {
    checks.push(
      compare(source, "edge label (textColor on edgeLabelBackground)", "text", v.textColor, v.edgeLabelBackground),
      compare(
        source,
        "edge label (nodeTextColor on edgeLabelBackground)",
        "text",
        v.nodeTextColor,
        v.edgeLabelBackground,
      ),
    )
  }
  const optionalPairs: [string, string, string][] = [
    ["secondaryTextColor", "secondaryColor", "secondary"],
    ["tertiaryTextColor", "tertiaryColor", "tertiary"],
    ["titleColor", "clusterBkg", "cluster title"],
    ["nodeTextColor", "rowOdd", "ER row (odd)"],
    ["nodeTextColor", "rowEven", "ER row (even)"],
    ["nodeTextColor", "attributeBackgroundColorOdd", "ER attribute (odd)"],
    ["nodeTextColor", "attributeBackgroundColorEven", "ER attribute (even)"],
  ]
  for (const [fg, bg, label] of optionalPairs) {
    if (config?.vars[bg] !== undefined) checks.push(compare(source, `${label} (${fg} on ${bg})`, "text", v[fg], v[bg]))
  }

  for (const line of body.split("\n")) {
    const classDef = /^\s*(classDef|style)\s+(\S+)\s+(.+?);?\s*$/.exec(line)
    if (classDef) {
      const props = styleProps(classDef[3])
      const element = `${classDef[1]} ${classDef[2]}`
      if (props.fill && props.fill !== "none") checks.push(compare(source, element, "text", props.color, props.fill))
      else if (props.color) checks.push(...onCanvases(source, `${element} text`, "text", props.color, canvases))
    }
    const linkStyle = /^\s*linkStyle\s+(\S+)\s+(.+?);?\s*$/.exec(line)
    if (linkStyle) {
      const props = styleProps(linkStyle[2])
      const element = `linkStyle ${linkStyle[1]}`
      if (props.stroke) checks.push(...onCanvases(source, element, "line", props.stroke, canvases))
      if (props.color) checks.push(compare(source, `${element} label`, "text", props.color, v.edgeLabelBackground))
    }
  }
  return checks
}

export function mermaidBlocks(text: string, file: string): { body: string; source: string }[] {
  if (/\.(mmd|mermaid)$/i.test(file)) return [{ body: text, source: file }]
  const blocks: { body: string; source: string }[] = []
  const fence = /^(```|~~~)mermaid[^\n]*\n([\s\S]*?)^\1/gm
  for (const match of text.matchAll(fence)) {
    const line = text.slice(0, match.index).split("\n").length
    blocks.push({ body: match[2], source: `${file}:${line}` })
  }
  return blocks
}

// ---------- draw.io ----------

type Cell = { id: string; parent?: string; value: string; style: Record<string, string>; edge: boolean }

function attr(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)
  return match ? decodeEntities(match[1]) : undefined
}

function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#xa;|&#10;/gi, "\n")
    .replace(/&amp;/g, "&")
}

function parseStyle(style: string | undefined): Record<string, string> {
  const props: Record<string, string> = {}
  for (const part of (style ?? "").split(";")) {
    const [key, ...rest] = part.split("=")
    if (key) props[key.trim()] = rest.length ? rest.join("=").trim() : ""
  }
  return props
}

function diagramModels(xml: string): string[] {
  const models: string[] = []
  for (const match of xml.matchAll(/<diagram\b[^>]*>([\s\S]*?)<\/diagram>/g)) {
    const inner = match[1].trim()
    if (inner.startsWith("<")) models.push(inner)
    else if (inner) models.push(decodeURIComponent(inflateRawSync(Buffer.from(inner, "base64")).toString("utf8")))
  }
  return models.length ? models : [xml]
}

function checkDrawioModel(model: string, source: string): Check[] {
  const background = attr(/<mxGraphModel\b[^>]*>/.exec(model)?.[0] ?? "", "background")
  const pinned = background && background !== "none" && parseColor(background)
  const canvases = pinned ? [background] : CANVASES
  const cells = new Map<string, Cell>()
  for (const match of model.matchAll(/<mxCell\b[^>]*?\/?>/g)) {
    const tag = match[0]
    const id = attr(tag, "id") ?? ""
    cells.set(id, {
      id,
      parent: attr(tag, "parent"),
      value: attr(tag, "value") ?? "",
      style: parseStyle(attr(tag, "style")),
      edge: attr(tag, "edge") === "1",
    })
  }
  const isLayer = (cell: Cell) => !cell.parent || !cells.get(cell.parent)?.parent
  const isSwimlane = (cell: Cell) => cell.style.swimlane !== undefined || cell.style.shape === "swimlane"
  const isText = (cell: Cell) => cell.style.text !== undefined || cell.style.shape === "text"
  // What unfilled text inside a container sits on: the swimlane body, the container fill, or the canvas.
  const surfaceBehind = (cell: Cell): string | undefined => {
    const parent = cell.parent ? cells.get(cell.parent) : undefined
    if (!parent || parent.edge || isLayer(parent)) return undefined
    const fill = isSwimlane(parent) ? parent.style.swimlaneFillColor : parent.style.fillColor
    if (isFilled(fill)) return fill
    return fill === "none" || isText(parent) || isSwimlane(parent) ? surfaceBehind(parent) : "default"
  }

  const checks: Check[] = []
  for (const cell of cells.values()) {
    const { style } = cell
    const name = `cell ${cell.id}`
    if (cell.edge && style.strokeColor !== "none")
      checks.push(...onCanvases(source, `${name} line`, "line", style.strokeColor, canvases))
    const label = cell.value.replace(/<[^>]*>/g, "").trim()
    if (!label || style.noLabel === "1" || style.shape === "image") continue
    const parentCell = cell.parent ? cells.get(cell.parent) : undefined
    const isEdgeLabel = cell.edge || Boolean(parentCell?.edge)
    let surface: string | undefined
    if (isEdgeLabel) surface = style.labelBackgroundColor
    else if (isSwimlane(cell) || isFilled(style.fillColor)) surface = style.fillColor ?? "default"
    else if (style.fillColor === "none" || isText(cell)) surface = style.labelBackgroundColor ?? surfaceBehind(cell)
    else surface = "default"
    if (surface && surface !== "none") checks.push(compare(source, name, "text", style.fontColor, surface))
    else checks.push(...onCanvases(source, `${name} text`, "text", style.fontColor, canvases))
  }
  return checks
}

export function checkDrawio(xml: string, source: string): Check[] {
  const models = diagramModels(xml)
  return models.flatMap((model, i) => checkDrawioModel(model, models.length > 1 ? `${source}#page${i + 1}` : source))
}

// ---------- CLI ----------

export function checkFile(file: string): Check[] {
  const text = readFileSync(file, "utf8")
  if (/\.drawio$|\.xml$/i.test(file)) return checkDrawio(text, file)
  return mermaidBlocks(text, file).flatMap(block => checkMermaid(block.body, block.source))
}

function describe(check: Check): string {
  const status = check.pass ? "ok  " : "FAIL"
  const colors = check.fg || check.bg ? ` ${check.fg ?? "?"} on ${check.bg ?? "?"}` : ""
  const ratio = check.ratio !== undefined ? ` ${check.ratio}:1 (min ${check.min})` : ""
  return `${status} ${check.source} ${check.element}${colors}${ratio}${check.problem ? ` - ${check.problem}` : ""}`
}

function main(argv: string[]): number {
  const json = argv.includes("--json")
  const files = argv.filter(arg => arg !== "--json")
  if (!files.length) {
    console.error("usage: check-contrast.ts [--json] <file.mmd|file.md|file.drawio>...")
    return 2
  }
  const checks = files.flatMap(checkFile)
  const tally = (kind: Kind) => {
    const of = checks.filter(c => c.kind === kind)
    return `${of.filter(c => c.pass).length}/${of.length}`
  }
  if (json) console.log(JSON.stringify({ checks, text: tally("text"), line: tally("line") }, null, 2))
  else {
    for (const check of checks) console.log(describe(check))
    console.log(`text ${tally("text")} pass, lines ${tally("line")} pass, setup ${tally("setup")} pass`)
  }
  return checks.every(c => c.pass) ? 0 : 1
}

if (import.meta.main) process.exit(main(process.argv.slice(2)))
