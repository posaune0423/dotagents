import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime


SKILL = Path(__file__).resolve().parents[1]
CLI = [sys.executable, "-B", str(SKILL / "scripts/self-improve.py")]
FIRST = "3182f6d3-8e2f-484b-b12c-a5159747322a"
SECOND = "6a27c520-61f7-4759-819a-67c5bb77bcad"
TODAY = "2026-12-17"
LATER = "2026-12-20"
STORE = ".bot-self-improve"
PATTERN = "jq-sort-cmp-shasum-check"

FAKE_ORCA = """
import json
import os
from pathlib import Path
import sys

args = sys.argv[1:]
with Path(os.environ["FAKE_CALLS"]).open("a") as log:
    log.write(json.dumps(args) + "\\n")
def value(flag):
    return args[args.index(flag) + 1]

db = json.loads(Path(os.environ["FAKE_ITEMS"]).read_text())
if args[:2] != ["bot", "item"] or value("--environment") != "local" or "--json" not in args:
    sys.exit(3)
if args[2] == "list":
    if "--all" not in args or not ("--bot" in args or "--here" in args):
        sys.exit(3)
    bot = value("--bot") if "--bot" in args else os.environ["FAKE_CALLER_BOT"]
    result = db["bots"][bot].get(value("--cursor") if "--cursor" in args else "first")
elif args[2] == "show":
    if db.get("fail") == int(args[3]):
        sys.exit("TEST_SECRET in a failing Orca response")
    result = db["details"].get(args[3])
else:
    sys.exit(3)
if result is None:
    sys.exit(3)
print(json.dumps({"ok": True, "result": result}))
"""


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def work(bot, number, day=TODAY, commands=(), comments=(), **overrides):
    closed = int(datetime.fromisoformat(day + "T10:00:00+00:00").timestamp() * 1000)
    item = {
        "uid": f"private-uid-{number}", "number": number, "owner": {"botId": bot},
        "title": "TEST_SECRET export check", "closedAt": closed, "lastActivityAt": closed,
        "version": 2, "status": "done", **overrides,
    }
    closure = {"kind": "status", "at": closed, "actor": {"kind": "bot", "botId": bot},
               "data": {"to": "done", "note": "\n".join(f"- `{command}`" for command in commands),
                        "actsFor": [{"kind": "owner"}]}}
    if not comments:
        return {"item": item, "events": [closure]}
    item["chat"] = {"kind": "home"}
    closure["data"] = {"to": "done", "actsFor": [{"kind": "unknown"}]}
    events = [
        {"id": f"e{number * 10 + index}", "kind": "commented", "at": closed - 100 + index,
         "actor": closure["actor"], "data": {"text": text}}
        for index, text in enumerate(comments)
    ]
    return {"item": item, "events": [*events, closure]}


def page(bot, rows, cursor=None):
    result = {"botId": bot, "items": [row["item"] for row in rows]}
    if cursor is not None:
        result["nextCursor"] = cursor
    return result


class CliTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="bot-self-improve-"))).resolve()
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.data = self.root / "items.json"
        self.log = self.root / "calls.ndjson"
        self.log.touch()
        orca = self.bin / "orca"
        orca.write_text(f"#!{sys.executable}\n{FAKE_ORCA}", encoding="utf-8")
        orca.chmod(0o700)
        self.first, self.second = (self.root / bot for bot in (FIRST, SECOND))
        for home in (self.first, self.second):
            write_json(home / "bot.json", {"id": home.name, "members": []})

    def call(self, home, *args, code=0, env=None, caller=None, installed=False):
        if env is None:
            env = {
                **os.environ, "PATH": str(self.bin), "ORCA_CLI_COMMAND": "orca",
                "FAKE_ITEMS": str(self.data), "FAKE_CALLS": str(self.log),
                "FAKE_CALLER_BOT": caller or home.name,
            }
        cli = CLI if not installed else [*CLI[:-1], str(Path(STORE) / "skill/scripts" / Path(CLI[-1]).name)]
        result = subprocess.run([*cli, *args], cwd=home, env=env, text=True, capture_output=True, timeout=15)
        self.assertEqual(result.returncode, code, result.stderr or result.stdout)
        return json.loads(result.stdout) if result.stdout else result.stderr.strip()

    def record(self, home, number, links="manual-pass", proof="after-feedback", day=TODAY):
        return self.call(home, "record", "--item", str(number), "--closed", day,
                         "--links", links, "--proof", proof, installed=True)

    def run_review(self, home, day=TODAY, *flags):
        return self.call(home, "run", "--as-of", day, *flags)

    def precheck(self, home, day=TODAY, *flags, code=0, bot=None):
        return self.call(home, "precheck", "--bot-id", bot or home.name, "--as-of", day, *flags, code=code)

    def calls(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def seed(self, first=(), second=()):
        rows = [*first, *second]
        write_json(self.data, {"bots": {FIRST: {"first": page(FIRST, first)}, SECOND: {"first": page(SECOND, second)}},
                               "details": {str(row["item"]["number"]): row for row in rows}})

    def state(self, home):
        store = home / STORE
        result = {}
        for path in sorted(store.rglob("*")):
            key = str(path.relative_to(store))
            if path.is_symlink():
                result[key] = {"link": "skill" if path.resolve() == Path(CLI[-1]).resolve().parents[1] else "other"}
            elif path.suffix == ".json":
                result[key] = {"mode": path.stat().st_mode & 0o777,
                               "value": json.loads(path.read_text(encoding="utf-8"))}
            elif key == "intake.sqlite":
                with sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True) as db:
                    schema = db.execute("SELECT sql FROM sqlite_master WHERE name = 'intake'").fetchone()[0]
                    rows = db.execute("SELECT slot, revision, bot, snapshot FROM intake").fetchall()
                result[key] = {"mode": path.stat().st_mode & 0o777, "schema": schema,
                               "rows": [[slot, rev, bot, json.loads(payload)] for slot, rev, bot, payload in rows]}
        return result

    def test_install_record_and_rollback(self):
        home = self.first
        self.assertEqual(self.call(home, "install", "--dry-run"), {"status": "would-install"})
        self.assertFalse((home / STORE).exists())
        self.assertIn("opted in", self.call(home, "run", "--as-of", TODAY, code=1))
        self.assertEqual(self.call(home, "install")["status"], "installed")
        self.assertEqual(self.call(home, "install")["status"], "already-installed")
        self.assertEqual(self.call(home, "run", "--as-of", TODAY, installed=True)["status"], "no-op")
        self.assertEqual(self.record(home, 1)["status"], "recorded")
        self.assertEqual(self.record(home, 1)["status"], "already-recorded")
        state = self.state(home)
        self.assertEqual(state["evidence/1.json"],
                         {"mode": 0o600, "value": {"item": "1", "closed": TODAY,
                                                   "links": "manual-pass", "proof": "after-feedback"}})
        self.assertEqual(self.call(home, "rollback", "--dry-run")["status"], "would-roll-back")
        self.assertEqual(self.state(home), state)
        self.assertEqual(self.call(home, "rollback")["status"], "rolled-back")
        self.assertEqual(self.call(home, "rollback")["status"], "already-rolled-back")
        self.assertEqual(self.state(home), {key: val for key, val in state.items() if key != "skill"})
        self.assertIn("opted in", self.call(home, "run", "--as-of", TODAY, code=1))
        self.call(home, "install")
        self.assertEqual(self.run_review(home)["metrics"]["closedItems"], 1)

    def test_manual_drafts_and_synthetic_comparison(self):
        for home in (self.first, self.second):
            self.call(home, "install")
        for number, day in ((1, TODAY), (2, TODAY), (9, "2026-11-17"), (10, "2026-12-18")):
            self.record(self.first, number, day=day)
        self.record(self.second, 1, "script-pass", "first-delivery")
        self.record(self.second, 2, "unknown", "unknown")
        dry = self.run_review(self.first, TODAY, "--dry-run")
        self.assertEqual(dry["status"], "would-propose")
        self.assertFalse((self.first / STORE / "proposals").exists())
        run = self.run_review(self.first)
        self.assertEqual(run["proposals"], dry["proposals"])
        script, skill = run["proposals"]
        self.assertEqual(script["verify"]["script"], "scripts/verify-project-links.sh")
        self.assertEqual(skill["nextRun"]["rate"]["numerator"], "proofAfterFeedback")
        self.assertEqual(run["metrics"]["closedItems"], 2)
        self.assertEqual(self.run_review(self.first)["status"], "no-op")
        applied = ("applied", "--proposal", skill["id"], "--as-of", TODAY,
                   "--synthetic-cases", "3", "--before-pass", "1", "--after-pass")
        self.assertIn("synthetic", self.call(self.first, *applied, "4", code=1))
        self.assertIn("saved proposal", self.call(self.second, *applied, "3", code=1))
        self.assertEqual(self.call(self.first, *applied, "3")["status"], "applied-recorded")
        self.assertEqual(self.call(self.first, *applied, "3")["status"], "already-applied")
        comparison, = self.run_review(self.first)["comparisons"]
        self.assertEqual((comparison["beforePassed"], comparison["afterPassed"]), (1, 3))
        control = self.run_review(self.second)
        self.assertEqual((control["metrics"]["linkChecksPassed"], control["metrics"]["linkChecksUnknown"]), (1, 1))
        self.assertEqual(control["proposals"], [])
        self.state(self.first)

    def test_conflicting_and_shared_evidence(self):
        for home in (self.first, self.second):
            self.call(home, "install")
        self.record(self.first, 1)
        args = ("record", "--item", "1", "--closed", TODAY, "--proof", "after-feedback", "--links")
        self.assertIn("different evidence", self.call(self.first, *args, "script-pass", code=1))
        error = self.call(self.first, *args, "TEST_SECRET", code=1)
        self.assertNotIn("TEST_SECRET", error)
        (self.second / STORE / "evidence").symlink_to(self.first / STORE / "evidence")
        self.assertIn("real directory", self.call(self.second, "run", "--as-of", TODAY, code=1))

    def test_identity_scope_and_members(self):
        self.call(self.first, "install")
        self.assertIn("bot ID", self.precheck(self.first, code=1, bot=SECOND))
        self.assertEqual(self.calls(), [])
        write_json(self.data, {"bots": {FIRST: {"first": page(SECOND, [work(SECOND, 1)])}}})
        self.assertIn("scope", self.precheck(self.first, code=1))
        write_json(self.first / "bot.json", {"id": FIRST, "members": [{}]})
        self.assertIn("shared members", self.precheck(self.first, code=1))
        self.assertEqual([args[2] for args in self.calls()], ["list"])

    def test_pagination_retry_unknown_and_isolation(self):
        for home in (self.first, self.second):
            self.call(home, "install")
        first, second, other = work(FIRST, 1), work(FIRST, 2), work(SECOND, 3)
        old = work(FIRST, 11, "2026-11-12")
        opened = work(FIRST, 12, status="planned", closedAt=None)
        shared = work(FIRST, 13, people=[{"accountId": "TEST_SECRET"}])
        cursor = f"{first['item']['lastActivityAt']}:1"
        data = {"bots": {FIRST: {"first": page(FIRST, [first], cursor),
                                 cursor: page(FIRST, [first, second, old, opened, shared])},
                         SECOND: {"first": page(SECOND, [other])}},
                "details": {"1": first, "2": second, "3": other}, "fail": 2}
        write_json(self.data, data)
        self.assertNotIn("TEST_SECRET", self.precheck(self.first, code=1))
        self.assertEqual(self.run_review(self.first)["intake"]["closedItems"], 0)
        data["fail"] = None
        write_json(self.data, data)
        first_run = self.precheck(self.first, code=3)
        self.assertEqual((first_run["unknownItems"], first_run["exitCode"]), (2, 3))
        self.assertEqual(self.precheck(self.first, code=3), first_run)
        self.assertEqual([args[3] for args in self.calls() if args[2] == "show"], ["1", "2", "1", "2"])
        self.assertEqual(self.precheck(self.second, code=3)["closedItems"], 1)
        snapshot = self.state(self.first)["intake.sqlite"]
        self.assertEqual(snapshot["mode"], 0o600)
        slot, revision, owner, rows = snapshot["rows"][0]
        self.assertEqual((slot, revision, owner, len(rows)), (1, 1, FIRST, 2))
        self.assertNotRegex(json.dumps(rows), "TEST_SECRET|private-uid")
        self.assertEqual(len(self.state(self.second)["intake.sqlite"]["rows"][0][3]), 1)

    def test_command_draft_and_post_apply_comparison(self):
        for home in (self.first, self.second):
            self.call(home, "install")
        steps = ["jq . first.json", "sort TEST_SECRET", "cmp scratch agreed", "shasum -c sums"]
        first = [work(FIRST, 101, commands=steps), work(FIRST, 102, commands=steps),
                 work(FIRST, 103, commands=[*steps, "curl $(touch SHOULD_NOT_EXIST)"])]
        second = [work(SECOND, 201, commands=steps),
                  work(SECOND, 202, commands=[steps[1], steps[0], *steps[2:]])]
        self.seed(first, second)
        self.assertEqual(self.precheck(self.first, TODAY, "--dry-run")["status"], "would-intake")
        self.assertEqual(self.run_review(self.first)["intake"]["closedItems"], 0)
        self.precheck(self.first)
        dry = self.run_review(self.first, TODAY, "--dry-run")
        self.assertEqual(dry["proposals"][0]["id"], PATTERN)
        self.assertFalse((self.first / "SHOULD_NOT_EXIST").exists())
        self.precheck(self.second, code=3)
        self.assertEqual(self.run_review(self.second)["proposals"], [])
        self.run_review(self.first)
        invocation = "node checks/verify-export.mjs"
        self.assertEqual(self.call(self.first, "applied", "--proposal", PATTERN, "--script", invocation,
                                   "--as-of", TODAY)["status"], "applied-recorded")
        observed = [invocation + " artifact.json", *steps[-2:]]
        self.seed([*first, work(FIRST, 105, LATER, observed), work(FIRST, 106, LATER, observed),
                   work(FIRST, 107, LATER, ["bash checks/other.sh artifact.json", *steps[-2:]])], second)
        self.precheck(self.first, LATER)
        comparison, = self.run_review(self.first, LATER)["comparisons"]
        self.assertEqual(comparison["before"]["metrics"]["manualItems"], 2)
        self.assertEqual(comparison["after"]["metrics"],
                         {"closedItems": 3, "unknownItems": 1, "comparableItems": 2,
                          "manualItems": 0, "scriptItems": 2})
        self.assertEqual(self.precheck(self.first, LATER, code=3)["status"], "no-op")
        self.state(self.first)

    def test_prose_review_abstention_and_privacy(self):
        first = [
            work(FIRST, 301, comments=["定員表を確認し、取消枠を空席に戻してから待機列の先頭に繰り上げを案内しました。"
                                       " https://example.invalid/TEST_SECRET"]),
            work(FIRST, 302, comments=["定員表でキャンセル分を反映し、待機列の順番を確かめて次の申込者に案内しました。"]),
            work(FIRST, 303, comments=["予約一覧と案内を確認し、設備点検を担当する人へ当番表と立会日を共有しました。",
                                       "設備点検に必要な鍵の受け渡しを確認しました。参加登録の変更はありません。"]),
            work(FIRST, 304, comments=["予約一覧と案内を確認し、備品を手配するために納品時刻と配送先を伝えました。",
                                       "備品の受け取り先と数量を納品書に追記しました。参加枠は変更していません。"]),
        ]
        second = [work(SECOND, 321, comments=[first[0]["events"][0]["data"]["text"]])]
        self.seed(first, second)
        self.assertEqual(self.precheck(self.second, TODAY, "--dry-run", code=3)["candidateGroupCount"], 0)
        self.assertFalse((self.second / STORE).exists())
        for home in (self.first, self.second):
            self.call(home, "install")
        scan = self.precheck(self.first, TODAY, "--dry-run")
        self.assertEqual((scan["itemsRead"], scan["unknownItems"], scan["candidateGroupCount"]), (4, 4, 2))
        self.assertNotRegex(json.dumps(scan), "TEST_SECRET|private-uid")
        self.assertEqual(self.precheck(self.first)["candidateGroups"], scan["candidateGroups"])
        self.assertEqual(self.precheck(self.first, code=3)["candidateGroupCount"], 2)
        self.assertEqual(self.precheck(self.second, code=3)["candidateGroupCount"], 0)
        pending = self.run_review(self.first)["candidateGroups"]
        self.assertEqual([group["itemCount"] for group in pending], [2, 2])
        for group in pending:
            args = ("inspect", "--group", group["id"], "--as-of", TODAY)
            self.assertIn("own context", self.call(self.first, *args, code=1, caller=SECOND))
            self.assertIn("candidate group", self.call(self.second, *args, code=1))
            read = self.call(self.first, *args)
            self.assertNotRegex(json.dumps(read), "TEST_SECRET|private-uid")
            decision = ("decide", "--group", group["id"], "--as-of", TODAY)
            if "待機列" in json.dumps(read, ensure_ascii=False):
                proposal = (*decision, "--kind", "skill", "--refs", ",".join(group["refs"]),
                            "--summary", "取消枠の優先順を2件で確認した", "--change", "案内前の照合を追加する",
                            "--verify", "残席と満席の合成例で確認する")
                self.assertEqual(self.call(self.first, *proposal)["outcome"], "proposal")
                self.assertEqual(self.call(self.first, *proposal)["status"], "already-decided")
                self.call(self.first, "applied", "--proposal", group["id"], "--as-of", TODAY,
                          "--synthetic-cases", "2", "--before-pass", "1", "--after-pass", "2")
            else:
                self.assertEqual(self.call(self.first, *decision, "--abstain", "different-goals")["outcome"], "abstention")
                self.assertIn("saved proposal", self.call(self.first, "applied", "--proposal", group["id"],
                                                         "--as-of", TODAY, code=1))
        result = self.run_review(self.first)
        self.assertEqual(result["reviewDecisions"], {"proposals": 1, "abstentions": 1})
        self.assertEqual(result["comparisons"][0]["afterPassed"], 2)
        self.assertEqual(self.precheck(self.first, code=3)["exitCode"], 3)
        saved = self.state(self.first)
        self.assertNotRegex(json.dumps(saved["intake.sqlite"], ensure_ascii=False), "定員表|設備点検|TEST_SECRET")

    def test_ambiguous_owner_metadata_and_unicode_path_redaction(self):
        note = "申込数と定員を照合して待機順を確認し、取消分について繰り上げ案内を準備しました。"
        rows = [work(FIRST, number, comments=[note + "\ufeff/private/TEST_SECRET.txt"])
                for number in (341, 342, 343, 344)]
        rows[2]["events"].insert(0, {"actor": {"kind": "owner", "person": {}}})
        rows[3]["events"][-1]["data"]["forced"] = {}
        self.seed(rows)
        self.call(self.first, "install")
        summary = self.precheck(self.first)
        self.assertEqual((summary["itemsRead"], summary["closedItems"]), (4, 3))
        group, = summary["candidateGroups"]
        self.assertEqual(group["itemCount"], 2)
        review = self.call(self.first, "inspect", "--group", group["id"], "--as-of", TODAY)
        self.assertNotIn("TEST_SECRET", json.dumps(review))
        self.assertEqual(len(review["items"]), 2)

    def test_prose_list_layout_after_long_blank_run(self):
        note = "申込数と定員を照合して待機順を確認し、取消分について繰り上げ案内を準備しました。"
        self.seed([
            work(FIRST, 351, comments=[note + "\n" * 50_000 + "結果を確認しました。\u2028\ufeff 2. 照合する"]),
            work(FIRST, 352, comments=[note + "\r\t• 状態を確認する"]),
            work(FIRST, 353, comments=[note + "\n状態を確認する"]),
        ])
        self.call(self.first, "install")
        group, = self.precheck(self.first)["candidateGroups"]
        self.assertEqual(group["itemCount"], 2)

    def test_prose_review_redacts_code_runs_and_delimited_paths(self):
        note = "申込数と定員を照合して待機順を確認し、取消分について繰り上げ案内を準備しました。"
        self.seed([
            work(FIRST, 361, comments=[note + " `pin=alpha` ``pin=`bravo` end`` ````pin=charlie ``` pin=delta````"]),
            work(FIRST, 362, comments=[note + " (/private/example-a) 「/private/example-b」"
                                       " file=/private/example-c \"C:\\private\\example-d\" /private/example-e 全件確認済み"]),
        ])
        self.call(self.first, "install")
        group, = self.precheck(self.first)["candidateGroups"]
        review = self.call(self.first, "inspect", "--group", group["id"], "--as-of", TODAY)
        self.assertCountEqual([item["excerpts"] for item in review["items"]], [
            [note + " [code] [code] [code]"],
            [note + ' ([path] 「[path] file=[path] "[path] [path] 全件確認済み'],
        ])

    def test_prose_review_omits_oversized_comment_before_redaction(self):
        note = "申込数と定員を照合して待機順を確認し、取消分について繰り上げ案内を準備しました。"
        oversized = note + " pin=" + "a" * 40_000
        self.seed([work(FIRST, 371, comments=[oversized]), work(FIRST, 372, comments=[note])])
        self.call(self.first, "install")
        group, = self.precheck(self.first)["candidateGroups"]
        review = self.call(self.first, "inspect", "--group", group["id"], "--as-of", TODAY)
        self.assertCountEqual([item["excerpts"] for item in review["items"]], [
            ["[omitted: comment too long]"], [note],
        ])

    def test_prose_review_redacts_code_with_asymmetric_backticks(self):
        note = "申込数と定員を照合して待機順を確認し、取消分について繰り上げ案内を準備しました。"
        self.seed([
            work(FIRST, 381, comments=[note + " `pin=echo`` 照合済み"]),
            work(FIRST, 382, comments=[note + " `pin=foxtrot `` pin=golf` 照合済み"]),
        ])
        self.call(self.first, "install")
        group, = self.precheck(self.first)["candidateGroups"]
        review = self.call(self.first, "inspect", "--group", group["id"], "--as-of", TODAY)
        self.assertEqual([item["excerpts"] for item in review["items"]], [[note + " [code] 照合済み"]] * 2)

    def test_doctor_canonical_cache_and_version_drift(self):
        codex, claude = self.root / "codex", self.root / "claude"
        env = {"PATH": str(self.bin), "HOME": str(self.root), "CODEX_HOME": str(codex),
               "CLAUDE_CONFIG_DIR": str(claude), "DOCTOR_FIXTURE": str(self.root)}
        missing = self.call(self.root, "doctor", env=env, code=1)
        self.assertEqual([part["status"] for part in missing["hosts"].values()],
                         ["cli-unavailable", "missing", "cli-unavailable"])
        plugin = "pstack-orca"
        plugin_id = f"{plugin}@{plugin}"
        suffix = Path(f"plugins/cache/{plugin}/{plugin}/0.1.5")
        codex_path, claude_path = codex / suffix, claude / suffix
        agy_path = self.root / ".gemini/config/plugins" / plugin
        for host, path, version, manifest in [
            ("codex", codex_path, "0.1.5", ".claude-plugin/plugin.json"),
            ("claude", claude_path, "0.1.5", ".claude-plugin/plugin.json"),
            ("agy", agy_path, "0.1.0", "plugin.json"),
        ]:
            entry = {"name": plugin, "enabled": True, "installed": True, "version": version, "path": str(path)}
            write_json(path / manifest, {"name": plugin, "version": version})
            for name in ("poteto-mode", "reflect", "brainmaxxing-ruminate", "brainmaxxing-meditate",
                         "principle-build-the-lever", "principle-encode-lessons-in-structure"):
                write_json(path / "skills" / name / "SKILL.md", "synthetic")
            for asset in ("docs/harness/runtime.md", "skills/poteto-mode/worker.md",
                          "vendor/lauren/brainmaxxing/.agents/skills/ruminate/SKILL.md",
                          "vendor/lauren/brainmaxxing/.agents/skills/meditate/SKILL.md"):
                write_json(path / asset, "synthetic")
            if host != "claude":
                write_json(self.root / (host + ".json"), {"installed": [entry]} if host == "codex" else [entry])
                fake = self.bin / host
                fake.write_text(f'#!/bin/sh\n/bin/cat "$DOCTOR_FIXTURE/{host}.json"\n')
                fake.chmod(0o700)

        def registry(path):
            write_json(claude / "plugins/installed_plugins.json",
                       {"plugins": {plugin_id: [{"installPath": str(path), "version": "0.1.5", "scope": "user"}]}})

        registry(claude_path)
        write_json(claude / "plugins/known_marketplaces.json", {plugin: {}})
        write_json(claude / "settings.json", {"enabledPlugins": {plugin_id: True}})
        ready = self.call(self.root, "doctor", env=env)
        self.assertTrue(ready["versionDrift"])
        canonical = self.root / "shared-plugin-copy"
        alias = self.root / "registered-plugin-alias"
        claude_path.rename(canonical)
        claude_path.symlink_to(canonical)
        alias.symlink_to(canonical)
        registry(alias)
        self.assertEqual(self.call(self.root, "doctor", env=env), ready)
        registry(codex_path)
        (codex_path / "skills/reflect/SKILL.md").unlink()
        incomplete = self.call(self.root, "doctor", env=env, code=1)
        self.assertEqual(incomplete["hosts"]["claude"]["status"], "registered-path-unverified")
        self.assertEqual(incomplete["hosts"]["codex"]["missingCapabilities"], ["reflect"])


if __name__ == "__main__":
    unittest.main()
