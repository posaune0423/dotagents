import { expect, test } from "bun:test"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

test("an interrupted atomic write removes the partially written file and preserves its target", () => {
  const home = mkdtempSync(join(import.meta.dir, ".atomic-"))
  try {
    const target = join(home, "state.json")
    writeFileSync(target, "previous")
    const script = [
      "import { atomicWrite } from '../scripts/state.ts'",
      "try { atomicWrite(process.argv[1], 'a'.repeat(8192)) }",
      "catch (error) { console.log(error.code); process.exit(2) }",
    ].join("\n")
    const child = Bun.spawnSync(
      ["bash", "-c", 'trap "" XFSZ; ulimit -f 2; exec "$@"', "write-fixture", process.execPath, "-e", script, target],
      { cwd: import.meta.dir },
    )
    expect(child.exitCode).toBe(2)
    expect(child.stdout.toString().trim()).toBe("EFBIG")
    expect(readFileSync(target, "utf8")).toBe("previous")
    expect(readdirSync(home)).toEqual(["state.json"])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
