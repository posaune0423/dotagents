import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { geminiJudgeCall, parseGeminiJudge, runProcess } from "../lib/agents.ts"
import { judgeNames, sameJudge } from "../lib/judge.ts"

test("gemini judge: a prompt of any size goes in on stdin, and the schema is enforced", () => {
  const prompt = "grade\n".repeat(50_000)
  const { args, stdin } = geminiJudgeCall({ prompt, schema: { type: "object" }, model: "m" })
  assert.ok(args.every(a => a.length < 1000))
  assert.deepEqual(JSON.parse(stdin), { event: "user", message: { content: prompt } })
  assert.equal(stdin.trimEnd().includes("\n"), false)
  assert.deepEqual(args.slice(-2), ["--model", "m"])
  assert.equal(args[args.indexOf("--json-schema") + 1], '{"type":"object"}')
  assert.ok(!args.includes("--dangerously-skip-permissions"))
})

test("gemini judge: reads the structured output and rejects a reply without one", () => {
  const answer = { attempts: [{ label: "K01", scores: [4], note: "n" }], observations: "o" }
  const stream = (result: object) => `{"event":"init"}\n${JSON.stringify({ event: "result", result })}\n`
  assert.deepEqual(parseGeminiJudge(stream({ status: "SUCCESS", structured_output: answer })), answer)
  assert.throws(() => parseGeminiJudge(stream({ status: "ERROR", error: "quota" })), /quota/)
})

test("a child that closes stdin early ends the call instead of crashing the run", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p-"))
  const result = await runProcess("/bin/sh", ["-c", "exec 0<&-; exit 3"], {
    cwd: dir,
    env: process.env,
    stdoutFile: path.join(dir, "out"),
    stderrFile: path.join(dir, "err"),
    timeoutMs: 10_000,
    stdin: "x".repeat(5_000_000),
  })
  fs.rmSync(dir, { recursive: true, force: true })
  assert.equal(result.exitCode, 3)
})

test("saved scores are reused only when they come from the judge that was asked for", () => {
  const saved = { family: "codex", model: "default" }
  assert.equal(sameJudge(saved, {}), true)
  assert.equal(sameJudge(saved, { judge: "codex" }), true)
  assert.equal(sameJudge(saved, { judge: "gemini" }), false)
  assert.equal(sameJudge({ family: "gemini", model: "a" }, { judge: "gemini", "judge-model": "b" }), false)
  assert.deepEqual(judgeNames([saved, { family: "gemini", model: "a" }, saved]), ["codex (default)", "gemini (a)"])
})
