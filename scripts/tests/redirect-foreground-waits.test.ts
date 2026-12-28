import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const hook = new URL("../../claude/hooks/redirect-foreground-waits.ts", import.meta.url).pathname
const account = Bun.spawnSync(["id", "-un"]).stdout.toString().trim()
const otherAccount = `${account}-other`

function output(
  host: string,
  command: string,
  { background = false, permissionMode = "default", env = process.env, preload = "" } = {},
) {
  const result = Bun.spawnSync([process.execPath, ...(preload ? ["--preload", preload] : []), hook, host], {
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

function withGh(
  verify: (env: NodeJS.ProcessEnv, gh: string) => void,
  directory = ".local/share/mise/shims",
  stateHome = "",
) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "redirect-waits-")))
  try {
    const bin = join(home, directory)
    mkdirSync(bin, { recursive: true })
    const gh = join(bin, "gh")
    writeFileSync(gh, "#!/bin/sh\nexit 1\n", { mode: 0o755 })
    const shfmt = Bun.which("shfmt")
    if (!shfmt) throw new Error("shfmt is required")
    symlinkSync(shfmt, join(bin, "shfmt"))
    verify({ ...process.env, HOME: home, XDG_STATE_HOME: stateHome ? join(home, stateHome) : "", PATH: bin }, gh)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

function expectCodexRewrite(options: { env: NodeJS.ProcessEnv; preload?: string }) {
  const result = output("codex", "gh pr checks --watch", options)
  expect(result?.updatedInput).toMatchObject({ command: "gh pr checks" })
  expect(result?.permissionDecision).toBe("allow")
}

test.each([
  [".nix-profile/bin", ""],
  [".local/state/nix/profile/bin", ""],
  ["custom-state/nix/profile/bin", "custom-state"],
])("rewrites and allows Codex watches with gh in %s", (directory, stateHome) => {
  withGh(env => expectCodexRewrite({ env }), directory, stateHome)
})

function withMockGhLookup(directory: string, verify: (env: NodeJS.ProcessEnv, preload: string) => void) {
  withGh(env => {
    const preload = join(env.HOME!, "system-gh.ts")
    const gh = JSON.stringify(join(directory, "gh"))
    writeFileSync(preload, `const which = Bun.which; Bun.which = name => name === "gh" ? ${gh} : which(name)`)
    verify({ ...env, USER: otherAccount }, preload)
  })
}

test.each([
  ["system", "/run/current-system/sw/bin"],
  ["per-user system", join("/etc/profiles/per-user", account, "bin")],
  ["default nix-env", "/nix/var/nix/profiles/default/bin"],
])("rewrites and allows Codex watches with gh in the %s profile", (_profile, directory) => {
  withMockGhLookup(directory, (env, preload) => expectCodexRewrite({ env, preload }))
})

test("leaves another user's system profile to normal permission handling", () => {
  withMockGhLookup(join("/etc/profiles/per-user", otherAccount, "bin"), (env, preload) => {
    const result = output("codex", "gh pr checks --watch", { env, preload })
    expect(result?.additionalContext).toContain("wait-ci.ts")
    expect(result?.updatedInput).toBeUndefined()
    expect(result?.permissionDecision).toBeUndefined()
  })
})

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

test.each(["worktree/bin", "tmp/example/bin", ".nix-profile/bin/project/bin"])(
  "leaves gh in %s to normal permission handling",
  directory => {
    withGh(env => {
      const result = output("codex", "gh pr checks --watch", { env })
      expect(result?.additionalContext).toContain("wait-ci.ts")
      expect(result?.updatedInput).toBeUndefined()
      expect(result?.permissionDecision).toBeUndefined()
    }, directory)
  },
)

test("leaves an explicit gh path to normal permission handling", () => {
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
