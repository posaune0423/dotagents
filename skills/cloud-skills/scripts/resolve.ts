import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import {
  discoveryPaths,
  git,
  install,
  installWorkspace,
  loadRelease,
  repository,
  shaPattern,
  slug,
  verifyNative,
  type Provider,
} from "./release.ts"

const remote = `https://github.com/${repository}.git`
const refPattern = /^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/

function publicGit(root: string, ...args: string[]) {
  return execFileSync("git", ["-C", root, "-c", "credential.helper=", ...args], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
    },
    timeout: 30_000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()
}

export function selectPublicCommit(list: string, ref: string) {
  const rows = list.split("\n").map(row => row.split("\t"))
  const matchSha = shaPattern.test(ref)
  const byName = rows.filter(
    ([, name]) => name && (name === ref || name === `refs/heads/${ref}` || name === `refs/tags/${ref}`),
  )
  const peel = ([oid, name]: string[]) => rows.find(([, candidate]) => candidate === `${name}^{}`)?.[0] ?? oid
  const candidates = matchSha ? rows.filter(([oid]) => oid === ref) : byName.length === 1 ? byName : []
  const commits = [...new Set(candidates.map(peel))]
  if (commits.length !== 1 || !shaPattern.test(commits[0])) {
    throw new Error("The requested ref must identify a single advertised public GitHub commit")
  }
  return commits[0]
}

const options = {
  provider: { type: "string" },
  repo: { type: "string" },
  ref: { type: "string" },
  bot: { type: "string" },
  json: { type: "boolean" },
  install: { type: "boolean" },
  "workspace-root": { type: "string" },
  "verify-native": { type: "boolean" },
  expect: { type: "string" },
} as const

function main() {
  const { values } = parseArgs({ options })
  const { provider, repo, ref, bot } = values
  const workspaceRoot = values["workspace-root"]
  if (
    (provider !== "codex" && provider !== "claude") ||
    repo !== repository ||
    !ref ||
    !refPattern.test(ref) ||
    !bot ||
    bot.length > 100 ||
    !slug.test(bot) ||
    !values.json ||
    (Boolean(values.install) || Boolean(values["verify-native"])) !== Boolean(values.expect) ||
    (values.install && values["verify-native"]) ||
    (workspaceRoot !== undefined && (!workspaceRoot || !values.install || provider !== "codex" || bot !== "public"))
  ) {
    throw new Error(
      `Usage: bun skills/cloud-skills/resolve.ts --provider codex|claude --repo ${repository} --ref REF --bot SLUG --json [--install [--workspace-root DIR] | --verify-native] [--expect REVISION]`,
    )
  }
  if (values.install || values["verify-native"]) {
    if (!shaPattern.test(ref)) throw new Error("Checkout verification requires an immutable Git commit SHA")
    checkCheckout(provider, ref, bot, values.expect!, Boolean(values["verify-native"]), workspaceRoot)
    return
  }
  const scratch = mkdtempSync(join(tmpdir(), "cloud-skills-source-"))
  try {
    const sha = selectPublicCommit(publicGit(scratch, "ls-remote", "--branches", "--tags", remote), ref)
    const source = findSource(scratch, sha)
    const release = loadRelease(source, sha, provider, bot)
    const { revision, skills } = release
    console.log(
      JSON.stringify({
        revision,
        skills,
        instructions: [
          `Verify that git rev-parse HEAD in the selected ${repository} checkout equals ${sha} before starting work.`,
          `Use only the preflight skill release ${revision}.`,
          `Check the provider's project skill list for entries under ${discoveryPaths[provider]}/.`,
          "Report any project skill missing from native discovery. Reading a repository file demonstrates file access only.",
        ].join(" "),
      }),
    )
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

function findSource(scratch: string, sha: string) {
  const localSource = resolve(import.meta.dir, "../../..")
  try {
    git(localSource, "cat-file", "-e", `${sha}^{commit}`)
    return localSource
  } catch {
    // The approved ref may have advanced beyond the Bot's local checkout.
    publicGit(scratch, "init", "--bare", "--quiet")
    publicGit(scratch, "fetch", "--quiet", "--depth=1", "--no-tags", remote, sha)
    return scratch
  }
}

function checkCheckout(
  provider: Provider,
  sha: string,
  bot: string,
  expected: string,
  nativeOnly: boolean,
  workspaceRoot?: string,
) {
  const root = git(process.cwd(), "rev-parse", "--show-toplevel").toString().trim()
  if (git(root, "rev-parse", "HEAD").toString().trim() !== sha)
    throw new Error("Checkout SHA does not match the release")
  const release = loadRelease(root, sha, provider, bot)
  if (release.revision !== expected) throw new Error("Release content does not match the expected revision")
  const missing = release.tools.filter(tool => !Bun.which(tool))
  if (missing.length) throw new Error(`Required CLI tools missing: ${missing.join(", ")}`)
  if (nativeOnly) {
    verifyNative(root, release)
    console.log(JSON.stringify({ revision: release.revision, skills: release.skills, status: "native-ready" }))
    return
  }
  const status = workspaceRoot === undefined ? install(root, release) : installWorkspace(root, workspaceRoot, release)
  console.log(JSON.stringify({ revision: release.revision, skills: release.skills, status }))
}

export function run() {
  try {
    main()
  } catch (error) {
    console.error((error as Error).message)
    process.exitCode = 1
  }
}
