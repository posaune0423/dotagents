import { expect, test } from "bun:test"
import { fixTypography } from "../ja-typography"

test("fixes both Japanese/ASCII boundaries and width in headings and prose", () => {
  const source = "# API の仕様（第３版）\r\n\r\n日本語 API を使い、３ 件を比較：A＆B、割引３０％！次は？\r\n"
  const expected = "# APIの仕様(第3版)\r\n\r\n日本語APIを使い、3件を比較:A&B、割引30%！次は？\r\n"
  expect(fixTypography(source)).toBe(expected)
  expect(fixTypography(expected)).toBe(expected)
  expect(fixTypography("続きます！APIの例はA？Bです？\n")).toBe("続きます！APIの例はA?Bです？\n")
  expect(fixTypography("\uFEFF日本語の例 API：４ 件。\r")).toBe("\uFEFF日本語の例API:4件。\r")
})

test("preserves Markdown syntax, code, quotes, links, paths and frontmatter", () => {
  const protectedText = [
    "---",
    "項目：３: 設定 API",
    "---",
    "",
    "> 原文 API （３）",
    "> そのまま",
    "",
    "```sh",
    "echo '日本語 API：３'",
    "```",
    "",
    "    echo 日本語 API：４",
    "",
    "- `日本語 API：３`、引用「日本語 `API` ：３」と“日本語 API（４）”と＂日本語 API（５）＂。",
    "- https://example.test/資料：３ と [日本語 API（３）](./資料／第３版.md)",
    "- /tmp/設定、 ./仕様３.md と docs/手順：３.md と 設定３.md",
    "- <code>コマンド API：４</code>を引用する。",
    "- $ git commit -m '日本語 API：３'",
    "- git log --grep=日本語：３",
    "",
    "| 項目 | 値 |",
    "| --- | --- |",
    "| **説明** | `例 API：４` |",
  ].join("\n")
  expect(fixTypography(protectedText)).toBe(protectedText)
  expect(fixTypography("- 日本語 API を使う *日本語 ３ 件*\n")).toBe("- 日本語APIを使う *日本語3件*\n")
  expect(fixTypography("| 説明 | 値 |\n| --- | --- |\n| API の説明 | ３ 件 |\n")).toBe(
    "| 説明 | 値 |\n| --- | --- |\n| APIの説明 | 3件 |\n",
  )
})

test("preserves English and skips conversions that would create Markdown syntax", () => {
  expect(fixTypography("中文 API （３）。\n")).toBe("中文 API （３）。\n")
  expect(fixTypography("# English（３）\nAn English introduction.\n")).toBe(
    "# English（３）\nAn English introduction.\n",
  )
  expect(fixTypography("＃ 日本語の見出し候補\n\n日本語 ３ 件。\n")).toBe("＃ 日本語の見出し候補\n\n日本語3件。\n")
  expect(fixTypography("例では &#１２； と ＆amp; を、３ 件そのまま表示する。\n")).toBe(
    "例では &#１２； と ＆amp; を、3件そのまま表示する。\n",
  )
  expect(fixTypography("例は \\（３\\）と＼*をそのまま表示する。\n")).toBe("例は \\（3\\）と＼*をそのまま表示する。\n")
})
