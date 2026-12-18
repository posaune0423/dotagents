import assert from "node:assert/strict"
import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import path from "node:path"
import { deflateRawSync } from "node:zlib"
import { type Check, checkDrawio, checkFile, checkMermaid, contrast, parseColor } from "../scripts/check-contrast.ts"

const here = import.meta.dirname
const fixture = (name: string) => path.join(here, "fixtures", name)
const script = path.join(here, "../scripts/check-contrast.ts")
const repoRoot = path.resolve(here, "../../..")
const failing = (checks: Check[]) => checks.filter(c => !c.pass)
function color(css: string) {
  const result = parseColor(css)
  assert.ok(result)
  return result
}
const HEADER =
  '%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#ddf4ff", "primaryTextColor": "#111111", "lineColor": "#6e7781", "textColor": "#111111", "edgeLabelBackground": "#ffffff", "tertiaryColor": "#ffffff"}}}%%'

test("contrast follows WCAG 2 relative luminance", () => {
  expect(contrast(color("#ffffff"), color("#000000"))).toBeCloseTo(21, 5)
  expect(contrast(color("#767676"), color("white"))).toBeCloseTo(4.54, 2)
  expect(parseColor("#abc")).toEqual({ r: 0xaa, g: 0xbb, b: 0xcc, a: 1 })
  expect(parseColor("rgba(232, 232, 232, 0.8)")).toEqual({ r: 232, g: 232, b: 232, a: 0.8 })
})

test("no text color passes 4.5:1 on both the light and the dark page", () => {
  for (let v = 0; v < 256; v++) {
    const grey = color(`rgb(${v}, ${v}, ${v})`)
    const worst = Math.min(contrast(grey, color("#ffffff")), contrast(grey, color("#0d1117")))
    expect(worst).toBeLessThan(4.5)
  }
})

test("passing Mermaid fixtures report no failures, in Markdown and front-matter config", () => {
  const checks = checkFile(fixture("pass.md"))
  expect(failing(checks)).toEqual([])
  expect(new Set(checks.map(c => c.source))).toEqual(new Set([`${fixture("pass.md")}:3`, `${fixture("pass.md")}:15`]))
  expect(checks.some(c => c.element === "classDef strong" && c.ratio === 7.59)).toBe(true)
})

test("Mermaid without a pinned theme, with a fill but no text color, or with faint text fails", () => {
  const problems = failing(checkFile(fixture("fail.mmd"))).map(c => `${c.element}: ${c.problem ?? c.ratio}`)
  expect(problems).toContain(
    'theme: theme unset: viewers swap default/dark palettes; pin "base" or "neutral" with themeVariables',
  )
  expect(problems).toContain("classDef pale: text color unset (theme default)")
  expect(problems.find(p => p.startsWith("classDef faint"))).toBe("classDef faint: 2.67")
  expect(problems).toContain("linkStyle 0 on canvas: 1.5")
})

test("a dark default theme is not a pinned theme", () => {
  const checks = checkMermaid('%%{init: {"theme": "dark"}}%%\nflowchart LR\n  a --> b', "x")
  expect(failing(checks).map(c => c.element)).toContain("theme")
})

test("ER relationship labels are checked against tertiaryColor at 50% over each page", () => {
  const er = (ink: string) => `${HEADER.replace(/#111111/g, ink)}\nerDiagram\n  a ||--o{ b : "has"`
  const dark = (checks: Check[]) =>
    checks.find(c => c.element.startsWith("relationship label") && c.element.endsWith("#0d1117)"))
  expect(dark(checkMermaid(er("#111111"), "x"))).toMatchObject({ bg: "#86888b", pass: true })
  expect(dark(checkMermaid(er("#1f2328"), "x"))).toMatchObject({ bg: "#86888b", pass: false })
})

test("the drawio-architecture card asset passes", () => {
  const asset = path.join(repoRoot, "skills/drawio-architecture/assets/runtime-card.drawio")
  const checks = checkFile(asset)
  expect(checks.length).toBeGreaterThan(0)
  expect(failing(checks)).toEqual([])
})

test("draw.io: text inside a swimlane body sits on swimlaneFillColor, edges need stroke and label background", () => {
  const checks = checkFile(fixture("pass.drawio"))
  expect(failing(checks)).toEqual([])
  expect(checks.find(c => c.element === "cell body")).toMatchObject({ bg: "#f6f8fa" })
  expect(checks.find(c => c.element === "cell flow")).toMatchObject({ bg: "#ffffff" })
})

test("draw.io: unset font, unset fill, unset edge stroke, and text on the bare page fail", () => {
  const problems = failing(checkFile(fixture("fail.drawio"))).map(c => `${c.element} ${c.bg ?? ""}`.trim())
  expect(problems).toEqual([
    "cell nofont #ddf4ff",
    "cell nofill default",
    "cell note text on canvas #0d1117",
    "cell flow line on canvas #ffffff",
    "cell flow line on canvas #0d1117",
    "cell flow text on canvas #0d1117",
  ])
})

test("draw.io: compressed pages are inflated and checked", () => {
  const xml = readFileSync(fixture("fail.drawio"), "utf8")
  const model = /<mxGraphModel[\s\S]*<\/mxGraphModel>/.exec(xml)?.[0]
  assert.ok(model)
  const packed = deflateRawSync(encodeURIComponent(model)).toString("base64")
  const compressed = `<mxfile><diagram id="a" name="a">${packed}</diagram></mxfile>`
  expect(failing(checkDrawio(compressed, "c")).length).toBe(6)
})

test("the CLI exits 0 on passing files and 1 with FAIL lines otherwise", () => {
  const run = (...args: string[]) => spawnSync("bun", [script, ...args], { encoding: "utf8" })
  const ok = run(fixture("pass.md"), fixture("pass.drawio"))
  expect(ok.status).toBe(0)
  const bad = run(fixture("fail.mmd"))
  expect(bad.status).toBe(1)
  expect(bad.stdout).toContain("FAIL")
  const json: unknown = JSON.parse(run("--json", fixture("pass.drawio")).stdout)
  assert.ok(json && typeof json === "object" && "text" in json)
  expect(json.text).toBe("4/4")
  expect(run().status).toBe(2)
})

test("an optional pair is checked only when its surface is set", () => {
  const flow = `${HEADER.replace('"textColor"', '"nodeTextColor": "#111111", "textColor"')}\nflowchart LR\n  a --> b`
  expect(failing(checkMermaid(flow, "x"))).toEqual([])
})

test("a malformed init directive is reported, not thrown", () => {
  const checks = checkMermaid('%%{init: {"theme": "base", }}%%\nflowchart LR\n  a --> b', "x")
  expect(failing(checks).find(c => c.element === "theme")?.problem).toContain("unreadable")
})
