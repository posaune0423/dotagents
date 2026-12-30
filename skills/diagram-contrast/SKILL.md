---
name: diagram-contrast
description: Check color contrast when creating or editing Mermaid blocks or draw.io files. Use a pinned theme, explicit colors, and the contrast checker for light and dark pages.
---

# Diagram contrast

## Rules

1. **Set fill and text colors together** for nodes, clusters, and labels, e.g. Mermaid `classDef warn fill:#fff8c5,color:#111111,stroke:#9a6700`. Put free text or edge labels on a fill. No bare-page text color reaches the target on both backgrounds (`#797979` reaches 4.35:1).
2. **Contrast thresholds.** Text needs 4.5:1 against its own surface. Lines that sit on the page (edges, borders) need 3:1 against both `#ffffff` and `#0d1117`.
3. **Mermaid: pin the theme.** Start every block with the header below. With `default`, `dark`, or no directive, each viewer swaps in its own palette. ER relationship labels sit on `tertiaryColor` at 50% opacity, so the page shows through. Text darker than about `#161b22` stays at 4.5:1 there.
4. **draw.io.** Set `background` on `mxGraphModel`, and explicit `fillColor`, `fontColor`, and `strokeColor` on labelled cells and edges, e.g. `fillColor=#ddf4ff;fontColor=#111111;strokeColor=#0969da;`. Give edge labels `labelBackgroundColor`. This carries the background into PNG and lets dark mode recolor each pair together.

```text
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#ddf4ff", "primaryTextColor": "#111111", "primaryBorderColor": "#0969da", "lineColor": "#6e7781", "textColor": "#111111", "edgeLabelBackground": "#ffffff", "tertiaryColor": "#ffffff", "clusterBkg": "#f6f8fa", "titleColor": "#111111"}}}%%
```

## Palette

Ratios come from the checker below.

| Use                           | Colors                                                                                                        | Contrast                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `#111111` text on light fill  | `#ffffff`, `#f6f8fa` grey, `#ddf4ff` blue, `#dafbe1` green, `#fff8c5` yellow, `#ffebe9` red, `#fbefff` purple | 16.5 to 18.9                           |
| `#ffffff` text on strong fill | `#0550ae` blue, `#116329` green, `#a40e26` red, `#6639ba` purple, `#7d4e00` brown, `#24292f` grey             | 7.1 to 14.7                            |
| Lines and borders on the page | `#6e7781` grey, `#0969da` blue, `#1a7f37` green, `#cf222e` red, `#8250df` purple                              | 3.5 or more on `#ffffff` and `#0d1117` |

## Check before handing a diagram back

```bash
bun "<skill directory>/scripts/check-contrast.ts" diagram.mmd README.md architecture.drawio
```

It reads `.mmd` files, Mermaid blocks in Markdown, and `.drawio` files (compressed pages too). It prints one line per text/surface pair and canvas line, and exits 1 if any pair fails or a color is left to the theme. `--json` prints the same checks as JSON. Fix every `FAIL` line, then run it again.

It does not read inline HTML colors in draw.io labels. It also does not cover Mermaid diagram types that draw text straight on the page, such as sequence messages, gantt charts, and titles. Its Mermaid model follows mermaid-cli 12.4.1; other renderers may differ, so look at a dark render when the diagram matters.
