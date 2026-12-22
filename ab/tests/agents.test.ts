import assert from "node:assert/strict"
import { test } from "node:test"
import { geminiJudgeArgs, parseGeminiJudge } from "../lib/agents.ts"

test("gemini judge: the prompt is attached to its flag and the schema is enforced", () => {
  const args = geminiJudgeArgs({ prompt: "--grade these", schema: { type: "object" }, model: "m" })
  assert.equal(args[0], "--print=--grade these")
  assert.deepEqual(args.slice(-2), ["--model", "m"])
  assert.equal(args[args.indexOf("--json-schema") + 1], '{"type":"object"}')
  assert.ok(!args.includes("--dangerously-skip-permissions"))
})

test("gemini judge: reads the structured output and rejects a reply without one", () => {
  const answer = { attempts: [{ label: "K01", scores: [4], note: "n" }], observations: "o" }
  assert.deepEqual(parseGeminiJudge(JSON.stringify({ status: "SUCCESS", structured_output: answer })), answer)
  assert.throws(() => parseGeminiJudge(JSON.stringify({ status: "ERROR", response: "quota" })), /quota/)
})
