import type { Job, Spec } from "./state.ts"

const agingMs = 60_000
const shortMs = 60_000
const passableMs = 20 * 60_000

type Waiting = Pick<Job, "id" | "priority" | "submitted" | "spec">

/**
 * Moves each job ahead of the waiting measurements that have a lower priority, so that the drain for them does not
 * hold it back. This compares the submitted priorities, because a score lets a measurement catch up by waiting two
 * minutes. A measurement that has waited 20 minutes is not passed, so urgent jobs cannot put it off forever.
 * The job also passes what waits behind the measurement, even when they share a resource. Otherwise it would wait for
 * a job that the measurement holds back.
 */
function passMeasurements<T extends Waiting>(order: T[], now: number) {
  const measurements = new Set(order.filter(job => (JSON.parse(job.spec) as Spec).class === "measurement"))
  if (measurements.size === 0) return order
  const result: T[] = []
  for (const job of order) {
    let position = result.length
    for (let index = result.length - 1; index >= 0; index--) {
      const ahead = result[index]
      if (!measurements.has(ahead)) continue
      if (ahead.priority >= job.priority || now - ahead.submitted >= passableMs) break
      position = index
    }
    result.splice(position, 0, job)
  }
  return result
}

/**
 * The order in which waiting jobs are offered free capacity.
 * Short jobs go ahead of longer ones until the longer job has waited 20 minutes. After that, no job passes it for
 * being short. Priority still counts, so a later job with a higher score can go first at any time.
 * A job with a higher priority than a measurement goes ahead of it under the same 20-minute limit.
 */
export function startOrder<T extends Waiting>(waiting: T[], batch: string[], now: number) {
  // An old request acquires priority even against a steady stream of high-priority work.
  const score = (job: T) => job.priority + Math.floor((now - job.submitted) / agingMs)
  // Measurements that shared one drain run back to back, before other jobs of the same or a lower priority.
  const byScore = waiting.toSorted(
    (a, b) => Number(batch.includes(b.id)) - Number(batch.includes(a.id)) || score(b) - score(a),
  )
  const order: T[] = []
  let short: T[] = []
  let longer: T[] = []
  const claimed = new Set<string>()
  for (const job of byScore) {
    const spec = JSON.parse(job.spec) as Spec
    if (batch.includes(job.id) || now - job.submitted >= passableMs) {
      // Nothing behind this job may pass it any more.
      order.push(...short, ...longer, job)
      short = []
      longer = []
      claimed.clear()
    } else if (
      // A measurement costs the whole host while running jobs drain, however short it is.
      spec.class !== "measurement" &&
      spec.timeoutMs <= shortMs &&
      !spec.resources.some(name => claimed.has(name))
    ) {
      short.push(job)
    } else {
      longer.push(job)
      // Jobs that share a resource keep their order.
      for (const name of spec.resources) claimed.add(name)
    }
  }
  return passMeasurements([...order, ...short, ...longer], now)
}
