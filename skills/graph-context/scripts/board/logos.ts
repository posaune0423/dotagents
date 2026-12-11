// Provider marks. Claude, Codex (OpenAI), OpenCode and Copilot are the SVGs Orca draws; Orca has no local
// mark for Antigravity, Cursor or itself, so those are the macOS app icons.
import type { Provider, Session } from "../lib/contract"
import { h } from "./dom"
import { modelFamily } from "./model"
import antigravity from "./logos/antigravity.png"
import claude from "./logos/claude.svg"
import codex from "./logos/codex.svg"
import copilot from "./logos/copilot.svg"
import cursor from "./logos/cursor.png"
import opencode from "./logos/opencode.svg"
import orca from "./logos/orca.png"

const LOGOS: Record<Provider, string> = { claude, codex, antigravity, opencode, cursor, copilot, orca }
const NAMES: Record<Provider, string> = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  cursor: "Cursor",
  copilot: "GitHub Copilot",
  orca: "Orca",
}

function img(cls: string, src: string, name: string): HTMLImageElement {
  const el = h("img", cls)
  el.src = src
  el.alt = name
  el.title = name
  el.draggable = false
  return el
}

export const providerName = (p: Provider) => NAMES[p] ?? p

/** The provider's mark as a data URL, for the canvas; undefined for a provider without one. */
export const logoSrc = (p: Provider): string | undefined => LOGOS[p]

/** The provider's mark; an unknown provider falls back to its name as text. */
export function providerMark(p: Provider, cls = "prov"): HTMLElement {
  return LOGOS[p] ? img(cls, LOGOS[p], providerName(p)) : h("span", `${cls} prov-text`, p)
}

/** A bot's picture, or null when the session has none. */
export function avatar(s: Session, images: Record<string, string>, cls = "avatar"): HTMLImageElement | null {
  const src = s.avatar ? images[s.avatar] : undefined
  return src ? img(cls, src, s.subtitle ?? s.title) : null
}

/** The model as a chip tinted by family (claude, gpt, gemini, other). */
export function modelChip(model: string): HTMLElement {
  const el = h("span", `model m-${modelFamily(model)}`, model)
  el.title = model
  return el
}

/** Who a session is, in reading order: its picture and, for a bot, the bot's name; then provider; then model. */
export function identity(
  s: Session,
  images: Record<string, string>,
  cls: { pic: string; prov: string },
): HTMLElement[] {
  const out: HTMLElement[] = []
  const pic = avatar(s, images, cls.pic)
  if (pic) out.push(pic)
  if (s.role === "bot" && s.subtitle) out.push(h("span", "who", s.subtitle))
  out.push(providerMark(s.provider, cls.prov))
  if (s.model) out.push(modelChip(s.model))
  return out
}
