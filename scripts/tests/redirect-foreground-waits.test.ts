import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const hook = new URL("../../claude/hooks/redirect-foreground-waits.ts", import.meta.url).pathname

function output(
  host: string,
  command: string,
  { background = false, permissionMode = "default", env = process.env } = {},
) {
  const result = Bun.spawnSync([process.execPath, hook, host], {
    env,
    stdin: Buffer.from(
      JSON.stringify({
        permission_mode: permissionMode,
        tool_input: { command, description: "CI", run_in_background: background },
      }),
    ),
  })
  expect(result.exitCode).toBe(0)
  const stdout = result.stdout.toString()
  return stdout ? (JSON.parse(stdout) as { hookSpecificOutput: Record<string, unknown> }).hookSpecificOutput : undefined
}

function withGh(verify: (env: NodeJS.ProcessEnv, gh: string) => void, trusted = true) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "redirect-waits-")))
  try {
    const bin = join(home, trusted ? ".local/share/mise/shims" : "worktree/bin")
    mkdirSync(bin, { recursive: true })
    const gh = join(bin, "gh")
    writeFileSync(gh, "#!/bin/sh\nexit 1\n", { mode: 0o755 })
    verify({ ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` }, gh)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

for (const host of ["claude", "codex"]) {
  test(`${host} rewrites a standalone PR watch and supplies next steps`, () => {
    withGh(env => {
      const result = output(host, "gh pr checks 42 --watch --interval 25 --required", { env })
      expect(result?.updatedInput).toEqual({
        command: "gh pr checks 42 --required",
        description: "CI",
        run_in_background: false,
      })
      expect(result?.additionalContext).toContain("wait-ci.ts")
      expect(result?.permissionDecision).toBe(host === "codex" ? "allow" : undefined)
    })
  })
}

test("rewrites a standalone run watch with an explicit run ID", () => {
  withGh(env => {
    expect(output("claude", "gh run watch 123 --repo owner/repo --exit-status", { env })?.updatedInput).toMatchObject({
      command: "gh run view 123 --repo owner/repo --exit-status",
    })
  })
})

test("leaves a worktree PATH executable and an explicit gh path to normal permission handling", () => {
  withGh(env => {
    for (const command of ["gh pr checks --watch", "/tmp/gh pr checks --watch"]) {
      const result = output("codex", command, { env })
      expect(result?.additionalContext).toContain("wait-ci.ts")
      expect(result?.updatedInput).toBeUndefined()
      expect(result?.permissionDecision).toBeUndefined()
    }
  }, false)
  withGh((env, gh) => {
    expect(output("codex", `'${gh}' pr checks --watch`, { env })?.updatedInput).toBeUndefined()
  })
})

test.each(["auto", "plan", "unknown"])("Claude %s mode gives guidance without rewriting", permissionMode => {
  withGh(env => {
    const result = output("claude", "gh pr checks --watch", { env, permissionMode })
    expect(result?.additionalContext).toContain("wait-ci.ts")
    expect(result?.updatedInput).toBeUndefined()
    expect(result?.permissionDecision).toBeUndefined()
  })
})

test.each([
  "gh pr checks --watch && git push",
  "gh run watch",
  "gh pr checks --watch > checks.log",
  "timeout 580 gh pr checks 42 --watch --interval 30",
  "cd repo && timeout 580 gh pr checks 42 --watch >/dev/null 2>&1; gh pr checks 42",
  "while sleep 5; do gh pr checks; done",
  "for run in 1 2 3; do sleep 60; done",
  "for i in $(seq 1 40); do gh pr checks 42 | grep -q pending || break; sleep 15; done",
  "until curl -fsS http://localhost:3000; do sleep 1; done",
  "bash -c 'while :; do sleep 5; done'",
  "find / -name needle",
  "bfs -L /tmp / -name needle",
])("adds guidance without rewriting %s", command => {
  const result = output("codex", command)
  expect(result?.additionalContext).toBeString()
  expect(result?.updatedInput).toBeUndefined()
  expect(result?.permissionDecision).toBeUndefined()
})

test.each([
  "git commit -m 'gh pr checks --watch; while sleep 1; do bfs /; done'",
  "git commit -m \"$(cat <<'EOF'\ngh run watch\nEOF\n)\"",
  "cat <<EOF\ngh run watch\nwhile sleep 1; do find /; done\nEOF",
  "rg 'gh run watch|find /|while sleep 1' scripts/",
  "gh pr checks --jq '--watch'",
  "gh pr checks -- --watch",
  "find . -path /",
  "bfs /tmp -name /",
  "for try in {1..10}; do curl -fsS http://localhost:3000/health && break; sleep 0.5; done",
  "for i in $(seq 1 30); do curl -s http://127.0.0.1:9233/json/version && break; sleep 1; done",
  "for i in $(seq 20); do grep -q ready server.log && break; sleep 0.5; done",
  "for i in 1 2 3 4 5; do pgrep -f app && break; /bin/sleep 1; done",
  "timeout 4s bash -c 'until curl -fsS http://127.0.0.1; do sleep 1; done'",
  "gh pr checks --watch &&",
])("leaves %s untouched", command => {
  expect(output("claude", command)).toBeUndefined()
})

test("defers to Claude's tracked background task", () => {
  expect(output("claude", "gh pr checks --watch", { background: true })).toBeUndefined()
  expect(output("claude", "find /", { background: true })?.additionalContext).toContain("project")
})
