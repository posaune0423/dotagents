// The header: the period (opens the calendar), the provider filter, counts, warnings and the bar legend.
import type { Graph, Provider } from "../lib/contract"
import { calendar, type Day, dayOf } from "./calendar"
import { h } from "./dom"
import type { Period } from "./filter"
import { providerMark, providerName } from "./logos"
import { fmtDayClock, GROUPS, type Group, type SessionView } from "./model"

export type HudProps = {
  shown: Graph
  views: Iterable<SessionView>
  period: Period
  limits: Period | null // the calendar cannot leave it; null in live mode, where any past day loads
  providers: [Provider, number][] // sessions per provider in the period, hidden ones included
  hidden: ReadonlySet<Provider>
  loading: boolean
  error: string | null
}

export type HudActions = {
  pickDays: (start: Day, end: Day) => void
  toggleProvider: (p: Provider, only: boolean) => void
}

export function createHud(hud: HTMLElement, cal: HTMLElement, actions: HudActions) {
  let props: HudProps | null = null

  function closeCalendar(): boolean {
    if (cal.hidden) return false
    cal.hidden = true
    document.removeEventListener("pointerdown", outside, true)
    hud.querySelector(".period")?.setAttribute("aria-expanded", "false")
    return true
  }
  function outside(e: PointerEvent) {
    const t = e.target as Element
    if (!cal.contains(t) && !t.closest(".period")) closeCalendar()
  }
  function openCalendar(anchor: HTMLElement) {
    if (!props) return
    const { period, limits } = props
    const r = anchor.getBoundingClientRect()
    cal.style.left = `${r.left}px`
    cal.style.top = `${r.bottom + 6}px`
    cal.hidden = false
    anchor.setAttribute("aria-expanded", "true")
    calendar(cal, {
      start: dayOf(new Date(period.from)),
      end: dayOf(new Date(period.to)),
      min: limits ? dayOf(new Date(limits.from)) : null,
      max: dayOf(limits ? new Date(limits.to) : new Date()),
      onPick: (a, b) => {
        closeCalendar()
        actions.pickDays(a, b)
      },
    })
    document.addEventListener("pointerdown", outside, true)
  }

  function render(next: HudProps) {
    props = next
    const { shown, period, providers, hidden } = next
    const periodBtn = h("button", `period${next.loading ? " loading" : ""}`)
    periodBtn.type = "button"
    periodBtn.setAttribute("aria-haspopup", "dialog")
    periodBtn.setAttribute("aria-expanded", String(!cal.hidden))
    if (next.loading) periodBtn.setAttribute("aria-busy", "true")
    periodBtn.title = "Pick the days to show"
    periodBtn.append(`${fmtDayClock(period.from)} → ${fmtDayClock(period.to)}`, h("i", "caret"))
    periodBtn.addEventListener("click", () => (cal.hidden ? openCalendar(periodBtn) : closeCalendar()))

    const items: HTMLElement[] = [h("b", null, "agent context graph"), periodBtn]
    if (next.error) {
      const err = h("span", "err", "could not load")
      err.title = next.error
      items.push(err)
    }
    if (providers.length > 1 || hidden.size) {
      const group = h("span", "pvs")
      group.setAttribute("role", "group")
      group.setAttribute("aria-label", "Providers")
      for (const [p, n] of providers) {
        const on = !hidden.has(p)
        const chip = h("button", on ? "pv" : "pv off")
        chip.type = "button"
        chip.setAttribute("aria-pressed", String(on))
        chip.title = `${providerName(p)}: click to ${on ? "hide" : "show"}, ⌥-click to show only ${providerName(p)}`
        chip.append(providerMark(p, "pv-logo"), String(n))
        chip.addEventListener("click", e => actions.toggleProvider(p, e.altKey))
        group.append(chip)
      }
      items.push(group)
    }
    const n = shown.sessions.length
    items.push(h("span", null, `${n} session${n === 1 ? "" : "s"} · ${shown.edges.length} edges`))
    if (shown.warnings.length) {
      const k = shown.warnings.length
      const warn = h("span", "warn", `${k} unreadable source${k === 1 ? "" : "s"}`)
      warn.title = shown.warnings.join("\n")
      items.push(warn)
    }
    if (!n) items.push(h("span", null, "no agent sessions in this range"))
    items.push(legend(next.views))
    hud.replaceChildren(...items)
  }

  return { render, closeCalendar }
}

function legend(views: Iterable<SessionView>): HTMLElement {
  const present = new Set<Group>()
  for (const v of views) for (const t of v.turns) for (const seg of t.segs) present.add(seg.group)
  const el = h("span", "legend")
  for (const g of Object.keys(GROUPS) as Group[]) {
    if (!present.has(g)) continue
    const item = h("span", g === "rest" ? "rest" : null)
    const sw = h("i", "sw")
    sw.style.background = GROUPS[g].color
    item.append(sw, GROUPS[g].label)
    el.append(item)
  }
  return el
}
