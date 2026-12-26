import { expect, test } from "bun:test"
import { startOrder } from "../scripts/order.ts"
import type { JobClass } from "../scripts/state.ts"

const minute = 60_000

function job(id: string, submitted: number, timeout: number, resources: string[] = [], jobClass: JobClass = "light") {
  const spec = JSON.stringify({ class: jobClass, resources, timeoutMs: timeout * 1000 })
  return { id, submitted, priority: 0, spec }
}
const measurement = (id: string, submitted: number) => job(id, submitted, 150, [], "measurement")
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

test("a job with a higher priority goes ahead of measurements that have waited less than 20 minutes", () => {
  // The measurements waited longer, so their score alone would keep them ahead of the urgent job.
  const waiting = [measurement("m1", 0), measurement("m2", minute), job("same", 2 * minute, 2100)]
  const urgent = { ...job("urgent", 5 * minute, 2100), priority: 2 }
  const urgent2 = { ...job("urgent2", 6 * minute, 2100), priority: 1 }
  const order = (now: number, batch: string[] = []) => ids(startOrder([...waiting, urgent, urgent2], batch, now))
  expect(order(10 * minute)).toBe("urgent urgent2 m1 m2 same")
  // The rest of a measurement batch is waiting too.
  expect(order(10 * minute, ["m1", "m2"])).toBe("urgent urgent2 m1 m2 same")
  // Once m1 has waited 20 minutes, it and everything ahead of it keep their place, but m2 can still be passed.
  expect(order(20 * minute)).toBe("m1 urgent urgent2 m2 same")
  expect(order(21 * minute)).toBe("m1 m2 same urgent urgent2")
})

test("an urgent job does not wait behind a job with the same resource that a measurement holds back", () => {
  const waiting = [measurement("m", 0), job("held", minute, 2100, ["port:1"])]
  const urgent = { ...job("urgent", 5 * minute, 2100, ["port:1"]), priority: 2 }
  expect(ids(startOrder([...waiting, urgent], [], 10 * minute))).toBe("urgent m held")
  // Without a measurement in the way, the earlier job keeps its turn.
  expect(ids(startOrder([waiting[1], urgent], [], 10 * minute))).toBe("held urgent")
})

test("a job does not pass a measurement of the same or a higher priority", () => {
  const waiting = [
    { ...measurement("m", 0), priority: 1 },
    { ...job("equal", 2 * minute, 2100), priority: 1 },
  ]
  expect(ids(startOrder([...waiting, job("lower", 2 * minute, 2100)], [], 3 * minute))).toBe("m equal lower")
})

test("an endless supply of urgent jobs stops passing a measurement after 20 minutes", () => {
  // One slot, urgent jobs of 45 minutes at most, and a new one every minute.
  let waiting = [measurement("m", 0)]
  let now = 0
  for (let free = 0; ; now += minute) {
    waiting.push({ ...job(`u${now}`, now, 2700), priority: 2 })
    if (now < free) continue
    const [next] = startOrder(waiting, [], now)
    if (next.id === "m") break
    waiting = waiting.filter(({ id }) => id !== next.id)
    free = now + 7 * minute
  }
  expect(now).toBe(21 * minute)
})
