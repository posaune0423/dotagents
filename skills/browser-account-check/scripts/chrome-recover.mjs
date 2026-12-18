// Existing Claude settings register this path with Node. Forward hook stdin to Bun.
import { spawnSync } from "node:child_process"
import process from "node:process"
import { fileURLToPath, URL } from "node:url"

const script = fileURLToPath(new URL("./chrome-recover.ts", import.meta.url))
const result = spawnSync("bun", [script, ...process.argv.slice(2)], { stdio: "inherit" })
if (result.error) console.error(result.error.message)
process.exitCode = result.status ?? 1
