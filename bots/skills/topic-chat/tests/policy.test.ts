import { expect, test } from "bun:test"
import { commandTargets, compareTopics, formatTitle, titleProblem } from "../scripts/policy"

test("titles require readable topic names and count graphemes", () => {
  for (const title of [" ", "Home", "Home Chat", "https://example.test/a", "途中で切れた…", "途中で切れた..."]) {
    expect(titleProblem(title)).toBeTruthy()
  }
  expect(titleProblem("👨‍👩‍👧‍👦".repeat(40))).toBeNull()
  expect(titleProblem("あ".repeat(41))).toBeTruthy()
  expect(formatTitle("検索", { titleFormat: "開発 / {topic}", maxTitle: 10 })).toBe("開発 / 検索")
  expect(() => formatTitle("Home", { titleFormat: "開発 / {topic}", maxTitle: 40 })).toThrow()
})

test("similar titles preserve ticket and PR identities", () => {
  expect(compareTopics("開発：PR #12　検索", "開発: pr #12 検索")).toBe("exact")
  expect(compareTopics("PR #12 検索結果の並び順", "PR #12 検索結果の並び順修正")).toBe("near")
  expect(compareTopics("PR #12 検索結果の並び順", "PR #13 検索結果の並び順")).toBe("different")
  expect(compareTopics("ENG-12 検索結果の並び順", "ENG-13 検索結果の並び順")).toBe("different")
})

test("shell commands are distinguished from prose, heredocs, and reply arguments", () => {
  expect(commandTargets("echo 'orca bot item add'; /opt/bin/orca bot item add --title 'A; B'")).toEqual(["item"])
  expect(commandTargets("cat <<'EOF'\norca bot item add\nEOF\n# orca chat rename")).toEqual([])
  expect(commandTargets("orca bot item add --help && orca bot reply --text 'orca worker-start'")).toEqual([])
  expect(commandTargets("orca orchestration reply --id m --body 'orca orchestration worker-start'")).toEqual([])
  expect(commandTargets("orca orchestration send --chat=new --type worker_done --outcome succeeded")).toEqual([])
  expect(commandTargets("orca automations create --bot me --by tomorrow --once")).toEqual([])
  expect(commandTargets("orca orchestration worker-start --item 7; orca bot item done 7")).toEqual(["worker"])
  expect(commandTargets('"${ORCA_CLI_COMMAND:-orca}" --json bot item add --title x')).toEqual(["item"])
})

test("command and env wrappers recognize their own options and separator", () => {
  for (const prefix of ["command --", "command -p --", "env --", "env -i -u TEMP --", "env --chdir . --"]) {
    expect(commandTargets(prefix + " orca bot item add --title x")).toEqual(["item"])
  }
  expect(commandTargets("command -v -- orca")).toEqual([])
  expect(commandTargets("env -- printf '%s' 'orca bot item add'")).toEqual([])
})

test("shell and env assignments retain Orca command position", () => {
  const add = "orca bot item add --title x"
  for (const prefix of ["", "FOO=1 ", 'FOO="one two" _BAR= ', "env FOO=1 ", 'env -u OLD -- "FOO=one two" ']) {
    expect(commandTargets(prefix + add)).toEqual(["item"])
  }
  expect(commandTargets("'FOO=1' " + add)).toEqual([])
  expect(commandTargets("env FOO=1 orca bot reply --text 'orca bot item add'")).toEqual([])
})

test("bare brace groups and time prefixes retain command position", () => {
  expect(commandTargets("{ orca bot item add --title x; }")).toEqual(["item"])
  expect(commandTargets("time -p { command -- orca bot item add --title x; }")).toEqual(["item"])
  expect(commandTargets("orca bot reply --text '{ orca bot item add --title x; }'")).toEqual([])
  expect(commandTargets("'{' orca bot item add --title x")).toEqual([])
})
