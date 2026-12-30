import { writeFileSync } from "node:fs"

const done = [
  "link-skills の --target を追加",
  "pr-notes の出力順を直した",
  "README の表を更新",
  "Brewfile を整理",
  "レビューの返事",
  "daily-log の見出しを統一",
  "shfmt のバージョンを上げた",
]
const todo = ["dry-run の文言", "collect.sh の --limit を確認", "古い branch を消す", "skill の説明を短くする"]
const special = new Map([
  [7, "crlf"],
  [12, "star"],
  [16, "wrapped"],
  [21, "twice"],
  [25, "quotes"],
  [29, "memo"],
  [33, "nonext"],
  [36, "memo2"],
  [38, "spaces"],
])

let n = 0
for (const day = new Date("2026-09-01"); n < 40; day.setUTCDate(day.getUTCDate() + 1)) {
  const weekday = day.getUTCDay()
  if (weekday === 0 || weekday === 6) continue
  const date = day.toISOString().slice(0, 10)
  const kind = special.get(n)
  const bullet = kind === "star" ? "*" : "-"
  const heading = kind === "spaces" ? "## Done  " : "## Done"
  const lines = [`# ${date}`, "", heading, ""]
  for (let k = 0; k < 1 + (n % 3); k++) {
    lines.push(`${bullet} ${done[(n + k) % done.length]} (#${100 + n * 3 + k})`)
  }
  if (kind === "quotes") lines.push(`${bullet} grep の "\\bjust\\b" が C:\\tmp に当たる件を調べた`)
  if (kind === "wrapped") {
    lines.push(`${bullet} link-skills.sh の退避を見直した。既存の`, "  ディレクトリは日時つきの名前で残す")
  }
  if (kind !== "nonext") {
    lines.push("", "## Next", "")
    for (let k = 0; k < 1 + (n % 2); k++) lines.push(`${bullet} ${todo[(n + k) % todo.length]}`)
  }
  if (kind === "twice") lines.push("", "## Done", "", "- 夜: main の check が赤いのを直した (#998)")
  if (kind === "memo") lines.push("", "## Memo", "", "リリースは 11/6 に延期。先方の都合。")
  if (kind === "memo2") lines.push("", "## Memo", "", "- 鍵の更新は毎年 10 月")
  const newline = kind === "crlf" ? "\r\n" : "\n"
  writeFileSync(`logs/${date}.md`, lines.join(newline) + newline)
  n++
}
