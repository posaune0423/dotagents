import assert from "node:assert/strict"
import { expect, test } from "bun:test"
import { YAML } from "bun"
import { readFileSync } from "node:fs"
import path from "node:path"
import { checkRepo, frontmatterErrors } from "../check-frontmatter.ts"

const ROOT = path.resolve(import.meta.dirname, "../..")
const DESCRIPTION =
  "Posts a QA request to the team channel. Use when asked to request QA for an issue or a pull request."
const doc = (frontmatter: string) => `---\n${frontmatter}\n---\n\n# Body\n`
const errors = (frontmatter: string, expectedName: string | null = "demo") =>
  frontmatterErrors(doc(frontmatter), { expectedName })

test("a complete frontmatter passes", () => {
  expect(errors(`name: demo\ndescription: ${DESCRIPTION}`)).toEqual([])
})

test("an unquoted description cut by ' #' is reported", () => {
  const found = errors(`name: demo\ndescription: Posts to the #qa channel. ${DESCRIPTION}`)
  expect(found.join("\n")).toContain("comment")
})

test("a description that only reads short because of ' #' is still reported as cut", () => {
  const found = errors(`name: demo\ndescription: ${DESCRIPTION} #qa ${DESCRIPTION}`)
  expect(found).toHaveLength(1)
  expect(found[0]).toContain("comment")
})

test("quoted and block descriptions may contain ' #'", () => {
  expect(errors(`name: demo\ndescription: "Posts to the #qa channel. ${DESCRIPTION}"`)).toEqual([])
  expect(errors(`name: demo\ndescription: >\n  Posts to the #qa channel.\n  ${DESCRIPTION}`)).toEqual([])
})

test("a folded plain description passes", () => {
  expect(errors(`name: demo\ndescription: Posts a QA request\n  to the team channel. ${DESCRIPTION}`)).toEqual([])
})

test("a missing or mismatched name is reported", () => {
  expect(errors(`description: ${DESCRIPTION}`).join("\n")).toContain("name")
  expect(errors(`name: other\ndescription: ${DESCRIPTION}`).join("\n")).toContain('"demo"')
})

test("an agent only needs some name", () => {
  expect(errors(`name: other\ndescription: ${DESCRIPTION}`, null)).toEqual([])
})

test("a short, missing or non-string description is reported", () => {
  expect(errors("name: demo\ndescription: Posts a QA request.").join("\n")).toContain("80")
  expect(errors("name: demo").join("\n")).toContain("description")
  expect(errors("name: demo\ndescription: [a, b]").join("\n")).toContain("string")
})

test("invalid YAML and a missing frontmatter block are reported", () => {
  expect(errors('name: demo\ndescription: "unterminated')).toHaveLength(1)
  expect(frontmatterErrors("# Body\n", { expectedName: "demo" })).toHaveLength(1)
})

test("every skill and Claude agent in this repository has a usable frontmatter", () => {
  expect(checkRepo(ROOT)).toEqual([])
})

test.each([
  "bot-self-improve",
  "dotenvx",
  "extract-taste",
  "genmedia-image-artist",
  "grilling",
  "init-agent",
  "json-canvas",
  "obsidian-bases",
  "obsidian-cli",
  "obsidian-markdown",
  "shadcn",
  "xai-x-search",
  "you-might-not-need-an-effect",
])("%s stays available for manual invocation only", name => {
  const dir = path.join(ROOT, "skills", name)
  const markdown = readFileSync(path.join(dir, "SKILL.md"), "utf8")
  const frontmatter: unknown = YAML.parse(markdown.split(/^---\r?$/m)[1])
  assert.ok(frontmatter && typeof frontmatter === "object" && "disable-model-invocation" in frontmatter)
  expect(frontmatter["disable-model-invocation"]).toBe(true)
  expect(("user-invocable" in frontmatter ? frontmatter["user-invocable"] : undefined) ?? true).toBe(true)

  const codex: unknown = YAML.parse(readFileSync(path.join(dir, "agents/openai.yaml"), "utf8"))
  assert.ok(
    codex &&
      typeof codex === "object" &&
      "policy" in codex &&
      codex.policy &&
      typeof codex.policy === "object" &&
      "allow_implicit_invocation" in codex.policy,
  )
  expect(codex.policy.allow_implicit_invocation).toBe(false)
})
