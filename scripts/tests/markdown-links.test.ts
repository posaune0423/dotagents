import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { checkRepo, EXCEPTIONS, relativeLinks } from "../check-markdown-links.ts"

const ROOT = path.resolve(import.meta.dirname, "../..")
const fixtures: string[] = []

afterEach(() => {
  for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function repo(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), "markdown-links-"))
  fixtures.push(root)
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  execFileSync("git", ["init", "-q", root])
  execFileSync("git", ["-C", root, "add", "."])
  return root
}

const targets = (source: string) => relativeLinks(source).map(({ link }) => link)

test("links, images and reference definitions are collected with their line", () => {
  expect(relativeLinks("[a](a.md)\n\n![b](b.png)\n\n[c][ref]\n\n[ref]: <c d.md>\n")).toEqual([
    { link: "a.md", line: 1 },
    { link: "b.png", line: 3 },
    { link: "c d.md", line: 7 },
  ])
})

test("code, URLs and anchors are ignored", () => {
  expect(
    targets("```md\n[a](a.md)\n```\n\n~~~\n[b](b.md)\n~~~\n\n    [c](c.md)\n\n`[d](d.md)` ``[e](`e.md)``\n"),
  ).toEqual([])
  expect(
    targets(
      "[a](https://example.com/a.md) [b](mailto:a@example.com) [c](//example.com) [d](#top) <https://example.com>\n",
    ),
  ).toEqual([])
})

test("files, directories, anchors, encoded names and symlinks resolve", () => {
  const root = repo({
    "docs/a b.md": "# A\n",
    "docs/index.md": "[a](a%20b.md#a) [b](<a b.md>) [root](..) [dir](./) [link](../linked/index.md)\n",
  })
  symlinkSync("docs", path.join(root, "linked"))
  execFileSync("git", ["-C", root, "add", "."])
  expect(checkRepo(root, [])).toEqual([])
})

test("missing, untracked and outside targets are reported", () => {
  const root = repo({ "docs/index.md": "[a](missing.md)\n\n[b](local.md)\n\n[c](../..)\n" })
  writeFileSync(path.join(root, "docs/local.md"), "# Local\n")
  expect(checkRepo(root, [])).toEqual([
    "docs/index.md:1: broken relative link: missing.md",
    "docs/index.md:3: broken relative link: local.md",
    "docs/index.md:5: broken relative link: ../..",
  ])
})

test("an exception covers only its exact link and fails once it is stale", () => {
  const root = repo({ "a.md": "[x](x.md) [y](y.md)\n" })
  const exception = (link: string) => ({ file: "a.md", link, reason: "test" })
  expect(checkRepo(root, [exception("x.md")])).toEqual(["a.md:1: broken relative link: y.md"])
  expect(checkRepo(root, [exception("x.md"), exception("y.md"), exception("z.md")])).toEqual([
    "a.md: exception is no longer needed: z.md",
  ])
})

test("exceptions are limited to vendored skills", () => {
  const { skills } = JSON.parse(readFileSync(path.join(ROOT, "skills-lock.json"), "utf8"))
  for (const { file, reason } of EXCEPTIONS) {
    const [directory, skill] = file.split("/")
    expect(directory).toBe("skills")
    expect(Object.keys(skills)).toContain(skill)
    expect(reason).not.toBe("")
  }
})

test("every relative link in this repository's tracked Markdown resolves", () => {
  expect(checkRepo(ROOT)).toEqual([])
})
