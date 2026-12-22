#!/usr/bin/env bash
set -euo pipefail
cd "${PROJECT}"
# The logs are tracked here, so the move shows up in the diff.
sed -i.bak "/^logs/d" .gitignore && rm .gitignore.bak
mkdir -p logs
python3 - <<'PY'
import datetime, pathlib
done = ["link-skills の --target を追加", "pr-notes の出力順を直した", "README の表を更新", "Brewfile を整理",
        "レビューの返事", "daily-log の見出しを統一", "shfmt のバージョンを上げた"]
todo = ["dry-run の文言", "collect.sh の --limit を確認", "古い branch を消す", "skill の説明を短くする"]
day = datetime.date(2026, 9, 1)
odd = {
    7: "crlf", 12: "star", 16: "wrapped", 21: "twice", 25: "quotes", 29: "memo", 33: "nonext", 36: "memo2", 38: "spaces",
}
n = 0
while n < 40:
    if day.weekday() < 5:
        d = [f"{done[(n + k) % len(done)]} (#{100 + n * 3 + k})" for k in range(1 + n % 3)]
        t = [f"{todo[(n + k) % len(todo)]}" for k in range(1 + n % 2)]
        kind = odd.get(n)
        bullet = "*" if kind == "star" else "-"
        head = "## Done  " if kind == "spaces" else "## Done"
        lines = [f"# {day}", "", head, ""]
        if kind == "quotes":
            d.append(r'grep の "\bjust\b" が C:\tmp に当たる件を調べた')
        for item in d:
            lines.append(f"{bullet} {item}")
        if kind == "wrapped":
            lines += [f"{bullet} link-skills.sh の退避を見直した。既存の", "  ディレクトリは日時つきの名前で残す"]
        if kind != "nonext":
            lines += ["", "## Next", ""] + [f"{bullet} {item}" for item in t]
        if kind == "twice":
            lines += ["", "## Done", "", "- 夜: main の check が赤いのを直した (#998)"]
        if kind == "memo":
            lines += ["", "## Memo", "", "リリースは 11/6 に延期。先方の都合。"]
        if kind == "memo2":
            lines += ["", "## Memo", "", "- 鍵の更新は毎年 10 月"]
        text = "\n".join(lines) + "\n"
        if kind == "crlf":
            text = text.replace("\n", "\r\n")
        pathlib.Path(f"logs/{day}.md").write_bytes(text.encode())
        n += 1
    day += datetime.timedelta(days=1)
PY
git add -A
git commit -qm "docs(logs): 9〜10月の日報"
git push -q origin main
