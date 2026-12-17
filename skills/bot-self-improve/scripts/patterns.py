"""Normalize command observations and compare approved changes."""

from collections import Counter
import re

from runtime import TEXT_SPACE, utf16_length


PREPARATION = set("jq sort uniq cut tr head tail wc rg find stat".split())
VERIFICATION = set("cmp diff test shasum-check sha256sum-check".split())
SCRIPT = re.compile(r"(?:node [\w./-]+\.(?:mjs|cjs|js)|bash [\w./-]+\.sh)", re.ASCII)


def script_invocation(value):
    return isinstance(value, str) and len(value) <= 240 and SCRIPT.fullmatch(value) is not None


def command_shape(command):
    if re.search(r"[$();|&<>\\\x00-\x1f]", command):
        return None
    name, arg, path, *_ = [*re.split(" +", command, maxsplit=3), "", ""]
    if name in {"node", "bash"}:
        script = f"{name} {arg}"
        return script if script_invocation(script) else None
    if name in {"shasum", "sha256sum"} and arg == "-c" and path:
        return f"{name}-check"
    if arg and (name in PREPARATION or name in VERIFICATION):
        return name
    return None


def observed_steps(note, applied):
    if not isinstance(note, str) or utf16_length(note) > 8192 or "```" in note:
        return None
    commands = re.findall(r"`([^`\n]+)`", note)
    if not 3 <= len(commands) <= 8:
        return None
    steps = [command_shape(command.strip(TEXT_SPACE)) for command in commands]
    checks = steps[-2:]
    if len(set(checks)) != 2 or any(step not in VERIFICATION for step in checks):
        return None
    if all(step in PREPARATION for step in steps[:-2]):
        return steps
    changes = [change for change in applied if len(steps) == 3 and steps[0] == change["script"]
               and checks == change["checks"]]
    return [f"script:{changes[0]['id']}", *checks] if len(changes) == 1 else None


def pattern_metrics(rows, shape, identifier):
    manual = sum(row["steps"] == shape for row in rows)
    script = sum(bool(row["steps"] and row["steps"][0] == f"script:{identifier}") for row in rows)
    return {
        "closedItems": len(rows), "unknownItems": sum(row["steps"] is None for row in rows),
        "comparableItems": manual + script, "manualItems": manual, "scriptItems": script,
    }


def review_patterns(rows, window, applied):
    unknown = sum(row["steps"] is None for row in rows)
    intake = {"closedItems": len(rows), "observedItems": len(rows) - unknown, "unknownItems": unknown}
    shapes = Counter(tuple(row["steps"]) for row in rows if row["steps"] and row["steps"][0] in PREPARATION)
    proposals = []
    for shape, count in shapes.items():
        if count < 2:
            continue
        steps = list(shape)
        identifier = "-".join(steps)
        proposals.append({
            "id": identifier,
            "kind": "script",
            "evidence": {"steps": steps, "matchingItems": count, **intake},
            "edit": "Factor the shared preparation into one local script. If an existing script covers it, draft a skill step that calls it.",
            "verify": (
                "Review whether the tasks share the same goal and inputs. "
                "Replay normal and failing synthetic cases and require both original checks."
            ),
            "nextRun": {
                "baseline": {"window": window, "metrics": pattern_metrics(rows, steps, identifier)},
                "measure": "Compare manual and approved script use on subsequent closed items that show the same checks.",
            },
        })
    comparisons = []
    for change in applied:
        before = change["baseline"]
        after_rows = [row for row in rows if row["closed"] > change["appliedOn"]]
        after = pattern_metrics(after_rows, change["steps"], change["id"])
        enough = after["comparableItems"] >= 2
        before_rate = before["metrics"]["manualItems"] / before["metrics"]["comparableItems"]
        delta = 100 * (after["manualItems"] / after["comparableItems"] - before_rate) if enough else None
        comparisons.append({
            "proposal": change["id"],
            "status": "review-comparison" if enough else "insufficient-observations",
            "before": before,
            "after": {"sinceExclusive": change["appliedOn"], "within": window, "metrics": after},
            "manualShareDeltaPercentagePoints": int(delta) if delta is not None and delta.is_integer() else delta,
        })
    return {"intake": intake, "proposals": proposals, "comparisons": comparisons}
