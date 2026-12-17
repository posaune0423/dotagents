"""Manual evidence, review windows, and the two existing review rules."""

from datetime import date, timedelta
import re

from runtime import CliError


LINKS = {"manual-pass", "script-pass", "script-fail", "unknown", "n/a"}
PROOF = {"first-delivery", "after-feedback", "missing", "unknown", "n/a"}
ITEM = re.compile(r"[1-9][0-9]{0,11}")


def valid_day(value):
    if isinstance(value, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        try:
            return date.fromisoformat(value)
        except ValueError:
            return None
    return None


def evidence(values):
    item, closed, links, proof = (values.get(key) for key in ("item", "closed", "links", "proof"))
    if (
        not isinstance(item, str) or not ITEM.fullmatch(item) or not valid_day(closed)
        or not isinstance(links, str) or links not in LINKS
        or not isinstance(proof, str) or proof not in PROOF
    ):
        raise CliError("Invalid evidence. Use an item number, UTC date and the documented evidence values.")
    return {"item": item, "closed": closed, "links": links, "proof": proof}


RULES = (
    {
        "id": "reuse-project-link-check-v1",
        "kind": "script",
        "summary": "The same project link contract was verified manually on distinct closed items.",
        "edit": "Replace manual link inspection with one call to the existing verifier in the project's acceptance recipe.",
        "verify": {
            "script": "scripts/verify-project-links.sh",
            "method": "Pass --target with a fixture root. Require success on healthy links and failure after breaking one link.",
        },
        "numerator": "manualLinkChecks",
        "denominator": "linkChecksObserved",
        "guardrail": "Keep coverage and the passing share of applicable link checks at least at baseline.",
    },
    {
        "id": "first-delivery-proof-v1",
        "kind": "skill",
        "summary": "Artifact proof arrived after owner feedback on distinct closed items.",
        "edit": (
            "Add one step and one example to the existing delivery skill, or draft a small delivery skill if none exists. "
            "Choose the artifact, its acceptance observation and the proof to include at first delivery."
        ),
        "verify": {
            "method": (
                "Replay the same synthetic delivery briefs with and without the edit. "
                "Grade the first delivery against the same acceptance observations. Include an unrelated brief with no artifact."
            ),
        },
        "numerator": "proofAfterFeedback",
        "denominator": "proofObserved",
        "guardrail": "Keep known proof coverage and verified acceptance at least at baseline. Leave unrelated requests unchanged.",
    },
)


def review_window(as_of):
    through = valid_day(as_of)
    if not through or through.toordinal() <= 29:
        raise CliError("Use a valid UTC date for --as-of (YYYY-MM-DD).")
    return {"since": (through - timedelta(days=29)).isoformat(), "through": as_of, "days": 30, "timezone": "UTC"}


def in_window(closed, window):
    return window["since"] <= closed <= window["through"]


def review(records, window):
    recent = [row for row in records if in_window(row["closed"], window)]
    links = [row["links"] for row in recent]
    proof = [row["proof"] for row in recent]
    passed = sum(value.endswith("-pass") for value in links)
    metrics = {
        "closedItems": len(recent),
        "linkChecksApplicable": len(recent) - links.count("n/a"),
        "linkChecksObserved": passed + links.count("script-fail"),
        "linkChecksPassed": passed,
        "linkChecksUnknown": links.count("unknown"),
        "manualLinkChecks": links.count("manual-pass"),
        "proofApplicable": len(recent) - proof.count("n/a"),
        "proofObserved": len(recent) - proof.count("n/a") - proof.count("unknown"),
        "proofAtFirstDelivery": proof.count("first-delivery"),
        "proofAfterFeedback": proof.count("after-feedback"),
        "proofUnknown": proof.count("unknown"),
    }
    proposals = []
    for rule in RULES:
        numerator, denominator = rule["numerator"], rule["denominator"]
        if metrics[numerator] < 2:
            continue
        proposals.append({
            "id": rule["id"],
            "kind": rule["kind"],
            "evidence": {
                "summary": rule["summary"], "matchingItems": metrics[numerator], "observedItems": metrics[denominator],
            },
            "edit": rule["edit"],
            "verify": rule["verify"],
            "nextRun": {
                "window": "Use a non-overlapping 30-day UTC window after the edit and comparable tasks.",
                "rate": {"numerator": numerator, "denominator": denominator, "direction": "lower",
                         "unit": "items / observed items"},
                "guardrail": rule["guardrail"],
                "baseline": {"window": window, "metrics": metrics},
            },
        })
    return metrics, proposals
