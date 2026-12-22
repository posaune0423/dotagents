import assert from "node:assert/strict"
import { test } from "node:test"
import { geminiJudgeCall, parseGeminiJudge } from "../lib/agents.ts"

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
