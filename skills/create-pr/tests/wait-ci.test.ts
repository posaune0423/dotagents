import { expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const path = new URL("../scripts/wait-ci.ts", import.meta.url).pathname
const url = "https://github.com/owner/repo/pull/42"

function run(bucket: string, args: string[] = [], connected = true) {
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
  console.log(JSON.stringify({ url: "${url}", headRefOid: "a".repeat(40), state: "OPEN" }))
} else if (args[1] === "checks") {
  console.log(JSON.stringify([{ name: "build", bucket: "${bucket}", link: "${url}/checks" }]))
  process.exit(${bucket === "pending" ? 8 : bucket === "fail" ? 1 : 0})
} else {
  ${connected ? 'console.log("Wait created")' : 'console.error("Repository is not connected"); process.exit(1)'}
}
`,
    )
    chmodSync(stub, 0o755)
    symlinkSync(stub, join(bin, "gh"))
    symlinkSync(stub, join(bin, "orca"))
    const result = Bun.spawnSync([process.execPath, path, ...args], {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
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

test("reads the PR and its checks once, then registers one CI wake-up", () => {
  const { calls, output } = run("pending", ["--bot", "coordinator", "--dispatch", "ctx_123"])
  expect(calls.map(args => args.slice(0, 2))).toEqual([
    ["pr", "view"],
    ["pr", "checks"],
    ["automations", "create"],
  ])
  expect(calls[2]).toContain("--once")
  expect(calls[2]).toContain("github.ci_finished subject=owner/repo#42")
  expect(calls[2].at(-1)).toContain("dispatch:ctx_123")
  expect(output).toContain("pending\tbuild")
  expect(output).toContain("CI wake-up registered")
})

test("reports a pending worker handoff without a bot", () => {
  const { calls, output } = run("pending")
  expect(calls).toHaveLength(2)
  expect(output).toContain("worker_done")
})

test("reports the fallback when the connector cannot register the wait", () => {
  const { calls, output, error } = run("pending", ["--bot", "coordinator"], false)
  expect(calls).toHaveLength(3)
  expect(error).toContain("Repository is not connected")
  expect(output).toContain("run_in_background: true")
  expect(output).not.toContain("CI wake-up registered")
})

test.each(["pass", "fail"])("skips automation for completed checks (%s)", bucket => {
  const { calls, output } = run(bucket, ["--bot", "coordinator"])
  expect(calls).toHaveLength(2)
  expect(output).toContain(`${bucket}\tbuild`)
})
