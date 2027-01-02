import { capture } from "./account"
import { object, parseObject, type Remote } from "./providers"

export type BrowserPin = { connection: string; window: number }
type Target = { url: string; resultKey: string; adopted: boolean }

// This function runs inside the connector on the exact authorized tab.
export function readClaudePage({ url, resultKey, adopted }: Target) {
  if (location.href !== url) return null
  const visible = (node: HTMLElement) =>
    node.getClientRects().length > 0 && getComputedStyle(node).visibility === "visible"
  const active = [...document.querySelectorAll<HTMLAnchorElement>('a[aria-current="page"]')].filter(
    link => link.href === url && visible(link),
  )
  if (active.length !== 1) return null
  const sidebar = active[0].innerText.trim()
  const waiting = /(?:入力待ち|Waiting for input)$/i.test(sidebar)
  if (!waiting && !/(?:…|\.{3})$/.test(sidebar)) return null

  const userMessages = [...document.querySelectorAll<HTMLElement>('[data-testid="user-message"]')].filter(visible)
  if (!userMessages.length) return { url, state: "loading" }
  const requests = userMessages.filter(message => message.innerText.includes(resultKey))
  if (requests.length !== 1 || requests[0] !== userMessages.at(-1)) return null
  const follows = (node: HTMLElement, before: HTMLElement) =>
    (before.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  const afterRequest = (node: HTMLElement) => visible(node) && follows(node, requests[0])
  const blocks = [...document.querySelectorAll<HTMLElement>('[data-testid="assistant-message"] :is(p, pre)')].filter(
    afterRequest,
  )

  const hasCompletedTurn = (block: HTMLElement, raw: string) => {
    const turn = (node: HTMLElement | undefined) => node?.closest("[data-turn-key]")
    const key = turn(block)?.getAttribute("data-turn-key")
    const messages = [...document.querySelectorAll<HTMLElement>('[data-testid="assistant-message"]')].filter(
      afterRequest,
    )
    if (!key || turn(messages.at(-1))?.getAttribute("data-turn-key") !== key) return false
    const turnMessages = messages.filter(message => turn(message)?.getAttribute("data-turn-key") === key)
    const pending = (node: HTMLElement) => node.closest('[data-is-streaming="true"], [aria-busy="true"]')
    if (pending(block) || messages.some(pending)) return false

    const accessibleLabel = (button: HTMLButtonElement) =>
      (button.getAttribute("aria-label") || button.getAttribute("title") || button.innerText).trim()
    const available = (node: HTMLElement) =>
      !node.closest(':disabled, [aria-disabled="true"], [aria-busy="true"], [inert]')
    const controls = [...document.querySelectorAll<HTMLButtonElement>("button")].filter(visible)
    if (
      [...document.querySelectorAll<HTMLElement>('[role="alertdialog"], [aria-modal="true"]')].some(visible) ||
      controls.some(button =>
        /^(?:stop(?: generation| response| task)?|allow(?: once| always)?|always allow|approve|停止|応答を停止|許可|今回のみ許可|常に許可|承認)$/i.test(
          accessibleLabel(button),
        ),
      )
    )
      return false

    const inMessage = (node: HTMLElement) =>
      node.closest('[data-testid="assistant-message"], [data-testid="user-message"]')
    const editor = [...document.querySelectorAll<HTMLElement>('[contenteditable="true"]')].filter(
      node => visible(node) && available(node) && !inMessage(node) && !node.closest('[aria-readonly="true"]'),
    )
    const voiceInput = controls.some(
      button =>
        available(button) &&
        !inMessage(button) &&
        /^(?:voice input|dictate|start dictation|音声入力(?:を開始)?)$/i.test(accessibleLabel(button)),
    )
    const visibleTurnParts = new Set(turnMessages.map(turn))
    if (editor.length !== 1 || !voiceInput) return false
    if (
      turnMessages.some(message => message.getAttribute("data-is-streaming") === "false") &&
      controls.some(
        button =>
          available(button) &&
          visibleTurnParts.has(turn(button)) &&
          follows(button, block) &&
          !button.closest("p, pre") &&
          /^(?:copy(?: response)?|good response|bad response|コピー|応答をコピー|回答をコピー)$/i.test(
            accessibleLabel(button),
          ),
      )
    )
      return true

    // The virtual transcript mounts its final message menu outside the article rows.
    const rowSelector = '[data-testid="transcript-row"]'
    const sizerSelector = '[data-testid="transcript-sizer"]'
    const resultRow = block.closest<HTMLElement>(rowSelector)
    const headingRow = resultRow?.previousElementSibling
    const requestRow = headingRow?.previousElementSibling
    const rows = resultRow?.parentElement
    const sizer = rows?.closest<HTMLElement>(sizerSelector)
    if (
      editor[0].innerText.trim() ||
      !resultRow ||
      !headingRow?.matches(rowSelector) ||
      !requestRow?.matches(rowSelector) ||
      !rows ||
      !sizer ||
      !rows.matches('[data-testid="transcript-rows"]') ||
      sizer.querySelectorAll('[data-testid="transcript-rows"]').length !== 1 ||
      rows.lastElementChild !== resultRow ||
      rows.querySelectorAll('[data-last-message="true"]').length !== 1 ||
      rows.querySelectorAll('[data-perf-row-from-tail="0"]').length !== 1 ||
      resultRow.getAttribute("data-last-message") !== "true" ||
      resultRow.getAttribute("data-perf-row-from-tail") !== "0" ||
      requests[0].closest(rowSelector) !== requestRow ||
      messages.length !== 2 ||
      messages[0].closest(rowSelector) !== headingRow ||
      messages[0].getAttribute("data-is-streaming") !== "false" ||
      block.closest('[data-testid="assistant-message"]') !== messages[1]
    )
      return false

    const matchingRow = (row: Element, message: HTMLElement, part: string, article?: string) => {
      const keys = row.querySelectorAll("[data-turn-key]")
      if (keys.length !== 1 || keys[0] !== turn(message) || row.getAttribute("data-perf-row-streaming") !== "false")
        return false
      const matches = (name: string, expected: string) => {
        const values = [row.getAttribute(name), keys[0].getAttribute(name)].filter(value => value !== null)
        return values.length > 0 && values.every(value => value === expected)
      }
      return matches("data-article-part", part) && (article === undefined || matches("data-article-key", article))
    }
    if (
      !matchingRow(requestRow, requests[0], "only") ||
      !matchingRow(headingRow, messages[0], "first", key) ||
      !matchingRow(resultRow, block, "last", key)
    )
      return false

    const afterRows = sizer.querySelectorAll<HTMLElement>('[data-testid="transcript-after-rows"]')
    const tails = sizer.querySelectorAll<HTMLElement>('[data-testid="transcript-tail-actions"]')
    if (
      afterRows.length !== 1 ||
      tails.length !== 1 ||
      afterRows[0].closest(sizerSelector) !== sizer ||
      afterRows[0].closest('[data-testid="transcript-rows"]') ||
      !follows(afterRows[0], rows) ||
      tails[0].closest('[data-testid="transcript-after-rows"]') !== afterRows[0] ||
      tails[0].closest(sizerSelector) !== sizer ||
      tails[0].getAttribute("data-transcript-last-row-controls") !== ""
    )
      return false
    const actions = tails[0].querySelectorAll('[data-testid="message-actions"]')
    if (actions.length !== 1) return false
    const buttons = [...actions[0].querySelectorAll<HTMLButtonElement>("button")].filter(visible)
    if (buttons.length !== 1 || !available(buttons[0]) || !follows(buttons[0], block)) return false
    const excerpt = buttons[0]
      .getAttribute("aria-label")
      ?.match(/^Claude の応答：\s*(.+)…のメッセージ操作を表示$/s)?.[1]
    const normalize = (value: string) => value.replace(/[“”]/g, '"').replace(/\s/g, "")
    const prefix = normalize(excerpt ?? "")
    // The live menu exposed 159 normalized characters. The prefix only corroborates the row binding.
    return Array.from(prefix).length >= 159 && normalize(raw).startsWith(prefix)
  }
  const parseEnvelope = (raw: string) => {
    const keys = new Set(["repo", "commit", "taskStatus", "resultKey", "result"])
    const answer: Record<string, string> = {}
    const field =
      /[ \t\r\n]*(?:"([A-Za-z]+)"|“([A-Za-z]+)”)[ \t\r\n]*:[ \t\r\n]*("(?:[^"\\]|\\[\s\S])*"|“[^“”"\\]*”)[ \t\r\n]*([,}])/y
    field.lastIndex = 1
    for (let match = field.exec(raw); match; match = field.exec(raw)) {
      const [, asciiKey, curvedKey, value, separator] = match
      const key = asciiKey ?? curvedKey
      if (!keys.delete(key)) return null
      const curved = value.startsWith("“")
      // Only recover typographic metadata delimiters. The result keeps its JSON string syntax.
      if (curved && key === "result") return null
      try {
        answer[key] = JSON.parse(curved ? '"' + value.slice(1, -1) + '"' : value)
      } catch {
        return null
      }
      if (separator === "}") {
        if (field.lastIndex !== raw.length || keys.has("repo") || keys.has("commit") || keys.has("result")) return null
        return answer
      }
    }
    return null
  }
  const answers = []
  for (const block of blocks) {
    const code = block.tagName === "PRE" ? block.querySelector<HTMLElement>("code") : null
    const raw = (code && visible(code) ? code : block).innerText.trim()
    if (!raw.startsWith("{") || !raw.includes(resultKey)) continue
    if (raw.length > 14_000 || block.closest('[data-is-streaming="true"]')) return null
    const answer = parseEnvelope(raw)
    if (
      answer &&
      (answer.resultKey === resultKey ||
        (adopted && answer.resultKey === undefined && answer.result?.startsWith(`${resultKey}:`)))
    ) {
      answers.push({ answer, block, raw })
    } else if (!answer) {
      const parts =
        adopted &&
        raw.match(
          /^\{\s*“repo”\s*:\s*“([^”]+)”\s*,\s*“commit”\s*:\s*“([a-f0-9]{40})”\s*,\s*“result”\s*:\s*“([\s\S]+)”\s*\}$/,
        )
      if (!parts || !parts[3].startsWith(`${resultKey}:`)) return null
      answers.push({ answer: { repo: parts[1], commit: parts[2], result: parts[3] }, block, raw })
    }
  }
  if (answers.length !== 1 || (!waiting && !hasCompletedTurn(answers[0].block, answers[0].raw))) return null
  return { url, state: "completed", answer: { ...answers[0].answer, resultKey } }
}

export async function readClaudeBrowser(pin: BrowserPin, remote: Remote, resultKey: string, adopted: boolean) {
  const browse = Bun.which("browse")
  if (!browse) throw new Error("The verified browse CLI is unavailable.")
  const cwd = process.cwd()
  const status = parseObject(await capture([browse, "status", "--json"], cwd))
  const connections = object(status.extension).browsers
  if (
    !Array.isArray(connections) ||
    connections.filter(browser => browser.id === pin.connection && browser.connected === true).length !== 1
  )
    throw new Error("The approved personal Chrome connection is unavailable.")
  const { tabs } = parseObject(await capture([browse, "tabs"], cwd))
  const approvedTabs = (Array.isArray(tabs) ? tabs.map(object) : []).filter(
    tab => tab.browser === pin.connection && tab.window === pin.window && Number.isSafeInteger(tab.tab),
  )
  if (!approvedTabs.length) throw new Error("The approved personal Chrome window is unavailable.")
  const existing = approvedTabs.find(tab => tab.url === remote.url)
  const id = existing ? undefined : `cloud-read-${crypto.randomUUID()}`
  try {
    const tab =
      existing ??
      parseObject(
        await capture(
          [
            browse,
            "tabs",
            "--json",
            JSON.stringify({
              action: "new",
              id,
              url: remote.url,
              browser: pin.connection,
              windowOf: approvedTabs[0].tab,
              readOnly: true,
              allowedOrigins: ["https://claude.ai"],
            }),
          ],
          cwd,
        ),
      )
    if (
      tab.browser !== pin.connection ||
      tab.window !== pin.window ||
      tab.url !== remote.url ||
      !Number.isSafeInteger(tab.tab)
    ) {
      throw new Error("The browser tab is outside the approved target.")
    }
    const target = JSON.stringify({ url: remote.url, resultKey, adopted })
    const script = `return await page.evaluate(${readClaudePage.toString()}, ${target});`
    const read = async () => {
      const output = await capture([browse, "execute", "--tab", String(tab.tab), "--code", script], cwd)
      return parseObject(output.replace(/^tab: \d+\r?\n\s*/, ""))
    }
    let evidence = await read()
    for (const delay of [250, 750, 1500]) {
      if (evidence.url !== remote.url || evidence.state !== "loading") break
      await Bun.sleep(delay)
      evidence = await read()
    }
    return evidence
  } finally {
    if (id) await capture([browse, "tabs", "close", "--tab", id], cwd).catch(() => undefined)
  }
}
