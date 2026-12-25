import { expect, test } from "bun:test"
import { startOrder } from "../scripts/order.ts"
import type { JobClass } from "../scripts/state.ts"

const minute = 60_000

function job(id: string, submitted: number, timeout: number, resources: string[] = [], jobClass: JobClass = "light") {
  const spec = JSON.stringify({ class: jobClass, resources, timeoutMs: timeout * 1000 })
  return { id, submitted, priority: 0, spec }
}
const ids = (jobs: { id: string }[]) => jobs.map(({ id }) => id).join(" ")

test("short jobs go ahead of longer ones and keep their own order", () => {
  const waiting = [job("long", 0, 61), job("short1", 1, 60), job("long2", 2, 1200), job("short2", 3, 5)]
  expect(ids(startOrder(waiting, [], 10))).toBe("short1 short2 long long2")
})

test("jobs that share a resource keep their order", () => {
  const waiting = [job("long", 0, 600, ["port:1"]), job("same", 1, 60, ["port:1", "db"]), job("db", 2, 60, ["db"])]
  expect(ids(startOrder([...waiting, job("free", 3, 60)], [], 10))).toBe("free long same db")
})

test("a measurement does not count as short and one drain still serves the waiting measurements", () => {
  const waiting = [job("long", 0, 600), job("m1", 1, 30, [], "measurement"), job("m2", 2, 30, [], "measurement")]
  expect(ids(startOrder(waiting, [], 10))).toBe("long m1 m2")
  expect(ids(startOrder([...waiting, job("short", 3, 60)], ["m2"], 10))).toBe("m2 short long m1")
})

for (const jobClass of ["light", "measurement"] as const) {
  test(`an endless supply of short jobs stops passing a long ${jobClass} job after 20 minutes`, () => {
    // One slot, minute-long short jobs, and two new ones for every one that finishes.
    let waiting = [job("long", 0, 1200, [], jobClass)]
    let now = 0
    for (; ; now += minute) {
      waiting.push(job(`a${now}`, now, 60), job(`b${now}`, now, 60))
      const [next] = startOrder(waiting, [], now)
      if (next.id === "long") break
      waiting = waiting.filter(({ id }) => id !== next.id)
    }
    expect(now).toBe(20 * minute)
    expect(waiting.length).toBeGreaterThan(20)
  })
}
