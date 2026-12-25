import type { Job, Spec } from "./state.ts"

const agingMs = 60_000
const shortMs = 60_000
const passableMs = 20 * 60_000

/**
 * The order in which waiting jobs are offered free capacity.
 * Short jobs go ahead of longer ones until the longer job has waited 20 minutes. After that, no job passes it for
 * being short. Priority still counts, so a later job with a higher score can go first at any time.
 */
export function startOrder<T extends Pick<Job, "id" | "priority" | "submitted" | "spec">>(
  waiting: T[],
  batch: string[],
  now: number,
) {
  // An old request acquires priority even against a steady stream of high-priority work.
  const score = (job: T) => job.priority + Math.floor((now - job.submitted) / agingMs)
  // Measurements that shared one drain run back to back, before any other job.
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
  return [...order, ...short, ...longer]
}
