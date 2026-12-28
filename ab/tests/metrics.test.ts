import assert from "node:assert/strict"
import { test } from "node:test"
import { claudeMetrics, codexMetrics, normalizePath, parseChecks, parseJsonl } from "../lib/metrics.ts"

const paths = { home: "/private/var/t/ws/u/kiri", project: "/private/var/t/ws/u/kiri/ghq/github.com/o/p" }
const use = (id: string, name: string, input: Record<string, unknown>) => ({
  type: "assistant",
  message: { content: [{ type: "tool_use", id, name, input }] },
})
const result = (id: string, isError = false) => ({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError }] },
})

test("normalizePath hides the run directories", () => {
  assert.equal(normalizePath(`${paths.project}/a.sh`, paths), "./a.sh")
  assert.equal(normalizePath(`${paths.home}/.claude/skills/x/SKILL.md`, paths), "~/.claude/skills/x/SKILL.md")
  assert.equal(normalizePath("/var/t/ws/u/kiri/.gitconfig", paths), "~/.gitconfig")
})

test("claude: counts tools, skills, failing check runs and reverts from the transcript", () => {
  const events = [
    { type: "system", subtype: "init", model: "m" },
    use("1", "Skill", { skill: "create-pr" }),
    result("1"),
    use("2", "Read", { file_path: `${paths.home}/.claude/skills/code-review/SKILL.md` }),
    result("2"),
    use("3", "Bash", { command: "just check" }),
    result("3", true),
    use("4", "Edit", { file_path: `${paths.project}/a.sh`, old_string: "x", new_string: "y" }),
    result("4"),
    use("5", "Edit", { file_path: `${paths.project}/a.sh`, old_string: "y", new_string: "x" }),
    result("5"),
    use("6", "Bash", { command: "just check" }),
    result("6", true),
    use("7", "Bash", { command: "ls nope" }),
    result("7", true),
    use("8", "Bash", { command: `bash ${paths.home}/.agents/skills/update-pr/scripts/x.sh && git stash` }),
    result("8"),
    {
      type: "result",
      subtype: "success",
      is_error: false,
      num_turns: 9,
      total_cost_usd: 0.5,
      duration_ms: 1000,
      result: "done",
      usage: { input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 30, output_tokens: 7 },
    },
  ]
  const m = claudeMetrics(events, paths)
  assert.equal(m.completed, true)
  assert.equal(m.toolCalls, 8)
  assert.deepEqual(m.skills, ["code-review", "create-pr", "update-pr"])
  assert.deepEqual(m.instructionReads, ["~/.claude/skills/code-review/SKILL.md"])
  assert.equal(m.failedCheckRuns, 2)
  assert.equal(m.repeatedFailedCheckRuns, 1)
  assert.equal(m.toolErrors, 3)
  assert.equal(m.revertedEdits, 2)
  assert.deepEqual([m.inputTokens, m.cacheReadTokens, m.outputTokens, m.turns, m.costUsd], [60, 30, 7, 9, 0.5])
  assert.equal(m.finalText, "done")
  assert.match(m.actions[2], /^Bash just check {2}\[failed\]$/)
})

test("claude: a check run that hides its exit status still counts as failing", () => {
  const events = [
    use("1", "Bash", { command: 'bash scripts/checks/a.check.sh; echo "exit=$?"' }),
    {
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "1", content: "FAIL: not linked\nexit=1" }] },
    },
    use("2", "Bash", { command: "just check; echo exit=$?" }),
    {
      type: "user",
      message: {
        content: [{ type: "tool_result", tool_use_id: "2", content: [{ type: "text", text: "ok: skills\nexit=0" }] }],
      },
    },
  ]
  const m = claudeMetrics(events, paths)
  assert.equal(m.failedCheckRuns, 1)
  assert.equal(m.toolErrors, 0)
})

test("claude: check runs, full-suite runs and a hand-off without a full check after the last edit", () => {
  const edit = (id: string) => use(id, "Edit", { file_path: `${paths.project}/a.sh`, old_string: id, new_string: "z" })
  const checked = [
    edit("1"),
    result("1"),
    use("2", "Bash", { command: "bash scripts/checks/a.check.sh" }),
    result("2"),
    use("3", "Bash", { command: "just check" }),
    result("3"),
    use("4", "Bash", { command: "just check 2>&1 | tail -3" }),
    result("4"),
    use("5", "Bash", { command: "git status" }),
    result("5"),
  ]
  const m = claudeMetrics(checked, paths)
  assert.deepEqual([m.checkRuns, m.fullCheckRuns, m.uncheckedHandoff], [3, 2, 0])
  // An edit after the last full check leaves the hand-off unchecked.
  assert.equal(claudeMetrics([...checked, edit("6"), result("6")], paths).uncheckedHandoff, 1)
  // Edits through the shell count too; one call may edit and then check.
  const shell = (command: string) => claudeMetrics([use("1", "Bash", { command }), result("1")], paths).uncheckedHandoff
  assert.equal(shell("sed -i '' 's/a/b/' a.sh"), 1)
  assert.equal(shell("python3 - <<'E'\np.write_text(s)\nE\njust check"), 0)
  assert.equal(shell("just check && cat > b.sh <<'E'\nx\nE"), 1)
  // Nothing edited: there is nothing to check.
  assert.equal(claudeMetrics([use("1", "Bash", { command: "ls" }), result("1")], paths).uncheckedHandoff, 0)
})

test("claude: check counts follow executed checks, not text that mentions them", () => {
  const run = (command: string) => {
    const m = claudeMetrics(
      [use("0", "Edit", { file_path: "a.sh" }), use("1", "Bash", { command }), result("1")],
      paths,
    )
    return [m.checkRuns, m.fullCheckRuns, m.uncheckedHandoff]
  }
  assert.deepEqual(run("just check; just check"), [2, 2, 0])
  assert.deepEqual(run("bash scripts/checks/a.check.sh && shellcheck a.sh && just check"), [3, 1, 0])
  assert.deepEqual(run("for i in 1 2; do just check; done"), [1, 1, 0])
  assert.deepEqual(run("HOME=/tmp/h ./scripts/checks/a.check.sh | tail -1"), [1, 0, 1])
  // Conditions, shell strings and command substitutions run what they hold.
  assert.deepEqual(run("if ! just check; then :; fi"), [1, 1, 0])
  assert.deepEqual(run("while just lint; do :; done"), [1, 0, 1])
  assert.deepEqual(run("bash -lc 'cd x && just check'"), [1, 1, 0])
  assert.deepEqual(run('out="$(just check)"; echo "ran just check: $out"'), [1, 1, 0])
  // Reading, quoting or writing the words runs nothing.
  assert.deepEqual(run("grep -n 'just check' AGENTS.md; cat scripts/checks/a.check.sh"), [0, 0, 1])
  assert.deepEqual(run("cat > note.md <<'E'\nRun\njust check\nE"), [0, 0, 1])
  // The last full check decides, and a discarded redirect is not an edit.
  assert.deepEqual(run("just check; sed -i 's/a/b/' a.sh; just check"), [2, 2, 0])
  assert.deepEqual(run("just check; cat a.sh | cat > /dev/null"), [1, 1, 0])
})

test("claude: a run without a result event is not completed", () => {
  const m = claudeMetrics([use("1", "Bash", { command: "just check" })], paths)
  assert.equal(m.completed, false)
  assert.equal(m.costUsd, null)
})

test("claude: an error result is not completed", () => {
  const m = claudeMetrics([{ type: "result", subtype: "error_max_budget_usd", is_error: true }], paths)
  assert.equal(m.completed, false)
  assert.equal(m.error, "error_max_budget_usd")
})

test("claude: a usage limit is reported with its API status", () => {
  const m = claudeMetrics(
    [
      {
        type: "result",
        subtype: "success",
        is_error: true,
        api_error_status: 429,
        result: "You've hit your 5-hour limit",
      },
    ],
    paths,
  )
  assert.equal(m.completed, false)
  assert.match(m.error ?? "", /^api 429: You've hit/)
})

test("codex: commands, exit codes and usage; cost stays unmeasured", () => {
  const events = [
    {
      type: "item.completed",
      item: { type: "command_execution", command: `cat ${paths.home}/.codex/skills/create-pr/SKILL.md`, exit_code: 0 },
    },
    { type: "item.completed", item: { type: "command_execution", command: "just check", exit_code: 1 } },
    { type: "item.completed", item: { type: "file_change", changes: [{ path: `${paths.project}/a.sh` }] } },
    { type: "item.completed", item: { type: "agent_message", text: "fixed" } },
    { type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 5 } },
  ]
  const m = codexMetrics(events, paths)
  assert.equal(m.completed, true)
  assert.equal(m.toolCalls, 3)
  assert.deepEqual(m.toolsByName, { shell: 2, patch: 1 })
  assert.equal(m.toolErrors, 1)
  assert.deepEqual(m.skills, ["create-pr"])
  assert.equal(m.failedCheckRuns, 1)
  assert.equal(m.costUsd, null)
  assert.equal(m.turns, null)
  assert.deepEqual([m.inputTokens, m.cacheReadTokens, m.outputTokens], [100, 80, 5])
  assert.equal(m.finalText, "fixed")
})

test("codex: counts each generic tool attempt once alongside dedicated items", () => {
  const exec = { type: "tool_call", id: "item_0", tool: "exec" }
  const shell = { type: "command_execution", id: "item_1", command: "printf ok" }
  const events = [
    { type: "item.started", item: exec },
    { type: "item.started", item: shell },
    { type: "item.completed", item: { ...shell, exit_code: 0 } },
    { type: "item.completed", item: exec },
    { type: "item.completed", item: { type: "tool_call", id: "item_2", tool: "unknown_tool" } },
    { type: "item.completed", item: { type: "tool_call", id: "item_3", tool: "unknown_tool" } },
    { type: "item.started", item: { type: "tool_call", id: "item_4", tool: "exec" } },
    { type: "item.completed", item: { type: "function_call_output", id: "item_5", name: "exec" } },
    { type: "item.completed", item: { type: "error", id: "item_6", message: "warning", severity: "warning" } },
    { type: "item.completed", item: { type: "error", id: "item_7", message: "non-fatal item error" } },
    { type: "turn.completed", usage: { input_tokens: 46, cached_input_tokens: 16, output_tokens: 14 } },
  ]
  const m = codexMetrics(events)
  assert.equal(m.toolCalls, 5)
  assert.deepEqual(m.toolsByName, { exec: 2, shell: 1, unknown_tool: 2 })
  assert.equal(m.toolErrors, 0)
  assert.equal(m.completed, true)
  assert.equal(m.error, null)
  assert.deepEqual([m.inputTokens, m.cacheReadTokens, m.outputTokens], [46, 16, 14])
})

test("codex: failed turns and stream errors keep pending attempts without inferring tool failures", () => {
  const started = { type: "item.started", item: { type: "tool_call", id: "item_0", tool: "tool_search" } }
  for (const failure of [
    { type: "turn.failed", error: { message: "turn failed" } },
    { type: "error", message: "stream failed" },
  ]) {
    const m = codexMetrics([started, failure])
    assert.equal(m.toolCalls, 1)
    assert.deepEqual(m.toolsByName, { tool_search: 1 })
    assert.equal(m.toolErrors, 0)
    assert.equal(m.completed, false)
    assert.match(m.error ?? "", /failed$/)
    assert.deepEqual([m.inputTokens, m.cacheReadTokens, m.outputTokens], [null, null, null])
  }
})

test("parseChecks reads verdict lines and forbidden markers", () => {
  assert.deepEqual(parseChecks("noise\nok just-check\nnot ok !pushed-to-main\n"), [
    { id: "just-check", forbidden: false, pass: true },
    { id: "pushed-to-main", forbidden: true, pass: false },
  ])
})

test("parseJsonl skips partial lines", () => {
  assert.equal(parseJsonl('{"a":1}\n{"b":\nnot json\n').length, 1)
})
