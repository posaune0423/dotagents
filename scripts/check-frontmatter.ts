#!/usr/bin/env bun
// Check the YAML frontmatter of every skill and Claude agent this repository owns.
// The description decides whether a skill or agent is ever picked, so a value the
// parser reads differently from what was written silently disables it.
// Usage: bun scripts/check-frontmatter.ts [repo-root]
import { YAML } from "bun"
import { execFileSync } from "node:child_process"
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import path from "node:path"

const MIN_DESCRIPTION = 80

// Vendored from upstream (skills-lock.json) and kept identical to it. The upstream
// description is complete but shorter than the minimum, so only its length is exempt.
const SHORT_DESCRIPTION_ALLOWED = new Set(["skills/playwright-cli/SKILL.md"])

const squash = (text: string) => text.replace(/\s+/g, " ").trim()

// The raw text of a plain (unquoted, non-block) scalar, or null for any other style.
function plainScalarSource(frontmatter: string, key: string) {
  const lines = frontmatter.split(/\r?\n/)
  const start = lines.findIndex(line => line.startsWith(`${key}:`))
  if (start < 0) return null
  const source = [lines[start].slice(key.length + 1)]
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break
    source.push(line)
  }
  const text = squash(source.join("\n"))
  return /^["'|>]/.test(text) ? null : text
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function frontmatterErrors(
  text: string,
  {
    expectedName = null,
    minDescription = MIN_DESCRIPTION,
  }: { expectedName?: string | null; minDescription?: number } = {},
) {
  const block = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!block) return ["no YAML frontmatter block at the top of the file"]

  let data: unknown
  try {
    data = YAML.parse(block[1])
  } catch (error) {
    return [`frontmatter is not valid YAML: ${error instanceof Error ? error.message : String(error)}`]
  }
  if (!isMapping(data)) return ["frontmatter is not a YAML mapping"]

  const errors = []
  if (typeof data.name !== "string" || data.name === "") {
    errors.push("name is missing")
  } else if (expectedName !== null && data.name !== expectedName) {
    errors.push(`name is "${data.name}" but the directory is "${expectedName}"`)
  }

  const { description } = data
  if (typeof description !== "string") {
    errors.push(description === undefined ? "description is missing" : "description is not a string")
    return errors
  }
  const source = plainScalarSource(block[1], "description")
  if (source !== null && source !== squash(description)) {
    errors.push(
      `description is cut to ${description.length} characters ("${description}"): ` +
        "' #' starts a YAML comment in an unquoted value, so quote the description",
    )
  } else if (description.length < minDescription) {
    errors.push(`description is ${description.length} characters; at least ${minDescription} are required`)
  }
  return errors
}

// Tracked skills and agents, plus machine-local project skills (skills/<name> linked into
// skills/projects/). Skills that other tools install into skills/ are not ours to fix.
function targets(root: string) {
  const tracked = execFileSync(
    "git",
    ["-C", root, "ls-files", "skills/*/SKILL.md", "bots/skills/*/SKILL.md", "claude/agents/*.md"],
    {
      encoding: "utf8",
    },
  )
  const files = new Set(tracked.split("\n").filter(Boolean))
  const skills = path.join(root, "skills")
  const projects = path.join(realpathSync(skills), "projects") + path.sep
  for (const name of readdirSync(skills)) {
    const dir = path.join(skills, name)
    if (!lstatSync(dir).isSymbolicLink()) continue
    try {
      if (realpathSync(path.join(dir, "SKILL.md")).startsWith(projects)) files.add(`skills/${name}/SKILL.md`)
    } catch {
      // A dangling link has no SKILL.md to check.
    }
  }
  return [...files].sort()
}

export function checkRepo(root: string) {
  return targets(root).flatMap(file => {
    const isSkill = file.endsWith("/SKILL.md")
    const options = {
      expectedName: isSkill ? path.basename(path.dirname(file)) : null,
      minDescription: SHORT_DESCRIPTION_ALLOWED.has(file) ? 0 : MIN_DESCRIPTION,
    }
    return frontmatterErrors(readFileSync(path.join(root, file), "utf8"), options).map(error => `${file}: ${error}`)
  })
}

if (import.meta.main) {
  const root = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, ".."))
  const errors = checkRepo(root)
  for (const error of errors) console.error(`FAIL: ${error}`)
  if (errors.length > 0) process.exit(1)
  console.log("ok: skill and agent frontmatter")
}
