import { expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const path = new URL("../scripts/wait-ci.ts", import.meta.url).pathname
const url = "https://github.com/owner/repo/pull/42"

function run(bucket: string, args: string[] = [], { connector = "connected", prUrl = url } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "wait-ci-"))
  try {
    const bin = join(dir, "bin")
    const log = join(dir, "calls")
    mkdirSync(bin)
    const stub = join(bin, "stub")
    writeFileSync(
      stub,
      `#!${process.execPath}
import { appendFileSync } from "node:fs"
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n")
if (args[1] === "view") {
  console.log(JSON.stringify({ url: ${JSON.stringify(prUrl)}, headRefOid: "a".repeat(40), state: "OPEN" }))
} else if (args[1] === "checks") {
  ${bucket === "none" ? "console.error(\"no checks reported on the 'topic' branch\"); process.exit(1)" : ""}
  console.log(JSON.stringify([{ name: "build", bucket: "${bucket}", link: ${JSON.stringify(prUrl + "/checks")} }]))
} else {
  ${connector === "connected" ? 'console.log("Wait created")' : 'console.error("Repository is not connected"); process.exit(1)'}
}
`,
    )
    chmodSync(stub, 0o755)
    symlinkSync(stub, join(bin, "gh"))
    if (connector !== "missing") symlinkSync(stub, join(bin, "orca"))
    const result = Bun.spawnSync([process.execPath, path, ...args], {
      cwd: dir,
      env: { ...process.env, PATH: bin },
    })
    expect(result.exitCode).toBe(0)
    return {
      calls: readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map(line => JSON.parse(line) as string[]),
      output: result.stdout.toString(),
      error: result.stderr.toString(),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("reads the selected PR and its checks once, then registers one Orca PR watch", () => {
  const { calls, output } = run("pending", ["--pr", "42", "--bot", "coordinator", "--dispatch", "ctx_123"])
  expect(calls.map(args => args.slice(0, 2))).toEqual([
    ["pr", "view"],
    ["pr", "checks"],
    ["automations", "watch-pr"],
  ])
  expect(calls[0][2]).toBe("42")
  expect(calls[2][2]).toBe(url)
  expect(calls[2]).not.toContain("--results-to")
  expect(calls[2]).not.toContain("--runs-in")
  expect(calls[2].at(-1)).toContain("dispatch:ctx_123")
  expect(calls[2].at(-1)).toContain("Who can ask")
  expect(output).toContain("pending\tbuild")
  expect(output).toContain("PR wake-up registered")
})

test("reports a pending worker handoff without a bot", () => {
  const { calls, output } = run("pending")
  expect(calls).toHaveLength(2)
  expect(output).toContain("worker_done")
})

test("reports the fallback when the connector cannot register the wait", () => {
  const { calls, output, error } = run("pending", ["--bot", "coordinator"], { connector: "disconnected" })
  expect(calls).toHaveLength(3)
  expect(error).toContain("Repository is not connected")
  expect(output).toContain("run_in_background: true")
  expect(output).toContain("orca bot connectors --offer github")
  expect(output).not.toContain("PR wake-up registered")
})

test("reports the fallback when Orca cannot launch", () => {
  const { calls, output, error } = run("pending", ["--bot", "coordinator"], { connector: "missing" })
  expect(calls).toHaveLength(2)
  expect(error).toContain("orca")
  expect(output).toContain("run_in_background: true")
  expect(output).not.toContain("PR wake-up registered")
})

test("reports a non-public GitHub host without substituting github.com", () => {
  const prUrl = "https://github.example.test/owner/repo/pull/42"
  const { calls, output } = run("pending", ["--bot", "coordinator"], { prUrl, connector: "disconnected" })
  expect(calls[1][2]).toBe(prUrl)
  expect(calls[2][2]).toBe(prUrl)
  expect(output).toContain(`gh pr checks ${prUrl} --watch`)
})

test("an empty snapshot can wait on PR activity and the watch deadline", () => {
  const { calls, output } = run("none", ["--bot", "coordinator"])
  expect(calls[2].slice(0, 3)).toEqual(["automations", "watch-pr", url])
  expect(output).toContain("No CI checks reported yet.")
  expect(output).toContain("PR wake-up registered")
})

test("a cancelled check points to the cancellation and the run status", () => {
  const { calls, output } = run("cancel", ["--bot", "coordinator"])
  expect(calls).toHaveLength(2)
  expect(output).toContain("gh run view <run-id>")
  expect(output).not.toContain("--log-failed")
})

test.each(["pass", "fail"])("skips automation for completed checks (%s)", bucket => {
  const { calls, output } = run(bucket, ["--bot", "coordinator"])
  expect(calls).toHaveLength(2)
  expect(output).toContain(`${bucket}\tbuild`)
})
