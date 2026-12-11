---
name: graph-context
disable-model-invocation: true
description: Render every local agent conversation in a time range (Orca chats, bots, workers, Claude Code and Codex subagents, Antigravity, OpenCode) as one zoomable graph showing who dispatched or messaged whom and what each turn's context window held. Use to see agent-to-agent flow or find what filled a context.
---

# Graph context

Serve the board and pick periods from its calendar:

```bash
bun "<skill directory>/scripts/serve.ts" --open                     # first view: the last 24 hours
bun "<skill directory>/scripts/serve.ts" --from 2026-12-11 --open   # first view: that day until now
```

It listens on `http://127.0.0.1:4823/` (`--port`; taken ports fall back to a free one) and collects again for each period chosen in the header. Leave it running while the board is open.

For a file to keep, write one self-contained HTML instead; its calendar then only narrows within the collected range:

```bash
bun "<skill directory>/scripts/collect.ts" --last 6h --open
bun "<skill directory>/scripts/collect.ts" --from "2026-12-10 09:00" --to 2026-12-10 --out /tmp/board.html
```

Times are local. A bare date in `--to` means the end of that day; with no range the last 24 hours are used. `collect.ts` writes to `~/.cache/graph-context/<from>_<to>.html` by default and prints counts, warnings and the path; `--json <file>` also writes the graph. `--help` on either lists the source-directory overrides.

The board holds transcript text, prompts and tool output. Keep it local: do not publish, upload or attach it unless the owner asks for that file to be shared.

## Reading the board

- Each card is a session; each row is a turn with its context bar. Edges run from the sending turn to the turn they started: dispatch, worker report, question, handoff, status, subagent and its return.
- Drag the background to pan, drag a card to move it, wheel or pinch to zoom, `f` or double-click to fit. The header filters by period (calendar) and by provider; ⌥-click a provider to show only it. Click a card, turn or edge for its detail; `Esc` closes it. From the keyboard: `Tab` moves between cards, arrows through a card's rows, `Enter` opens, `Shift+1` fits, `Shift+0` goes to 100%.
- Bar segments: the session's base context (system prompt, persona, instructions, skills, tools, MCP, memory, environment), earlier turns, then what this turn added. `≈` marks estimates; usage numbers are measured. The gap between them shows as unattributed.

## When something is missing

Sources, decomposition rules and how mail addresses map to sessions are in [references/sources.md](references/sources.md). Antigravity and OpenCode turns come from Orca's journal, so they have usage and tool calls but no base-context breakdown. Messages whose other end is outside the range are counted in the warnings, not drawn.

The graph shape both halves share is `scripts/lib/contract.ts`. Tests: `bash "<skill directory>/tests/collect.test.sh"`.
