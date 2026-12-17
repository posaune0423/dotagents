"""Bot-local self-improvement CLI."""

import argparse
from datetime import datetime, timezone
import errno
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys

from doctor import doctor
from intake import inspect_group, intake, read_intake
from patterns import review_patterns, script_invocation
from prose import prose_groups
from review import ITEM, evidence, in_window, review, review_window
from runtime import TEXT_SPACE, CliError, json_text, local_directory, lstat, obj, publish, read_json, utf16_length


SKILL = Path(__file__).resolve().parents[1]
SYNTHETIC_FLAGS = ("synthetic-cases", "before-pass", "after-pass")
USAGE = """Usage:
  uv run --no-project python -B self-improve.py install [--bot-home DIR] [--dry-run]
  uv run --no-project python -B self-improve.py doctor
  uv run --no-project python -B self-improve.py precheck --bot-id ID [--as-of YYYY-MM-DD] [--dry-run]
  uv run --no-project python -B self-improve.py inspect --group ID [--as-of YYYY-MM-DD]
  uv run --no-project python -B self-improve.py decide --group ID (--abstain REASON | --kind script|skill --refs REF,REF --summary TEXT --change TEXT --verify TEXT)
  uv run --no-project python -B self-improve.py applied --proposal ID (--script INVOCATION | --synthetic-cases N --before-pass N --after-pass N) [--as-of YYYY-MM-DD]
  uv run --no-project python -B self-improve.py record [--bot-home DIR] --item N --closed YYYY-MM-DD --links VALUE --proof VALUE
  uv run --no-project python -B self-improve.py run [--bot-home DIR] [--as-of YYYY-MM-DD] [--dry-run]
  uv run --no-project python -B self-improve.py rollback [--bot-home DIR] [--dry-run]
Without --bot-home use the current directory. See the skill for evidence values."""
FLAGS = {
    "install": ("bot-home", "dry-run"),
    "rollback": ("bot-home", "dry-run"),
    "record": ("bot-home", "item", "closed", "links", "proof"),
    "precheck": ("bot-home", "bot-id", "as-of", "dry-run"),
    "inspect": ("group", "as-of"),
    "decide": ("group", "as-of", "abstain", "kind", "refs", "summary", "change", "verify"),
    "applied": ("bot-home", "proposal", "script", *SYNTHETIC_FLAGS, "as-of"),
    "run": ("bot-home", "as-of", "dry-run"),
}


class FlagParser(argparse.ArgumentParser):
    def error(self, message):
        raise CliError(USAGE)


def bot_home(path):
    home = Path(os.path.abspath(path))
    info = lstat(home)
    if info is None or not stat.S_ISDIR(info.st_mode):
        raise CliError("Expected a real bot home.")
    home = home.resolve(strict=True)
    if any(lstat(parent / ".git") is not None for parent in (home, *home.parents)):
        raise CliError("Bot evidence must be outside a Git worktree.")
    manifest = obj(read_json(home / "bot.json", "Expected Orca bot.json in the bot home."))
    if not isinstance(manifest.get("id"), str) or not manifest["id"]:
        raise CliError("Expected a bot ID in bot.json.")
    return home, manifest


def opt_in(command, dry_run, store, entry, installed):
    if command == "install":
        if installed:
            return {"status": "already-installed"}
        if dry_run:
            return {"status": "would-install"}
        local_directory(store, create=True)
        try:
            entry.symlink_to(SKILL)
        except FileExistsError:
            if os.readlink(entry) != str(SKILL):
                raise
            return {"status": "already-installed"}
        return {"status": "installed"}
    if not installed:
        return {"status": "already-rolled-back"}
    if dry_run:
        return {"status": "would-roll-back"}
    entry.unlink(missing_ok=True)
    return {"status": "rolled-back"}


def record(store, values):
    row = evidence(values)
    directory = store / "evidence"
    local_directory(directory, create=True)
    path = directory / f"{row['item']}.json"
    if publish(path, row):
        return {"status": "recorded"}
    prior = evidence(obj(read_json(path, "Invalid evidence file.")))
    if prior != row:
        raise CliError("This item already has different evidence. Review the local record before correcting it.")
    return {"status": "already-recorded"}


def applied_changes(store):
    directory = store / "applied"
    if not local_directory(directory):
        return []
    return [read_json(path, "Invalid applied change.") for path in sorted(directory.iterdir())
            if re.fullmatch(r"[a-z0-9-]+\.json", path.name)]


def applied_proposal(store, identifier):
    for source in ("proposals", "decisions"):
        directory = store / source
        path = directory / f"{identifier}.json"
        if not local_directory(directory) or lstat(path) is None:
            continue
        proposal = obj(read_json(path, "Invalid saved proposal."))
        if (source == "proposals" and proposal.get("id") == identifier) or (
            source == "decisions" and proposal.get("outcome") == "proposal"
        ):
            return proposal
    raise CliError("Use a saved proposal ID from run or decide.")


def synthetic_metrics(values):
    counts = [values[flag] or "" for flag in SYNTHETIC_FLAGS]
    message = "Provide paired synthetic pass counts within the number of cases (at least two cases), without a script."
    if values["script"] is not None or not all(re.fullmatch(r"0|[1-9][0-9]{0,5}", count) for count in counts):
        raise CliError(message)
    cases, before, after = map(int, counts)
    if cases < 2 or before > cases or after > cases:
        raise CliError(message)
    return {"cases": cases, "beforePassed": before, "afterPassed": after}


def mark_applied(store, values, window):
    identifier = values["proposal"]
    if not re.fullmatch(r"[a-z0-9-]{1,128}", identifier or ""):
        raise CliError("Use a saved proposal ID from run or decide.")
    proposal = applied_proposal(store, identifier)
    baseline = obj(proposal.get("nextRun")).get("baseline")
    steps = obj(proposal.get("evidence")).get("steps")
    if baseline and window["through"] < baseline["window"]["through"]:
        raise CliError("Use an application date on or after the baseline.")
    change = {"id": identifier, "appliedOn": window["through"]}
    if isinstance(steps, list):
        if obj(obj(baseline).get("metrics")).get("comparableItems", 0) < 2 or not script_invocation(values["script"]):
            raise CliError(
                "A command-based proposal needs a baseline and a node or bash script invocation without arguments."
            )
        if any(values[flag] is not None for flag in SYNTHETIC_FLAGS):
            raise CliError("Use the script invocation alone for a command-based proposal.")
        change.update(script=values["script"], steps=steps, checks=steps[-2:], baseline=baseline)
    else:
        change["synthetic"] = synthetic_metrics(values)
    directory = store / "applied"
    local_directory(directory, create=True)
    path = directory / f"{identifier}.json"
    if publish(path, change):
        return {"status": "applied-recorded"}
    prior = obj(read_json(path, "Invalid applied change."))
    if any(prior.get(key) != change.get(key) for key in ("id", "script", "synthetic")):
        raise CliError("This proposal has a different applied change.")
    return {"status": "already-applied"}


def unsaved_proposals(store, proposals):
    directory = store / "proposals"
    local_directory(directory)
    pending = []
    for proposal in proposals:
        info = lstat(directory / f"{proposal['id']}.json")
        if info is None:
            pending.append(proposal)
        elif not stat.S_ISREG(info.st_mode):
            raise CliError("Expected a regular proposal file.")
    return pending


def review_decisions(store, groups):
    directory = store / "decisions"
    counts = {"proposals": 0, "abstentions": 0}
    pending = []
    recorded = local_directory(directory)
    for group in groups:
        summary = group["summary"]
        path = directory / f"{summary['id']}.json"
        if not recorded or lstat(path) is None:
            pending.append(summary)
            continue
        outcome = obj(read_json(path, "Invalid review decision.")).get("outcome")
        if outcome not in ("proposal", "abstention"):
            raise CliError("Invalid review outcome.")
        counts[outcome + "s"] += 1
    return counts, pending


def decide(store, summary, values):
    reason = values["abstain"]
    if reason is not None:
        if reason not in ("different-goals", "insufficient-evidence", "already-covered") or any(
            values[key] for key in ("kind", "refs", "summary", "change", "verify")
        ):
            raise CliError("Choose one reason: different-goals, insufficient-evidence, or already-covered.")
        decision = {"outcome": "abstention", "reason": reason}
    else:
        refs = sorted(set(values["refs"].split(","))) if values["refs"] is not None else []
        if len(refs) < 2 or any(ref not in summary["refs"] for ref in refs):
            raise CliError("A proposal needs at least two distinct refs from this candidate group.")
        kind, description, change, verify = (values[key] for key in ("kind", "summary", "change", "verify"))
        if kind not in ("script", "skill") or not all(
            text and text.strip(TEXT_SPACE) and utf16_length(text) <= 400 for text in (description, change, verify)
        ):
            raise CliError("Use a script or skill proposal with a bounded summary, change, and verification.")
        decision = {"outcome": "proposal", "kind": kind, "refs": refs, "summary": description,
                    "change": change, "verify": verify}
    directory = store / "decisions"
    local_directory(directory, create=True)
    path = directory / f"{summary['id']}.json"
    saved = publish(path, decision)
    if not saved and read_json(path, "Invalid review decision.") != decision:
        raise CliError("This group already has a different decision.")
    result = {"status": "decision-recorded" if saved else "already-decided", "group": summary["id"],
              "outcome": decision["outcome"]}
    if reason:
        result["reason"] = reason
    return result


def intake_summary(store, window, applied, dry_run, previous, rows, items_read):
    groups = prose_groups(rows)
    old_groups = {group["summary"]["id"] for group in prose_groups(previous)}
    counts, pending = review_decisions(store, groups)
    prior = review_patterns([row for row in previous if in_window(row["closed"], window)], window, applied)
    current = review_patterns(rows, window, applied)
    drafts = unsaved_proposals(store, current["proposals"])
    old_matches = {draft["id"]: draft["evidence"]["matchingItems"] for draft in prior["proposals"]}

    def case_counts(comparison):
        metrics = comparison["after"]["metrics"]
        return metrics["manualItems"], metrics["scriptItems"]

    old_comparisons = {comparison["proposal"]: case_counts(comparison) for comparison in prior["comparisons"]}
    actionable = (
        any(group["id"] not in old_groups for group in pending)
        or any(draft["evidence"]["matchingItems"] != old_matches.get(draft["id"]) for draft in drafts)
        or any(comparison["status"] == "review-comparison"
               and case_counts(comparison) != old_comparisons.get(comparison["proposal"])
               for comparison in current["comparisons"])
    )
    return {
        "status": ("would-intake" if dry_run else "ready") if actionable else "no-op",
        "itemsRead": items_read,
        **current["intake"],
        "candidateGroupCount": len(groups),
        "candidateGroups": [group["summary"] for group in groups],
        "commandDrafts": len(drafts),
        **counts,
        "exitCode": 0 if actionable else 3,
    }


def run(store, bot_id, window, dry_run):
    directory = store / "evidence"
    records = []
    if local_directory(directory):
        for path in sorted(directory.iterdir()):
            if path.suffix == ".json" and ITEM.fullmatch(path.stem):
                row = evidence(obj(read_json(path, "Invalid evidence file.")))
                if f"{row['item']}.json" != path.name:
                    raise CliError("Evidence item and filename disagree.")
                records.append(row)
    metrics, proposals = review(records, window)
    rows = read_intake(store, bot_id, window)
    applied = applied_changes(store)
    work = review_patterns(rows, window, [change for change in applied if not change.get("synthetic")])
    synthetic_comparisons = [
        {"proposal": change["id"], "status": "review-synthetic-comparison", "appliedOn": change["appliedOn"],
         **change["synthetic"]}
        for change in applied if change.get("synthetic") and change["appliedOn"] <= window["through"]
    ]
    counts, candidates = review_decisions(store, prose_groups(rows))
    pending = unsaved_proposals(store, [*proposals, *work["proposals"]])
    emitted = pending
    if pending and not dry_run:
        out = store / "proposals"
        local_directory(out, create=True)
        emitted = [proposal for proposal in pending if publish(out / f"{proposal['id']}.json", proposal)]
    if emitted:
        status = "would-propose" if dry_run else "proposed"
    else:
        status = "review-needed" if candidates else "no-op"
    return {
        "status": status, "window": window, "metrics": metrics, "intake": work["intake"],
        "comparisons": [*work["comparisons"], *synthetic_comparisons],
        "proposals": emitted, "candidateGroups": candidates, "reviewDecisions": counts,
    }


def main(args):
    if not args or args[0] in ("--help", "-h"):
        print(USAGE)
        return 0
    command, *options = args
    if command == "doctor" and not options:
        result = doctor()
        print(json_text(result, pretty=True))
        return 0 if result["status"] == "ready" else 1
    if command not in FLAGS:
        raise CliError(USAGE)
    parser = FlagParser(allow_abbrev=False, add_help=False)
    for flag in FLAGS[command]:
        parser.add_argument(f"--{flag}", dest=flag, action="store_true" if flag == "dry-run" else "store")
    values = vars(parser.parse_args(options))
    home, manifest = bot_home(values.get("bot-home") if values.get("bot-home") is not None else ".")
    store = home / ".bot-self-improve"
    entry = store / "skill"
    info = lstat(entry) if local_directory(store) else None
    installed = bool(info and stat.S_ISLNK(info.st_mode) and os.readlink(entry) == str(SKILL))
    if info and not installed:
        raise CliError("The skill entry belongs to a different install. Review it locally.")
    dry_run = values.get("dry-run", False)
    if command in ("install", "rollback"):
        result = opt_in(command, dry_run, store, entry, installed)
    elif not installed and not (command == "precheck" and dry_run):
        raise CliError("This bot has not opted in. Run install for its home.")
    elif command == "record":
        result = record(store, values)
    else:
        as_of = values["as-of"]
        if as_of is None:
            as_of = datetime.now(timezone.utc).date().isoformat()
        window = review_window(as_of)
        bot_id = manifest["id"]
        if command == "precheck":
            applied = [change for change in applied_changes(store) if not change.get("synthetic")]
            result = intake(store, manifest, values["bot-id"], window, applied, dry_run,
                            lambda old, new, count: intake_summary(store, window, applied, dry_run, old, new, count))
        elif command in ("inspect", "decide"):
            group = next((group for group in prose_groups(read_intake(store, bot_id, window))
                          if group["summary"]["id"] == values["group"]), None)
            if group is None:
                raise CliError("No current candidate group with that ID in this bot home.")
            if command == "inspect":
                result = {"group": group["summary"]["id"], "items": inspect_group(manifest, group)}
            else:
                result = decide(store, group["summary"], values)
        elif command == "applied":
            result = mark_applied(store, values, window)
        else:
            result = run(store, bot_id, window, dry_run)
    print(json_text(result, pretty=True))
    return result.get("exitCode", 0)


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except CliError as error:
        print(error, file=sys.stderr)
    except sqlite3.Error:
        print("Local operation failed (ERR_SQLITE_ERROR).", file=sys.stderr)
    except OSError as error:
        print(f"Local operation failed ({errno.errorcode.get(error.errno, 'UNKNOWN')}).", file=sys.stderr)
    except (TypeError, ValueError, KeyError, AttributeError, RecursionError, OverflowError):
        print("Invalid local evidence or CLI response.", file=sys.stderr)
    sys.exit(1)
