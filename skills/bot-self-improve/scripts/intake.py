"""Read one bot's closed items and publish a versioned SQLite snapshot."""

from contextlib import contextmanager
from datetime import date, timedelta
from hashlib import sha256
import os
import re
import sqlite3
import stat
import subprocess

from patterns import observed_steps
from prose import EVENT_ID, prose_evidence, review_excerpts
from review import in_window
from runtime import CliError, command_output, decode_json, json_text, lstat, obj


BOT_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE | re.ASCII)
LIST_CURSOR = re.compile(r"[0-9]{1,16}:[1-9][0-9]{0,11}")
SCHEMA = (
    "CREATE TABLE IF NOT EXISTS intake "
    "(slot INTEGER PRIMARY KEY CHECK (slot = 1), revision INTEGER, bot TEXT, snapshot TEXT)"
)
EPOCH = date(1970, 1, 1)
DAY_MS = 86_400_000
UNKNOWN = object()


def safe_integer(value):
    return type(value) in (int, float) and abs(value) <= 2**53 - 1 and int(value) == value


def utc_day(milliseconds):
    try:
        return (EPOCH + timedelta(days=int(milliseconds) // DAY_MS)).isoformat()
    except OverflowError:
        return None


def orca(args):
    command = os.environ.get("ORCA_CLI_COMMAND") or "orca"
    try:
        output = command_output([command, "bot", "item", *args, "--environment", "local", "--json"], 5)
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        raise CliError("Orca could not read the scoped items. Retry the intake.") from error
    try:
        response = obj(decode_json(output))
    except ValueError as error:
        raise CliError("Orca returned invalid JSON for the scoped items.") from error
    if response.get("ok") is not True or not isinstance(response.get("result"), dict):
        raise CliError("Orca did not confirm the scoped read.")
    return response["result"]


def assert_owned(item, bot_id):
    number = obj(item).get("number")
    if obj(obj(item).get("owner")).get("botId") != bot_id or not safe_integer(number) or not 0 < number < 10**12:
        raise CliError("Orca returned an item outside the verified bot scope.")


def closed_here(item):
    closed = item.get("closedAt")
    people = item.get("people", [])
    return (
        item.get("status") == "done" and safe_integer(closed) and 0 < closed <= 8640000000000000
        and obj(item.get("assignee")).get("kind") != "owner"
        and obj(item.get("chat")).get("kind") != "thread"
        and isinstance(people, list) and not people
    )


def recent_closed(bot_id, window):
    items, cursors = {}, set()
    cursor = None
    start = (date.fromisoformat(window["since"]) - EPOCH).days * DAY_MS
    for _ in range(100):
        args = ["list", "--all", "--bot", bot_id, "--status", "done", "--limit", "100"]
        if cursor:
            args.extend(["--cursor", cursor])
        response = orca(args)
        if response.get("botId") != bot_id or not isinstance(response.get("items"), list):
            raise CliError("Orca did not confirm the requested bot scope.")
        for item in response["items"]:
            assert_owned(item, bot_id)
            if not closed_here(item):
                continue
            closed = utc_day(item["closedAt"])
            if closed is None or not in_window(closed, window):
                continue
            if not safe_integer(item.get("version")) or not isinstance(item.get("uid"), str) or not item["uid"]:
                raise CliError("Orca did not return a stable item revision.")
            number = int(item["number"])
            previous = items.get(number)
            if previous and any(previous[field] != item[field] for field in ("uid", "version", "closedAt")):
                raise CliError("A closed item changed during pagination. Retry the intake.")
            items[number] = item
            if len(items) > 500:
                raise CliError("Intake exceeded 500 recent completed items.")
        if "nextCursor" not in response:
            return items.values()
        cursor = response["nextCursor"]
        if not isinstance(cursor, str) or not LIST_CURSOR.fullmatch(cursor) or cursor in cursors:
            raise CliError("Orca returned an invalid or repeated item cursor.")
        if int(cursor.split(":")[0]) < start:
            return items.values()
        cursors.add(cursor)
    raise CliError("Intake exceeded 100 item pages.")


def item_key(bot_id, uid):
    return sha256(f"{bot_id}:{uid}".encode()).hexdigest()


def activity(item, bot_id):
    events = []
    cursor = None
    for _ in range(5):
        args = ["show", str(int(item["number"]))]
        if cursor:
            args.extend(["--after", cursor])
        result = orca(args)
        detail = result.get("item")
        assert_owned(detail, bot_id)
        same_uid = (
            detail.get("uid") == item.get("uid")
            if "key" not in item
            else item_key(bot_id, detail.get("uid", "undefined")) == item["key"]
        )
        if (
            any(detail.get(field) != item[field] for field in ("number", "version", "closedAt"))
            or not same_uid or not closed_here(detail) or not isinstance(result.get("events"), list)
        ):
            raise CliError("A closed item changed during intake. Retry the intake.")
        events.extend(result["events"])
        if "nextCursor" not in result:
            return events, True
        next_cursor = result["nextCursor"]
        if (
            not isinstance(next_cursor, str) or not EVENT_ID.fullmatch(next_cursor)
            or int(next_cursor[1:]) <= (int(cursor[1:]) if cursor else 0)
        ):
            raise CliError("Orca returned an invalid item activity cursor.")
        cursor = next_cursor
    return events, False


def owner_only(audience):
    return isinstance(audience, list) and len(audience) == 1 and obj(audience[0]).get("kind") == "owner"


def work_evidence(item, bot_id, history):
    events, complete = history
    events = [event for event in events if isinstance(event, dict)]
    closure = next(
        (event for event in events if event.get("kind") == "status" and event.get("at") == item["closedAt"]
         and obj(event.get("data")).get("to") == "done"),
        {},
    )
    audiences = [obj(event.get("data")).get("actsFor", UNKNOWN) for event in events]
    if (
        any(isinstance(audience, list) and any(obj(asker).get("kind") == "person" for asker in audience)
            for audience in audiences)
        or any(obj(event.get("actor")).get("kind") == "owner"
               and obj(event.get("actor")).get("person") not in (None, False, "")
               for event in events)
    ):
        return None
    closure_data = obj(closure.get("data"))
    forced = closure_data.get("forced") not in (None, False, "")

    def own_actor(event):
        actor = obj(event.get("actor"))
        return actor.get("kind") == "bot" and actor.get("botId") == bot_id

    note = (
        closure_data.get("note")
        if own_actor(closure) and owner_only(closure_data.get("actsFor")) and not forced
        else None
    )
    private_history = (
        closure and complete and not forced
        and (
            owner_only(closure_data.get("actsFor"))
            or any(event.get("kind") == "made" and owner_only(obj(event.get("data")).get("actsFor")) for event in events)
            or (obj(item.get("chat")).get("kind") == "home"
                and all(audience is UNKNOWN or (
                    isinstance(audience, list) and all(obj(asker).get("kind") == "unknown" for asker in audience)
                ) for audience in audiences))
        )
    )
    comments = []
    if private_history:
        for event in events:
            text = obj(event.get("data")).get("text")
            if event.get("kind") == "commented" and own_actor(event) and isinstance(text, str):
                comments.append({"id": event.get("id"), "text": text})
    return note, comments


@contextmanager
def database(store, *, write=False, recover=False):
    path = store / "intake.sqlite"
    info = lstat(path)
    if info is None:
        if not write:
            yield None
            return
        try:
            os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
        except FileExistsError:
            pass
        info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise CliError("Expected a private bot intake database.")
    mode = "rw" if write or recover else "ro"
    connection = sqlite3.connect(f"{path.as_uri()}?mode={mode}", uri=True, timeout=0)
    try:
        with connection:
            if write:
                connection.execute(SCHEMA)
            yield connection
    finally:
        connection.close()


def snapshot(store, bot_id, *, recover=False):
    with database(store, recover=recover) as connection:
        if connection is None or not connection.execute("SELECT 1 FROM sqlite_schema WHERE name = 'intake'").fetchone():
            return 0, []
        row = connection.execute("SELECT revision, bot, snapshot FROM intake WHERE slot = 1").fetchone()
    if row is None:
        return 0, []
    if row[1] != bot_id:
        raise CliError("The intake database belongs to a different bot.")
    return row[0], decode_json(row[2])


def read_intake(store, bot_id, window):
    _, rows = snapshot(store, bot_id)
    return [row for row in rows if in_window(row["closed"], window)]


def assert_private_home(manifest, bot_id):
    if not isinstance(bot_id, str) or not BOT_ID.fullmatch(bot_id) or bot_id != manifest["id"]:
        raise CliError("The requested bot ID does not match bot.json in this home.")
    if not isinstance(manifest.get("members"), list) or manifest["members"]:
        raise CliError("Automatic intake requires a bot home with no shared members.")


def inspect_group(manifest, group):
    bot_id = manifest["id"]
    assert_private_home(manifest, bot_id)
    caller = orca(["list", "--all", "--here", "--status", "done", "--limit", "1"])
    if caller.get("botId") != bot_id:
        raise CliError("Open this review in the candidate bot's own context.")
    items = []
    for ref, row in zip(group["summary"]["refs"], group["rows"], strict=True):
        result = work_evidence(row, bot_id, activity(row, bot_id))
        if result is None:
            raise CliError("Orca no longer confirms private evidence for this group.")
        _, comments = result
        events = row["prose"]["events"]
        excerpts = review_excerpts(comments, events)
        if len(excerpts) != len(events):
            raise CliError("The evidence changed. Run a fresh precheck.")
        items.append({"ref": ref, "excerpts": excerpts})
    return items


def intake(store, manifest, bot_id, window, applied, dry_run, summarize):
    assert_private_home(manifest, bot_id)
    revision, previous = snapshot(store, bot_id, recover=not dry_run)
    cached = {row["key"]: row for row in previous}
    rows = []
    items = recent_closed(bot_id, window)
    for item in items:
        closed = utc_day(item["closedAt"])
        eligible = [change for change in applied if change["appliedOn"] < closed]
        approved = ",".join(change["id"] for change in eligible)
        key = item_key(bot_id, item["uid"])
        existing = cached.get(key)
        if existing and (existing["version"], existing["closed"], existing["approved"]) == (
            item["version"], closed, approved
        ):
            rows.append(existing)
            continue
        result = work_evidence(item, bot_id, activity(item, bot_id))
        if result is None:
            continue
        note, comments = result
        steps = observed_steps(note, eligible)
        prose = prose_evidence(comments) if steps is None else None
        row = {"key": key, "version": int(item["version"]), "closed": closed, "approved": approved,
               "steps": steps, "prose": prose}
        if prose:
            chat = obj(item.get("chat"))
            row.update(number=int(item["number"]), closedAt=int(item["closedAt"]),
                       chat={"kind": chat["kind"]} if "kind" in chat else {})
        rows.append(row)
    rows.sort(key=lambda row: row["key"])
    summary = summarize(previous, rows, len(items))
    if not dry_run and rows != previous:
        payload = json_text(rows)
        with database(store, write=True) as connection:
            if revision:
                updated = connection.execute(
                    "UPDATE intake SET snapshot = ?, revision = revision + 1 WHERE slot = 1 AND revision = ?",
                    (payload, revision),
                )
            else:
                updated = connection.execute("INSERT INTO intake VALUES (1, 1, ?, ?) ON CONFLICT DO NOTHING",
                                             (bot_id, payload))
            if not updated.rowcount:
                raise CliError("Another intake updated this bot. Retry the intake.")
    return summary
