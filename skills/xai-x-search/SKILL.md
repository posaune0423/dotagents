---
name: xai-x-search
description: Search X and the web with Grok x_search and save results with source URLs. Invoke for a research topic.
disable-model-invocation: true
metadata:
  { "openclaw": { "emoji": "🔎", "requires": { "config": ["skills.entries.xai-x-search.enabled"], "bins": ["bun"] } } }
---

# xAI X Search

Ask for the topic if absent, then use a one-sentence query with the xAI Responses API's `x_search` tool:

```sh
bun "<skill directory>/scripts/xai_x_search.ts" --query "..."
```

Optional flags:

- `--locale ja|global`
- `--days 30`
- `--out-dir data/xai-x-search`
- `--dry-run` (check payload without calling the API)

Review standard output and the saved files. Refine the query and rerun if needed.

## Output

Store the following files in `data/xai-x-search/`.

- `YYYYMMDD_HHMMSSZ_<locale>_x_search.md`
- `YYYYMMDD_HHMMSSZ_<locale>_x_search.txt`
- `YYYYMMDD_HHMMSSZ_<locale>_x_search.json`

Save the model output as-is with source URLs. Use the results directly in planning, specs, writing, or verification.
