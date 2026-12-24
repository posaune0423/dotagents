import { expect, test } from "bun:test"

const hook = new URL("../../claude/hooks/redirect-foreground-waits.ts", import.meta.url).pathname

function output(host: string, command: string, run_in_background = false) {
  const result = Bun.spawnSync([process.execPath, hook, host], {
    stdin: Buffer.from(JSON.stringify({ tool_input: { command, description: "CI", run_in_background } })),
  })
  expect(result.exitCode).toBe(0)
  const stdout = result.stdout.toString()
  return stdout ? (JSON.parse(stdout) as { hookSpecificOutput: Record<string, unknown> }).hookSpecificOutput : undefined
}

for (const host of ["claude", "codex"]) {
  test(`${host} rewrites a standalone PR watch and supplies next steps`, () => {
    const result = output(host, "gh pr checks 42 --watch --interval 25 --required")
    expect(result?.updatedInput).toEqual({
      command: "gh pr checks 42 --required",
      description: "CI",
      run_in_background: false,
    })
    expect(result?.additionalContext).toContain("wait-ci.ts")
    expect(result?.permissionDecision).toBe(host === "codex" ? "allow" : undefined)
  })
}

test("rewrites a standalone run watch with an explicit run ID", () => {
  expect(output("claude", "gh run watch 123 --repo owner/repo --exit-status")?.updatedInput).toMatchObject({
    command: "gh run view 123 --repo owner/repo",
  })
})

test.each([
  "gh pr checks --watch && git push",
  "gh run watch",
  "gh pr checks --watch > checks.log",
  "while sleep 5; do gh pr checks; done",
  "for run in 1 2 3; do sleep 60; done",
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
  "timeout 4s bash -c 'until curl -fsS http://127.0.0.1; do sleep 1; done'",
  "gh pr checks --watch &&",
])("leaves %s untouched", command => {
  expect(output("claude", command)).toBeUndefined()
})

test("defers to Claude's tracked background task", () => {
  expect(output("claude", "gh pr checks --watch", true)).toBeUndefined()
  expect(output("claude", "find /", true)?.additionalContext).toContain("project")
})
