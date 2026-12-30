import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const hook = new URL("../../claude/hooks/redirect-foreground-waits.ts", import.meta.url).pathname
const account = "fixture-user"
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
  verify: (options: { env: NodeJS.ProcessEnv; preload: string }, gh: string) => void,
  { directory = "account-home/.local/share/mise/shims", stateHome = "", fakeHome = false, ghDirectory = "" } = {},
) {
  const fixture = realpathSync(mkdtempSync(join(tmpdir(), "redirect-waits-")))
  try {
    const home = join(fixture, "account-home")
    const bin = join(fixture, directory)
    mkdirSync(bin, { recursive: true })
    const gh = join(bin, "gh")
    writeFileSync(gh, "#!/bin/sh\nexit 1\n", { mode: 0o755 })
    const shfmt = Bun.which("shfmt")
    if (!shfmt) throw new Error("shfmt is required")
    symlinkSync(shfmt, join(bin, "shfmt"))

    const preload = join(fixture, "account-lookup.ts")
    const mockGh = JSON.stringify(ghDirectory ? join(ghDirectory, "gh") : "")
    const uid = process.geteuid?.()
    const getent = `${account}:x:${uid}:1000::${home}:/bin/sh\n`
    const dscacheutil = `name: ${account}\nuid: ${uid}\ndir: ${home}\n\n`
    writeFileSync(
      preload,
      `const which = Bun.which
       const gh = ${mockGh}
       const getentPath = "/usr/bin/getent"
       const getentPaths = new Set([getentPath, "/run/current-system/sw/bin/getent"])
       Bun.which = name => {
         if (getentPaths.has(name)) return getentPath
         if (name === "gh" && gh) return gh
         return which(name)
       }
       const spawnSync = Bun.spawnSync
       Bun.spawnSync = (cmd, options) => {
         if (getentPaths.has(cmd[0])) return { success: true, stdout: Buffer.from(${JSON.stringify(getent)}) }
         if (cmd[0] === "/usr/bin/dscacheutil") return { success: true, stdout: Buffer.from(${JSON.stringify(dscacheutil)}) }
         return spawnSync(cmd, options)
       }`,
    )
    verify(
      {
        env: {
          ...process.env,
          HOME: fakeHome ? join(fixture, "project", "fake-home") : home,
          XDG_STATE_HOME: stateHome ? join(fixture, stateHome) : "",
          USER: otherAccount,
          PATH: bin,
        },
        preload,
      },
      gh,
    )
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
}

function expectCodexRewrite(options: { env: NodeJS.ProcessEnv; preload?: string }) {
  const result = output("codex", "gh pr checks --watch", options)
  expect(result?.updatedInput).toMatchObject({ command: "gh pr checks" })
  expect(result?.permissionDecision).toBe("allow")
}

test.each([".nix-profile/bin", ".local/state/nix/profile/bin"])(
  "rewrites with gh in the OS account's %s",
  directory => {
    withGh(expectCodexRewrite, { directory: join("account-home", directory) })
  },
)

function expectNormalPermission(options: { env: NodeJS.ProcessEnv; preload: string }) {
  const result = output("codex", "gh pr checks --watch", options)
  expect(result?.additionalContext).toContain("wait-ci.ts")
  expect(result?.updatedInput).toBeUndefined()
  expect(result?.permissionDecision).toBeUndefined()
}

test("ignores an XDG_STATE_HOME profile in the project at the front of PATH", () => {
  withGh(expectNormalPermission, { directory: "project/state/nix/profile/bin", stateHome: "project/state" })
})

test("ignores nix-profile bin below a spoofed HOME", () => {
  withGh(expectNormalPermission, { directory: "project/fake-home/.nix-profile/bin", fakeHome: true })
})

test("still rewrites with the OS account's default Nix state profile when HOME and XDG_STATE_HOME differ", () => {
  withGh(expectCodexRewrite, {
    directory: "account-home/.local/state/nix/profile/bin",
    stateHome: "project/state",
    fakeHome: true,
  })
})

test.each([
  ["system", "/run/current-system/sw/bin"],
  ["per-user system", join("/etc/profiles/per-user", account, "bin")],
  ["default nix-env", "/nix/var/nix/profiles/default/bin"],
])("rewrites and allows Codex watches with gh in the %s profile", (_profile, directory) => {
  withGh(expectCodexRewrite, { ghDirectory: directory })
})

test("leaves another user's system profile to normal permission handling", () => {
  withGh(expectNormalPermission, { ghDirectory: join("/etc/profiles/per-user", otherAccount, "bin") })
})

for (const host of ["claude", "codex"]) {
  test(`${host} rewrites a standalone PR watch and supplies next steps`, () => {
    withGh(options => {
      const result = output(host, "gh pr checks 42 --watch --interval 25 --required", options)
      expect(result?.updatedInput).toEqual({
        command: "gh pr checks 42 --required",
        description: "CI",
        run_in_background: false,
      })
      expect(result?.additionalContext).toContain("wait-ci.ts")
      expect(result?.permissionDecision).toBe(host === "codex" ? "allow" : undefined)
    })
  })

  test.each([
    ["gh run watch 42 --compact=true", "gh run view 42"],
    ["gh run watch 42 --exit-status=true", "gh run view 42 --exit-status=true"],
    ["gh pr checks 42 --watch --fail-fast=true", "gh pr checks 42"],
    ["gh pr checks 42 --watch --required=true", "gh pr checks 42 --required=true"],
    ["gh pr checks 42 --watch=1 --interval=25 --required=true", "gh pr checks 42 --required=true"],
    ["gh pr checks 42 --watch=true -i 25 --required=false", "gh pr checks 42 --required=false"],
    ["gh pr checks 42 --watch=true -i=0", "gh pr checks 42"],
    ["gh pr checks 42 --watch=true --interval +25", "gh pr checks 42"],
    ["gh pr checks 42 --watch=true --interval=010", "gh pr checks 42"],
    ["gh pr checks 42 --watch=true --interval=0x19 --required=true", "gh pr checks 42 --required=true"],
    ["gh pr checks 42 --watch=true --interval=1_000", "gh pr checks 42"],
    ["gh pr checks 42 --watch=true -i25 --required=false", "gh pr checks 42 --required=false"],
    ["gh pr checks 42 --watch=true --interval=9223372037 --interval=25", "gh pr checks 42"],
    ["gh pr checks 42 --watch=true --interval=2147483647", "gh pr checks 42"],
    ["gh pr checks 42 --watch=true --interval=2147483648", "gh pr checks 42"],
    ["gh pr checks 42 --watch=true --interval=-2147483649", "gh pr checks 42"],
    ["gh pr checks 42 --watch=true --interval=9223372036", "gh pr checks 42"],
    ["gh run watch 42 --compact=true --interval=2147483648 --exit-status=true", "gh run view 42 --exit-status=true"],
    [
      "gh run watch 42 --compact=false --exit-status --exit-status=false",
      "gh run view 42 --exit-status --exit-status=false",
    ],
    ["gh run watch 42 --exit-status=false --exit-status", "gh run view 42 --exit-status=false --exit-status"],
    ["gh pr checks 42 --watch=false --watch=true --fail-fast --fail-fast=false", "gh pr checks 42"],
    ["gh pr checks 42 --watch=true --required --required=false", "gh pr checks 42 --required --required=false"],
    ["gh pr checks 42 --watch=true --required=false --required", "gh pr checks 42 --required=false --required"],
    ["gh pr checks 42 --watch=0 --watch=True --fail-fast=F", "gh pr checks 42"],
    ["gh pr checks 42 --watch=true -- --required=false", "gh pr checks 42 -- --required=false"],
  ])(`${host} rewrites %s`, (command, expected) => {
    withGh(options => {
      const result = output(host, command, options)
      expect(result?.additionalContext).toContain("wait-ci.ts")
      expect(result?.updatedInput).toMatchObject({ command: expected })
      expect(result?.permissionDecision).toBe(host === "codex" ? "allow" : undefined)
    })
  })

  test.each([
    ["gh run watch 42 --compact=true && git status", true],
    ["gh run watch 42 --exit-status=true --exit-status=maybe", true],
    ["gh run watch 42 --compact=", true],
    ["gh run watch 42 --compact=true --interval=09", true],
    ["gh run watch 42 --compact=true --interval=9223372036854775808", true],
    ["gh run watch 42 --compact=true --interval=9223372037", true],
    ["gh pr checks 42 --watch=true --watch=false", false],
    ["gh pr checks 42 --watch=true --watch=false --interval=abc", false],
    ["gh pr checks 42 --watch --watch=0", false],
    ["gh pr checks 42 --watch=1 --interval", true],
    ["gh pr checks 42 --watch=1 --interval --required=maybe", true],
    ["gh pr checks 42 --watch=true -i --required=true", true],
    ["gh pr checks 42 --watch=true --interval 1.5", true],
    ["gh pr checks 42 --watch=1 --interval=abc", true],
    ["gh pr checks 42 --watch=true -i=", true],
    ["gh pr checks 42 --watch=true --interval=09", true],
    ["gh pr checks 42 --watch=true --interval=9223372037", true],
    ["gh pr checks 42 --watch=true --interval=25 --interval=9223372037", true],
    ["gh pr checks 42 --watch=true --interval=9223372036854775808 --interval=25", true],
    ["gh pr checks 42 --watch=true --json name", true],
    ["gh pr checks 42 --watch=true --json=name", true],
    ["gh pr checks 42 --watch=true --json name --watch=false", false],
    ['gh pr checks 42 --watch=true --interval "$seconds"', true],
    ["gh pr checks 42 --watch=true --watch=true=false", true],
    ["gh pr checks 42 --watch=true --required=", true],
    ["gh pr checks 42 --watch=true --fail-fast=maybe", true],
    ['gh pr checks 42 --watch=true --fail-fast="$value"', true],
    ["gh pr checks 42 --jq '--watch=true'", false],
    ["gh pr checks -- --watch=true", false],
    ["gh pr checks 42 --watching=true", false],
    ["gh run view 42 --exit-status=true", false],
  ])(`${host} leaves %s unchanged`, (command, hinted) => {
    withGh(options => {
      const result = output(host, command, options)
      expect(result?.updatedInput).toBeUndefined()
      expect(result?.permissionDecision).toBeUndefined()
      if (hinted) expect(result?.additionalContext).toContain("wait-ci.ts")
      else expect(result).toBeUndefined()
    })
  })
}

test("rewrites a standalone run watch with an explicit run ID", () => {
  withGh(options => {
    expect(output("claude", "gh run watch 123 --repo owner/repo --exit-status", options)?.updatedInput).toMatchObject({
      command: "gh run view 123 --repo owner/repo --exit-status",
    })
  })
})

test.each(["worktree/bin", "tmp/example/bin", ".nix-profile/bin/project/bin"])(
  "leaves gh in %s to normal permission handling",
  directory => {
    withGh(expectNormalPermission, { directory: join("account-home", directory) })
  },
)

test("leaves an explicit gh path to normal permission handling", () => {
  withGh((options, gh) => {
    expect(output("codex", `'${gh}' pr checks --watch`, options)?.updatedInput).toBeUndefined()
  })
})

test.each(["auto", "plan", "unknown"])("Claude %s mode gives guidance without rewriting", permissionMode => {
  withGh(options => {
    const result = output("claude", "gh pr checks --watch", { ...options, permissionMode })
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
