// Small-sample statistics for comparing two sets of runs. Pure functions.

export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)

export function sd(xs: number[]) {
  if (xs.length < 2) return null
  const m = mean(xs) ?? 0
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1))
}

export function median(xs: number[]) {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

export function summarize(xs: unknown[]) {
  const v = xs.filter((x): x is number => typeof x === "number" && Number.isFinite(x))
  return {
    n: v.length,
    mean: mean(v),
    sd: sd(v),
    median: median(v),
    min: v.length ? Math.min(...v) : null,
    max: v.length ? Math.max(...v) : null,
  }
}

/** True when the two ranges do not overlap: every run of one side is beyond every run of the other. */
export function separated(a: number[], b: number[]) {
  if (!a.length || !b.length) return false
  return Math.min(...a) > Math.max(...b) || Math.min(...b) > Math.max(...a)
}

function* combinations(n: number, k: number, start = 0, picked: number[] = []): Generator<number[]> {
  if (picked.length === k) {
    yield picked
    return
  }
  for (let i = start; i <= n - (k - picked.length); i++) yield* combinations(n, k, i + 1, [...picked, i])
}

/** Exact two-sided Wilcoxon rank-sum p-value by enumeration (mid-ranks for ties). */
export function rankSumP(a: number[], b: number[]) {
  if (!a.length || !b.length) return null
  const all = [...a.map(v => ({ v, g: 0 })), ...b.map(v => ({ v, g: 1 }))].sort((x, y) => x.v - y.v)
  const ranks = new Array<number>(all.length)
  for (let i = 0; i < all.length; ) {
    let j = i
    while (j < all.length && all[j].v === all[i].v) j++
    for (let k = i; k < j; k++) ranks[k] = (i + j + 1) / 2
    i = j
  }
  const observed = all.reduce((s, x, i) => (x.g === 0 ? s + ranks[i] : s), 0)
  const expected = (a.length * (all.length + 1)) / 2
  const dev = Math.abs(observed - expected)
  let total = 0
  let extreme = 0
  for (const pick of combinations(all.length, a.length)) {
    total++
    const w = pick.reduce((s, i) => s + ranks[i], 0)
    if (Math.abs(w - expected) >= dev - 1e-9) extreme++
  }
  return extreme / total
}

const logFactorial = (n: number) => {
  let s = 0
  for (let i = 2; i <= n; i++) s += Math.log(i)
  return s
}

/** Two-sided Fisher exact test for pass counts k1/n1 vs k2/n2. */
export function fisherP(k1: number, n1: number, k2: number, n2: number) {
  const K = k1 + k2
  const N = n1 + n2
  const p = (x: number) =>
    Math.exp(
      logFactorial(n1) +
        logFactorial(n2) +
        logFactorial(K) +
        logFactorial(N - K) -
        logFactorial(N) -
        logFactorial(x) -
        logFactorial(n1 - x) -
        logFactorial(K - x) -
        logFactorial(n2 - K + x),
    )
  const obs = p(k1)
  let sum = 0
  for (let x = Math.max(0, K - n2); x <= Math.min(n1, K); x++) if (p(x) <= obs + 1e-12) sum += p(x)
  return Math.min(1, sum)
}

/** Compare one metric between two sets of runs. `exceeds` is the headline: ranges do not overlap. */
export function compare(a: number[], b: number[]) {
  const A = summarize(a)
  const B = summarize(b)
  const va = a.filter(Number.isFinite)
  const vb = b.filter(Number.isFinite)
  return {
    A,
    B,
    delta: A.mean === null || B.mean === null ? null : B.mean - A.mean,
    // One run per side always "separates"; that says nothing about spread.
    exceeds: va.length >= 2 && vb.length >= 2 && separated(va, vb),
    p: va.length && vb.length && va.length + vb.length <= 20 ? rankSumP(va, vb) : null,
  }
}

/** Deterministic PRNG so label shuffles can be reproduced from the seed in the manifest. */
export function rng(seed: number) {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s >>>= 0
    s ^= s >>> 17
    s ^= s << 5
    s >>>= 0
    return s / 2 ** 32
  }
}

export function shuffle<T>(xs: T[], rand: () => number) {
  const out = [...xs]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}
