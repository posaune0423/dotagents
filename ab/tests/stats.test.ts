import assert from "node:assert/strict"
import { test } from "node:test"
import { compare, fisherP, rankSumP, separated, summarize } from "../lib/stats.ts"

test("summarize ignores non-numbers and reports spread", () => {
  const s = summarize([1, 2, 3, null, undefined])
  assert.equal(s.n, 3)
  assert.equal(s.mean, 2)
  assert.equal(s.sd, 1)
  assert.deepEqual([s.min, s.max, s.median], [1, 3, 2])
})

test("separated only when the ranges do not overlap", () => {
  assert.equal(separated([1, 2, 3], [4, 5, 6]), true)
  assert.equal(separated([1, 2, 4], [4, 5, 6]), false)
  assert.equal(separated([], [1]), false)
})

test("rank-sum p for fully separated 3 vs 3 is 2/20", () => {
  assert.ok(Math.abs(Number(rankSumP([1, 2, 3], [4, 5, 6])) - 0.1) < 1e-9)
  assert.ok(Math.abs(Number(rankSumP([1, 2, 3, 4, 5], [6, 7, 8, 9, 10])) - 2 / 252) < 1e-9)
  assert.equal(rankSumP([1, 1, 1], [1, 1, 1]), 1)
})

test("fisher exact matches a known table", () => {
  assert.ok(Math.abs(fisherP(3, 3, 0, 3) - 0.1) < 1e-9)
  assert.ok(Math.abs(fisherP(2, 3, 2, 3) - 1) < 1e-9)
})

test("compare flags a gap only beyond run-to-run spread", () => {
  assert.equal(compare([10, 11, 12], [11, 12, 13]).exceeds, false)
  const c = compare([10, 11, 12], [20, 21, 22])
  assert.equal(c.exceeds, true)
  assert.equal(c.delta, 10)
  assert.equal(compare([1], [2]).exceeds, false)
})
