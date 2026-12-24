#!/usr/bin/env bun
// Check that every relative link in tracked Markdown points at a tracked file or directory.
// Usage: bun scripts/check-markdown-links.ts [repo-root]
import { execFileSync } from "node:child_process"
import { lstatSync, readFileSync, realpathSync } from "node:fs"
import path from "node:path"
import type { Nodes } from "mdast"
import { parse } from "./ja-typography.ts"

export type LinkException = { file: string; link: string; reason: string }

// Only for skills vendored from upstream (skills-lock.json), whose files stay unchanged.
// Fix the link itself everywhere else. An entry that no longer matches a broken link fails.
export const EXCEPTIONS: readonly LinkException[] = [
  {
    file: "skills/cloudflare/SKILL.md",
    link: "../nextjs-on-cloudflare/SKILL.md",
    reason: "Vendored from cloudflare/skills; the linked sibling skill is not installed here.",
  },
  {
    file: "skills/cloudflare/SKILL.md",
    link: "../gateway-workers/SKILL.md",
    reason: "Vendored from cloudflare/skills; the linked sibling skill is not installed here.",
  },
  {
    file: "skills/cloudflare/SKILL.md",
    link: "../programmable-flow-protection/SKILL.md",
    reason: "Vendored from cloudflare/skills; the linked sibling skill is not installed here.",
  },
  {
    file: "skills/cloudflare/SKILL.md",
    link: "../workers-profiling/SKILL.md",
    reason: "Vendored from cloudflare/skills; the linked sibling skill is not installed here.",
  },
  {
    file: "skills/extract-taste/SKILL.md",
    link: "../create-canvas/SKILL.md",
    reason: "Vendored from ibelick/skills; the linked sibling skill is not installed here.",
  },
]

/** Relative link, image and reference-definition targets. Code is never parsed as a link. */
export function relativeLinks(source: string) {
  const links: { link: string; line: number }[] = []
  function visit(node: Nodes) {
    if (node.type === "link" || node.type === "image" || node.type === "definition") {
      // Skip anchors, site-absolute paths, protocol-relative URLs and anything with a scheme.
      if (node.url && !/^(?:[#/]|[a-z][a-z\d+.-]*:)/i.test(node.url)) {
        links.push({ link: node.url, line: node.position?.start.line ?? 0 })
      }
    }
    if ("children" in node) for (const child of node.children) visit(child)
  }
  visit(parse(source))
  return links
}

function decode(link: string) {
  const target = link.replace(/[?#].*$/s, "")
  try {
    return decodeURIComponent(target)
  } catch {
    return target
  }
}

export function checkRepo(root: string, exceptions: readonly LinkException[] = EXCEPTIONS) {
  const realRoot = realpathSync(root)
  const files = execFileSync("git", ["-C", realRoot, "ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean)
  // Compare with tracked paths, so a machine-local file cannot hide a link that is broken elsewhere.
  const tracked = new Set([""])
  for (const file of files) {
    for (let entry = file; entry !== "."; entry = path.posix.dirname(entry)) tracked.add(entry)
  }
  function resolves(file: string, link: string) {
    try {
      const target = realpathSync(path.resolve(realRoot, path.dirname(file), decode(link)))
      return tracked.has(path.relative(realRoot, target).replaceAll(path.sep, "/"))
    } catch {
      return false
    }
  }

  const errors: string[] = []
  const unused = new Set(exceptions)
  for (const file of files) {
    if (!/\.(?:md|markdown)$/i.test(file)) continue
    // A symlink's target is checked under its own path.
    if (!lstatSync(path.join(realRoot, file), { throwIfNoEntry: false })?.isFile()) continue
    for (const { link, line } of relativeLinks(readFileSync(path.join(realRoot, file), "utf8"))) {
      if (resolves(file, link)) continue
      const exception = exceptions.find(entry => entry.file === file && entry.link === link)
      if (exception) unused.delete(exception)
      else errors.push(`${file}:${line}: broken relative link: ${link}`)
    }
  }
  for (const { file, link } of unused) errors.push(`${file}: exception is no longer needed: ${link}`)
  return errors
}

if (import.meta.main) {
  const errors = checkRepo(path.resolve(process.argv[2] ?? path.join(import.meta.dirname, "..")))
  for (const error of errors) console.error(`FAIL: ${error}`)
  if (errors.length > 0) process.exit(1)
  console.log("ok: relative links in tracked Markdown")
}
