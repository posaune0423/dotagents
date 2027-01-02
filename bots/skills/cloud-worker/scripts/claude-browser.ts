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
  if (active.length !== 1 || !/(?:入力待ち|Waiting for input)$/i.test(active[0].innerText.trim())) return null

  const userMessages = [...document.querySelectorAll<HTMLElement>('[data-testid="user-message"]')].filter(visible)
  const requests = userMessages.filter(message => message.innerText.includes(resultKey))
  if (requests.length !== 1 || requests[0] !== userMessages.at(-1)) return null
  const blocks = [...document.querySelectorAll<HTMLElement>('[data-testid="assistant-message"] :is(p, pre)')].filter(
    block => visible(block) && (requests[0].compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  )
  const answers = []
  for (const block of blocks) {
    const raw = block.innerText.trim()
    if (!raw.includes(resultKey) || raw.length > 14_000) continue
    try {
      const answer = JSON.parse(raw)
      if (answer && (answer.resultKey === resultKey || (adopted && answer.result?.startsWith(`${resultKey}:`)))) {
        answers.push({ repo: answer.repo, commit: answer.commit, result: answer.result, taskStatus: answer.taskStatus })
      }
    } catch {
      if (!adopted) continue
      // The observed legacy response formats structural quotes typographically. Preserve the response text.
      const parts = raw.match(
        /^\{\s*“repo”\s*:\s*“([^”]+)”\s*,\s*“commit”\s*:\s*“([a-f0-9]{40})”\s*,\s*“result”\s*:\s*“([\s\S]+)”\s*\}$/,
      )
      if (parts?.[3].startsWith(`${resultKey}:`)) answers.push({ repo: parts[1], commit: parts[2], result: parts[3] })
    }
  }
  return answers.length === 1 ? { url, state: "completed", answer: { ...answers[0], resultKey } } : null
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
