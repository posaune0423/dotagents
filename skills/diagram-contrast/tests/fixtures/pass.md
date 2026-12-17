# Passing diagrams

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#ddf4ff", "primaryTextColor": "#111111", "primaryBorderColor": "#0969da", "lineColor": "#6e7781", "textColor": "#111111", "edgeLabelBackground": "#ffffff", "tertiaryColor": "#ffffff", "clusterBkg": "#f6f8fa", "titleColor": "#111111"}}}%%
flowchart LR
  subgraph host[Host]
    a[Collector] -->|writes| b[(Store)]
  end
  b -->|reads| c[Report]
  classDef strong fill:#0550ae,color:#ffffff,stroke:#0550ae
  class c strong
  linkStyle 1 stroke:#0969da,color:#111111
```

```mermaid
---
config:
  theme: base
  themeVariables:
    primaryColor: "#ddf4ff"
    primaryTextColor: "#111111"
    lineColor: "#6e7781"
    textColor: "#111111"
    tertiaryColor: "#ffffff"
    rowOdd: "#ffffff"
    rowEven: "#f6f8fa"
---
erDiagram
  users ||--o{ orders : "places"
```
