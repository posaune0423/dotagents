---
name: xai-x-search
description: Grokのx_searchでXとWebを調査し、結果と根拠URLを保存する。調べるテーマがあるときに使う。
disable-model-invocation: true
metadata:
  { "openclaw": { "emoji": "🔎", "requires": { "config": ["skills.entries.xai-x-search.enabled"], "bins": ["bun"] } } }
---

# xAI X Search

テーマがあれば1文のクエリにまとめ、なければ聞く。xAI Responses APIの`x_search`を使う。

```sh
bun "<skill directory>/scripts/xai_x_search.ts" --query "..."
```

オプション

- `--locale ja|global`
- `--days 30`
- `--out-dir data/xai-x-search`
- `--dry-run`(API呼び出しなしでpayloadを確認)

標準出力と保存したファイルを読み、必要ならクエリを変えて再実行する。

## 出力

既定の保存先は`data/xai-x-search/`。

- `YYYYMMDD_HHMMSSZ_<locale>_x_search.md`
- `YYYYMMDD_HHMMSSZ_<locale>_x_search.txt`
- `YYYYMMDD_HHMMSSZ_<locale>_x_search.json`

モデル出力は整形せず根拠URLごと保存し、企画、仕様、執筆、検証に渡す。
