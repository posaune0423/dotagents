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
  const requests = userMessages.filter(message => message.innerText.includes(resultKey))
  if (requests.length !== 1 || requests[0] !== userMessages.at(-1)) return null
  const follows = (node: HTMLElement, before: HTMLElement) =>
    (before.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  const afterRequest = (node: HTMLElement) => visible(node) && follows(node, requests[0])
  const blocks = [...document.querySelectorAll<HTMLElement>('[data-testid="assistant-message"] :is(p, pre)')].filter(
    afterRequest,
  )

  const hasCompletedTurn = (block: HTMLElement) => {
    const turn = (node: HTMLElement | undefined) => node?.closest("[data-turn-key]")
    const key = turn(block)?.getAttribute("data-turn-key")
    const messages = [...document.querySelectorAll<HTMLElement>('[data-testid="assistant-message"]')].filter(
      afterRequest,
    )
    if (!key || turn(messages.at(-1))?.getAttribute("data-turn-key") !== key) return false
    const turnMessages = messages.filter(message => turn(message)?.getAttribute("data-turn-key") === key)
    const pending = (node: HTMLElement) => node.closest('[data-is-streaming="true"], [aria-busy="true"]')
    if (
      !turnMessages.some(message => message.getAttribute("data-is-streaming") === "false") ||
      pending(block) ||
      messages.some(pending)
    )
      return false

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
    const responseAction = controls.some(
      button =>
        available(button) &&
        visibleTurnParts.has(turn(button)) &&
        follows(button, block) &&
        !button.closest("p, pre") &&
        /^(?:copy(?: response)?|good response|bad response|コピー|応答をコピー|回答をコピー)$/i.test(
          accessibleLabel(button),
        ),
    )
    return editor.length === 1 && voiceInput && responseAction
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
      answers.push({ answer, block })
    } else if (!answer) {
      const parts =
        adopted &&
        raw.match(
          /^\{\s*“repo”\s*:\s*“([^”]+)”\s*,\s*“commit”\s*:\s*“([a-f0-9]{40})”\s*,\s*“result”\s*:\s*“([\s\S]+)”\s*\}$/,
        )
      if (!parts || !parts[3].startsWith(`${resultKey}:`)) return null
      answers.push({ answer: { repo: parts[1], commit: parts[2], result: parts[3] }, block })
    }
  }
  if (answers.length !== 1 || (!waiting && !hasCompletedTurn(answers[0].block))) return null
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
    const output = await capture([browse, "execute", "--tab", String(tab.tab), "--code", script], cwd)
    return parseObject(output.replace(/^tab: \d+\r?\n\s*/, ""))
  } finally {
    if (id) await capture([browse, "tabs", "close", "--tab", id], cwd).catch(() => undefined)
  }
}
