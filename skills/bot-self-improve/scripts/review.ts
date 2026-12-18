import { dayMs, itemPattern, validDay, type Window } from "./model.ts"
import { CliError, object } from "./runtime.ts"

const links = new Set(["manual-pass", "script-pass", "script-fail", "unknown", "n/a"])
const proof = new Set(["first-delivery", "after-feedback", "missing", "unknown", "n/a"])
export function evidence(value: unknown) {
  const { item, closed, links: linkCheck, proof: deliveryProof } = object(value)
  if (
    typeof item !== "string" ||
    !itemPattern.test(item) ||
    !validDay(closed) ||
    typeof linkCheck !== "string" ||
    !links.has(linkCheck) ||
    typeof deliveryProof !== "string" ||
    !proof.has(deliveryProof)
  ) {
    throw new CliError("Invalid evidence. Use an item number, UTC date and the documented evidence values.")
  }
  return { item: String(item), closed, links: linkCheck, proof: deliveryProof }
}

const rules = [
  {
    id: "reuse-project-link-check-v1",
    kind: "script",
    match: (row: ReturnType<typeof evidence>) => row.links === "manual-pass",
    summary: "The same project link contract was verified manually on distinct closed items.",
    edit: "Replace manual link inspection with one call to the existing verifier in the project's acceptance recipe.",
    verify: {
      script: "scripts/verify-project-links.sh",
      method:
        "Pass --target with a fixture root. Require success on healthy links and failure after breaking one link.",
    },
    numerator: "manualLinkChecks",
    denominator: "linkChecksObserved",
    guardrail: "Keep coverage and the passing share of applicable link checks at least at baseline.",
  },
  {
    id: "first-delivery-proof-v1",
    kind: "skill",
    match: (row: ReturnType<typeof evidence>) => row.proof === "after-feedback",
    summary: "Artifact proof arrived after owner feedback on distinct closed items.",
    edit: "Add one step and one example to the existing delivery skill, or draft a small delivery skill if none exists. Choose the artifact, its acceptance observation and the proof to include at first delivery.",
    verify: {
      method:
        "Replay the same synthetic delivery briefs with and without the edit. Grade the first delivery against the same acceptance observations. Include an unrelated brief with no artifact.",
    },
    numerator: "proofAfterFeedback",
    denominator: "proofObserved",
    guardrail:
      "Keep known proof coverage and verified acceptance at least at baseline. Leave unrelated requests unchanged.",
  },
] as const

export function reviewWindow(asOf: string): Window {
  if (!validDay(asOf) || asOf < "0001-01-30") throw new CliError("Use a valid UTC date for --as-of (YYYY-MM-DD).")
  const since = new Date(Date.parse(asOf) - 29 * dayMs).toISOString().slice(0, 10)
  return { since, through: asOf, days: 30, timezone: "UTC" }
}

export function review(records: ReturnType<typeof evidence>[], window: Window) {
  const recent = records.filter(row => row.closed >= window.since && row.closed <= window.through)
  const count = (predicate: (row: ReturnType<typeof evidence>) => boolean) => recent.filter(predicate).length
  const metrics = {
    closedItems: recent.length,
    linkChecksApplicable: count(row => row.links !== "n/a"),
    linkChecksObserved: count(row => row.links.endsWith("-pass") || row.links === "script-fail"),
    linkChecksPassed: count(row => row.links.endsWith("-pass")),
    linkChecksUnknown: count(row => row.links === "unknown"),
    manualLinkChecks: count(rules[0].match),
    proofApplicable: count(row => row.proof !== "n/a"),
    proofObserved: count(row => row.proof !== "n/a" && row.proof !== "unknown"),
    proofAtFirstDelivery: count(row => row.proof === "first-delivery"),
    proofAfterFeedback: count(rules[1].match),
    proofUnknown: count(row => row.proof === "unknown"),
  }
  const proposals = rules.flatMap(({ id, kind, summary, edit, verify, numerator, denominator, guardrail }) => {
    const matchingItems = metrics[numerator]
    if (matchingItems < 2) return []
    return [
      {
        id,
        kind,
        evidence: { summary, matchingItems, observedItems: metrics[denominator] },
        edit,
        verify,
        nextRun: {
          window: "Use a non-overlapping 30-day UTC window after the edit and comparable tasks.",
          rate: { numerator, denominator, direction: "lower", unit: "items / observed items" },
          guardrail,
          baseline: { window, metrics },
        },
      },
    ]
  })
  return { window, metrics, proposals }
}
