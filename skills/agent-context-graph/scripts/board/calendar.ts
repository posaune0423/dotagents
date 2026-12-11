// A one-month range calendar. The first click picks one end, the second the other (either order); hovering
// in between previews the range. Days are local calendar days as "YYYY-MM-DD", so they compare as strings.
import { h } from "./dom"

export type Day = string

const pad = (n: number) => String(n).padStart(2, "0")
export const dayOf = (d: Date): Day => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const parts = (day: Day) => day.split("-").map(Number) as [number, number, number]
/** Local midnight at the start of the day. */
export const startOf = (day: Day) => new Date(parts(day)[0], parts(day)[1] - 1, parts(day)[2])
/** The day's last millisecond, local time. */
export const endOf = (day: Day) => new Date(parts(day)[0], parts(day)[1] - 1, parts(day)[2], 23, 59, 59, 999)

export type CalendarOpts = {
  start: Day
  end: Day
  min: Day | null
  max: Day | null
  onPick: (start: Day, end: Day) => void
}

const monthName = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "long" })
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "narrow" })

export function calendar(el: HTMLElement, opts: CalendarOpts) {
  const [y, m] = parts(opts.end)
  let month = new Date(y, m - 1, 1)
  let first: Day | null = null // the end picked first, waiting for the other
  let hover: Day | null = null
  const today = dayOf(new Date())
  const allowed = (d: Day) => (!opts.min || d >= opts.min) && (!opts.max || d <= opts.max)
  const monthKey = (d: Date) => dayOf(d).slice(0, 7)

  function render() {
    const prev = new Date(month.getFullYear(), month.getMonth() - 1, 1)
    const next = new Date(month.getFullYear(), month.getMonth() + 1, 1)
    const nav = (dir: number, label: string, can: boolean) => {
      const b = h("button", "cal-nav", dir < 0 ? "‹" : "›")
      b.type = "button"
      b.dataset.nav = String(dir)
      b.disabled = !can
      b.setAttribute("aria-label", label)
      return b
    }
    const head = h("div", "cal-head")
    head.append(
      nav(-1, "Previous month", !opts.min || monthKey(prev) >= opts.min.slice(0, 7)),
      h("span", "cal-title", monthName.format(month)),
      nav(1, "Next month", !opts.max || monthKey(next) <= opts.max.slice(0, 7)),
    )
    const grid = h("div", "cal-grid")
    // 2026-02-01 is a Sunday, so the labels run Sunday first, like the grid below.
    for (let i = 0; i < 7; i++) grid.append(h("span", "cal-wd", weekday.format(new Date(2026, 1, i + 1))))
    const lo = first && hover ? (first < hover ? first : hover) : first ? first : opts.start
    const hi = first && hover ? (first < hover ? hover : first) : first ? first : opts.end
    const pad0 = month.getDay()
    for (let i = 0; i < pad0; i++) grid.append(h("span"))
    const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
    for (let d = 1; d <= days; d++) {
      const day = dayOf(new Date(month.getFullYear(), month.getMonth(), d))
      const cls = ["cal-day"]
      if (day >= lo && day <= hi) cls.push("in")
      if (day === lo) cls.push("lo")
      if (day === hi) cls.push("hi")
      if (day === today) cls.push("today")
      const b = h("button", cls.join(" "), String(d))
      b.type = "button"
      b.dataset.day = day
      b.disabled = !allowed(day)
      grid.append(b)
    }
    el.replaceChildren(head, grid)
  }

  el.onclick = e => {
    const b = (e.target as Element).closest<HTMLButtonElement>("button")
    if (!b || b.disabled) return
    if (b.dataset.nav) {
      month = new Date(month.getFullYear(), month.getMonth() + Number(b.dataset.nav), 1)
    } else if (b.dataset.day) {
      const day = b.dataset.day
      if (first === null) first = day
      else return opts.onPick(first < day ? first : day, first < day ? day : first)
    }
    render()
  }
  el.onpointerover = e => {
    const day = (e.target as HTMLElement).dataset?.day
    if (!first || !day || day === hover) return
    hover = day
    render()
  }
  render()
}
