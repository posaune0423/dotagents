import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { createInterface } from "node:readline"
import { isatty } from "node:tty"

const kind = basename(Bun.main)
const args = Bun.argv.slice(2)
const root = join(import.meta.dir, "..")
const commit = "a".repeat(40)
const log = (entry: object) => appendFileSync(join(root, "effects.log"), JSON.stringify(entry) + "\n")
const emit = (value: object) => console.log(JSON.stringify(value))

if (kind === "orca") {
  if (args[0] === "agent" && args[1] === "show") {
    emit({ ok: true, result: { kind: "chat", orcaSessionId: args[2].replace(/^orca_session_id:/, "") } })
  } else if (args[0] === "agent" && args[1] === "send") {
    log({ kind: "wake", chat: args[2], body: args[3] })
    emit({ ok: true, result: { requestId: "wake-once" } })
  } else if (args[2] === "show") {
    emit({
      ok: true,
      result: {
        item: { number: 1250, uid: "item-id", owner: { botId: "public-bot-id" }, chat: { id: "chat-fixture" } },
      },
    })
  } else if (args[2] === "comment") {
    log({ kind: "notify", item: args[3], body: await Bun.stdin.text() })
    if (existsSync(join(root, "drop-receipt"))) process.exit(21)
    emit({ ok: true })
  } else process.exit(22)
} else if (kind === "browse") {
  const url = "https://claude.ai/code/session_01HJKLMNOPQRSTUVWXYZ"
  const openTab = existsSync(join(root, "open-browser-tab"))
  if (args[0] === "status") {
    emit({ extension: { browsers: [{ id: "fixture-chrome", connected: true }] } })
  } else if (args[0] === "tabs") {
    if (args[1] === "--json" && openTab) {
      const tab = JSON.parse(args[2])
      if (
        tab.action !== "new" ||
        tab.browser !== "fixture-chrome" ||
        tab.windowOf !== 1234 ||
        tab.url !== url ||
        tab.readOnly !== true ||
        JSON.stringify(tab.allowedOrigins) !== '["https://claude.ai"]'
      )
        process.exit(27)
      writeFileSync(join(root, "opened-tab"), tab.id)
      log({ kind: "browse-open" })
      emit({ browser: tab.browser, window: 123, tab: 456, url })
    } else if (args[1] === "close" && openTab) {
      if (args[2] !== "--tab" || args[3] !== readFileSync(join(root, "opened-tab"), "utf8")) process.exit(27)
      log({ kind: "browse-close" })
      emit({ closed: 1 })
    } else {
      const tab = openTab ? { tab: 1234, url: "https://claude.ai/code" } : { tab: 456, url }
      emit({ tabs: [{ browser: "fixture-chrome", window: 123, ...tab }] })
    }
  } else if (args[0] === "execute" && args[2] === "456") {
    const script = args.at(-1) ?? ""
    const target = JSON.parse(script.slice(script.lastIndexOf(', {"url":') + 2, -2))
    if (target.url !== url) process.exit(27)
    const rendered = join(root, "rendered-claude-result")
    const mode = existsSync(rendered) ? readFileSync(rendered, "utf8") : ""
    const answer = {
      repo: "owner/public-repo",
      commit: mode === "wrong-commit" ? "b".repeat(40) : commit,
      taskStatus: mode ? "succeeded" : "refused",
      resultKey: !mode && existsSync(join(root, "wrong-turn")) ? "unrelated" : target.resultKey,
      result: mode ? '日本語の“引用”と "ASCII"\n公開fixture' : "Public answer",
    }
    const renderedResult = mode === "curved-result" ? "“公開fixture”" : JSON.stringify(answer.result)
    const mixed =
      `{“repo”:“${answer.repo}”,“commit”:“${answer.commit}”,“taskStatus”:“${answer.taskStatus}”,` +
      (mode === "duplicate-key" || mode === "conflicting" ? "“resultKey”:“unrelated”," : "") +
      `“resultKey”:“${mode === "wrong-key" ? "unrelated" : answer.resultKey}”,` +
      `“result”:${mode === "wrong-key" ? JSON.stringify(target.resultKey) : renderedResult}}`
    const block = {
      tagName: mode ? "P" : "PRE",
      innerText: mode ? mixed : `JSON\nCopy\n${JSON.stringify(answer)}`,
      getClientRects: () => [true],
      closest: () => (mode === "streaming" ? {} : null),
      querySelector: (selector: string) =>
        !mode && selector === "code" ? { innerText: JSON.stringify(answer), getClientRects: () => [true] } : null,
    }
    const request = { ...block, innerText: target.resultKey, compareDocumentPosition: () => 4 }
    const link = { ...block, href: url, innerText: "Fixture · 入力待ち" }
    const compact = mode.startsWith("compact-")
    const state = mode.slice("compact-".length)
    const button = (label: string, ancestor?: { getAttribute: (name: string) => string | null }) => ({
      innerText: label,
      getAttribute: (name: string) => (name === "aria-label" ? label : null),
      getClientRects: () => [true],
      closest: (selector: string) => (selector === "[data-turn-key]" ? (ancestor ?? null) : null),
    })
    const turn = { getAttribute: (name: string) => (name === "data-turn-key" ? "answer" : null) }
    const earlierTurn = { getAttribute: () => "earlier" }
    const completion = {
      ...block,
      closest: (selector: string) => (selector === "[data-turn-key]" ? turn : null),
      getAttribute: () => null,
    }
    const heading = {
      ...completion,
      innerText: `Claude の応答： ツール実行 ${target.resultKey}`.padEnd(203, "見"),
      getAttribute: (name: string) =>
        name === "data-is-streaming" && state !== "no-done-marker" ? String(state === "streaming") : null,
      closest: (selector: string) => {
        if (state === "streaming" && selector.includes('[data-is-streaming="true"]')) return turn
        return completion.closest(selector)
      },
    }
    const compactJSON = mixed.replace(JSON.stringify(answer.result), '""')
    const compactResult = {
      ...completion,
      compareDocumentPosition: () => (state === "earlier-tool-action" ? 2 : 4),
      innerText: compactJSON
        .replace('""', '"' + "結".repeat(1300 - compactJSON.length) + '"')
        .replace(
          `“resultKey”:“${target.resultKey}”`,
          `“resultKey”:“${state === "other-key" ? "unrelated" : target.resultKey}”`,
        ),
    }
    const compactDocument = {
      querySelectorAll(selector: string) {
        if (compact) {
          if (selector === 'a[aria-current="page"]') {
            return [
              {
                ...link,
                href: state === "wrong-url" ? url + "-other" : url,
                innerText: state === "running-sidebar" ? "Fixture · 実行中" : "題".repeat(75) + "…",
              },
            ]
          }
          if (selector === '[data-testid="user-message"]') {
            const current = { ...request, innerText: target.resultKey.padEnd(2312, "依") }
            return state === "old-request" ? [current, { ...request, innerText: "new request" }] : [current]
          }
          if (selector === '[data-testid="assistant-message"]') {
            if (state === "pending-fragment") {
              const pending = {
                ...completion,
                getAttribute: (name: string) => (name === "data-is-streaming" ? "true" : null),
                closest: (selector: string) =>
                  selector.includes('[data-is-streaming="true"]') ? turn : completion.closest(selector),
              }
              return [heading, completion, pending]
            }
            return [heading, completion]
          }
          if (selector === '[data-testid="assistant-message"] :is(p, pre)') {
            return state === "multiple" ? [compactResult, { ...compactResult }] : [compactResult]
          }
          if (selector === '[contenteditable="true"]') return state === "no-composer" ? [] : [button("")]
          if (selector === '[role="alertdialog"], [aria-modal="true"]') return state === "modal" ? [button("")] : []
          if (selector === "button") {
            const controls = state === "no-voice" ? [] : [button("Voice input")]
            if (state !== "no-action")
              controls.push(button("Copy response", state === "other-turn-action" ? earlierTurn : turn))
            if (state === "approval") controls.push(button("Allow once"))
            if (state === "stop") controls.push(button("Stop generation"))
            return controls
          }
          return []
        }
        if (selector.startsWith("a[")) return [link]
        if (selector.includes("user-message")) return [request]
        if (selector.includes("assistant-message")) {
          if (mode === "multiple") return [block, { ...block }]
          if (mode === "conflicting") return [{ ...block, innerText: JSON.stringify(answer) }, block]
          if (mode === "mixed") return [block, { ...block, innerText: `Hook reports ${answer.resultKey}.` }]
          if (mode === "partial") {
            return [{ ...block, innerText: JSON.stringify({ resultKey: answer.resultKey, result: "partial" }) }]
          }
          return [block]
        }
        return []
      },
    }
    const transcriptDocument = () => {
      class Element {
        parentElement: Element | null = null
        children: Element[] = []
        constructor(
          readonly tagName: string,
          readonly attrs: Record<string, string>,
          readonly innerText = "",
          readonly shown = true,
        ) {}
        append(...children: Element[]) {
          for (const child of children) child.parentElement = this
          this.children.push(...children)
        }
        get lastElementChild(): Element | null {
          return this.children.at(-1) ?? null
        }
        get previousElementSibling(): Element | null {
          const siblings = this.parentElement?.children ?? []
          return siblings[siblings.indexOf(this) - 1] ?? null
        }
        getAttribute(name: string) {
          return this.attrs[name] ?? null
        }
        getClientRects() {
          return this.shown ? [true] : []
        }
        matches(selector: string) {
          return selector.split(",").some(part => {
            const rule = part.trim()
            const attribute = rule.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/)
            if (attribute) {
              const value = this.getAttribute(attribute[1])
              return attribute[2] === undefined ? value !== null : value === attribute[2]
            }
            return this.tagName.toLowerCase() === rule
          })
        }
        closest(selector: string): Element | null {
          return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null)
        }
        descendants(): Element[] {
          return this.children.flatMap(child => [child, ...child.descendants()])
        }
        querySelectorAll(selector: string) {
          return this.descendants().filter(node =>
            selector === '[data-testid="assistant-message"] :is(p, pre)'
              ? node.matches("p, pre") && node.closest('[data-testid="assistant-message"]')
              : node.matches(selector),
          )
        }
        compareDocumentPosition(other: Element) {
          const ordered = [root, ...root.descendants()]
          return ordered.indexOf(this) < ordered.indexOf(other) ? 4 : 2
        }
      }
      const div = (testId: string, attrs: Record<string, string> = {}, value = "") =>
        new Element("DIV", { "data-testid": testId, ...attrs }, value)
      const root = new Element("HTML", {})
      const sizer = div("transcript-sizer")
      const rows = div("transcript-rows")
      const requestRow = div("transcript-row", { "data-article-part": "only", "data-perf-row-streaming": "false" })
      const firstRow = div("transcript-row", {
        "data-article-part": "first",
        "data-article-key": mode === "tail-wrong-article-key" ? "older" : "answer",
        "data-perf-row-streaming": "false",
        ...(mode === "tail-duplicate-last-row" ? { "data-last-message": "true" } : {}),
      })
      const lastRow = div("transcript-row", {
        "data-article-part": mode === "tail-wrong-part" ? "first" : "last",
        "data-article-key": "answer",
        "data-last-message": "true",
        "data-perf-row-from-tail": "0",
        "data-perf-row-streaming": mode === "tail-row-streaming" ? "true" : "false",
      })
      const requestTurn = new Element("DIV", { "data-turn-key": "request" })
      const firstTurn = new Element("DIV", { "data-turn-key": "heading" })
      const lastTurn = new Element("DIV", { "data-turn-key": "answer" })
      const request = div("user-message", {}, target.resultKey.padEnd(2312, "依"))
      const excerpt = `Claude の応答： ツール実行 ${target.resultKey}`.padEnd(203, "見")
      const response = div("assistant-message")
      const result = new Element(
        "P",
        {},
        compactResult.innerText.replace("{“repo”:", "{ “repo” : ").replace(/結{3}"}$/, '"}'),
      )
      const labelBody = result.innerText
        .replace(/[“”]/g, '"')
        .replace(/\s/g, "")
        .slice(0, mode === "tail-short-prefix" ? 10 : 159)
      const afterRows = div("transcript-after-rows")
      const tail = div(
        "transcript-tail-actions",
        mode === "tail-missing-tail-marker" ? {} : { "data-transcript-last-row-controls": "" },
      )
      const actions = div("message-actions")
      const action = new Element(
        "BUTTON",
        {
          "aria-label": `Claude の応答：${mode === "tail-wrong-prefix" ? "旧" + labelBody.slice(1) : labelBody}…のメッセージ操作を表示`,
        },
        "",
        mode !== "tail-hidden-button",
      )
      root.append(
        new Element("A", { "aria-current": "page" }, "題".repeat(75) + "…"),
        sizer,
        new Element("DIV", { contenteditable: "true" }),
        new Element("BUTTON", { "aria-label": "音声入力" }),
      )
      sizer.append(rows)
      if (mode === "tail-loading") {
        writeFileSync(rendered, "tail-complete")
      } else {
        rows.append(requestRow)
      }
      rows.append(firstRow, lastRow)
      if (mode === "tail-stale-row") rows.append(div("transcript-row"))
      requestRow.append(requestTurn)
      const requestActions = div("message-actions")
      requestActions.append(new Element("BUTTON", { "aria-label": "依頼のメッセージ操作を表示" }))
      requestTurn.append(request, requestActions)
      firstRow.append(firstTurn)
      firstTurn.append(div("assistant-message", { "data-is-streaming": "false" }, excerpt))
      lastRow.append(lastTurn)
      if (mode === "tail-extra-turn") lastRow.append(new Element("DIV", { "data-turn-key": "other" }))
      lastTurn.append(response)
      response.append(result)
      if (mode === "tail-duplicate-result") response.append(new Element("P", {}, result.innerText))
      if (mode === "tail-foreign-sizer") {
        const otherSizer = div("transcript-sizer")
        root.append(otherSizer)
        otherSizer.append(afterRows)
      } else {
        sizer.append(afterRows)
      }
      afterRows.append(tail)
      if (mode === "tail-duplicate-controls")
        afterRows.append(div("transcript-tail-actions", { "data-transcript-last-row-controls": "" }))
      tail.append(actions)
      actions.append(action)
      return {
        querySelectorAll(selector: string) {
          return selector === 'a[aria-current="page"]'
            ? [Object.assign(root.children[0], { href: url })]
            : root.querySelectorAll(selector)
        },
      }
    }
    const evaluate = new Function(
      "page",
      "location",
      "document",
      "Node",
      "getComputedStyle",
      script.replace("await ", ""),
    )
    const evidence = evaluate(
      { evaluate: (read: (args: unknown) => unknown, args: unknown) => read(args) },
      { href: url },
      mode.startsWith("tail-") ? transcriptDocument() : compactDocument,
      { DOCUMENT_POSITION_FOLLOWING: 4 },
      () => ({ visibility: "visible" }),
    )
    emit(evidence)
  } else process.exit(27)
} else if (kind === "git") {
  if (args.includes("ls-remote")) console.log(`${commit}\trefs/heads/main`)
  else if (args.includes("--show-toplevel")) console.log(process.cwd())
  else if (args.includes("get-url")) console.log("https://github.com/owner/public-repo.git")
  else if (args.includes("symbolic-ref")) console.log("refs/heads/main")
  else if (args.includes("status")) process.exit(0)
  else if (args.includes("rev-parse")) console.log(commit)
  else if (!args.includes("clone")) process.exit(23)
} else if (["codex", "claude"].includes(kind)) {
  if (process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY || process.env.CCR_FORCE_BUNDLE) process.exit(24)
  if (args[0] === "--version") console.log(kind === "codex" ? "codex-cli 0.180.0" : "2.1.358 (Claude Code)")
  else if (args[0] === "app-server") {
    const lines = createInterface({ input: process.stdin })
    for await (const line of lines) {
      const request = JSON.parse(line)
      if (request.method === "initialize") emit({ id: 0, result: {} })
      if (request.method === "account/read") {
        emit({
          id: 1,
          result: {
            userId: "user-individual",
            account: { type: "chatgpt", planType: "plus" },
            workspaceRouting: { chatgptAccountId: "workspace-individual" },
          },
        })
        break
      }
    }
    lines.close()
  } else if (args[0] === "auth") {
    emit({
      loggedIn: true,
      apiProvider: "firstParty",
      authMethod: "claude.ai",
      subscriptionType: "max",
      email: "fixture@example.invalid",
      orgId: "org-personal",
    })
  } else if (kind === "codex" && args[0] === "exec" && args.includes("--cloud") && args.includes("--json")) {
    log({ kind: "codex", prompt: await Bun.stdin.text() })
    if (existsSync(join(root, "no-codex-receipt"))) {
      console.error("Fixture: request did not return a receipt")
      process.exit(1)
    }
    const replyDuringShutdown = join(root, "reply-during-shutdown")
    if (existsSync(replyDuringShutdown)) process.on("SIGINT", () => {})
    emit({ type: "thread.started", thread_id: "12345678-1234-4234-9123-123456789abc" })
    emit({ type: "turn.started" })
    if (existsSync(join(root, "hold"))) await Bun.sleep(12000)
    while (existsSync(replyDuringShutdown)) await Bun.sleep(25)
    emit({
      type: "item.completed",
      item: {
        type: "agent_message",
        phase: "final_answer",
        text: JSON.stringify({
          repo: "owner/public-repo",
          commit,
          taskStatus: "succeeded",
          result: "Fixture answer with `literal` <tag> @test",
        }),
      },
    })
    emit({ type: "turn.completed" })
  } else if (kind === "claude" && args.at(-2) === "--cloud" && process.env.CLAUDE_CODE_DISABLE_FEATURE_FLAGS === "1") {
    if (!isatty(0) || !isatty(1)) process.exit(28)
    if (process.stdout.columns !== 140 || process.stdout.rows !== 32) process.exit(30)
    log({ kind: "claude", prompt: args.at(-1) })
    const noReceipt = join(root, "no-claude-receipt")
    if (existsSync(noReceipt)) {
      console.log("Learn more")
      if (readFileSync(noReceipt, "utf8") === "wait") await Bun.sleep(10_000)
      process.exit(1)
    }
    if (existsSync(join(root, "trust-prompt"))) {
      console.log("Yes, I trust this folder")
      await Bun.sleep(10_000)
      process.exit(29)
    }
    console.log("View: https://claude.ai/code/session_01HJKLMNOPQRSTUVWXYZ?from=cli")
    if (existsSync(join(root, "hold-claude-receipt"))) await Bun.sleep(1_100)
  } else process.exit(25)
} else process.exit(26)
