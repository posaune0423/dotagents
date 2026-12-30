---
name: mermaid-er-diagram
description: Draw Mermaid erDiagram blocks for database tables and relationships. Show keys, types, constraints, cardinality, and relevant indexes. For non-ER Mermaid diagrams use diagram-contrast for style.
---

# Mermaid ER Diagrams

- Show all tables and columns in scope, grouped by role. Include types and mark each PK, FK, and UK, including every column in a composite key.
- Label every relationship and match its cardinality to the business rules. Show many-to-many relationships through the junction table as two one-to-many lines, with no direct shortcut.
- In comments, record relevant indexes and constraints and explain non-obvious columns.

## Light and Dark Themes

Start every diagram you hand back with this header, so GitHub, VS Code, and Obsidian draw it the same way on light and dark pages. Relationship labels sit on `tertiaryColor` at 50% opacity, so keep text at `#111111`. Before handing a diagram back, run the checker from [diagram-contrast](../diagram-contrast/SKILL.md) and fix every `FAIL` line.

## Complete Example

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#ddf4ff", "primaryTextColor": "#111111", "primaryBorderColor": "#0969da", "lineColor": "#6e7781", "textColor": "#111111", "edgeLabelBackground": "#ffffff", "tertiaryColor": "#ffffff", "clusterBkg": "#f6f8fa", "titleColor": "#111111", "rowOdd": "#ffffff", "rowEven": "#f6f8fa"}}}%%
erDiagram
    %% Master Tables
    users {
        bigint id PK "Auto-increment"
        varchar email UK "Login email"
        varchar password_hash "Bcrypt hash"
        varchar display_name
        boolean is_active "Soft delete flag"
        timestamp created_at
        timestamp updated_at
    }

    categories {
        int id PK
        varchar name UK "Category name"
        int parent_id FK "Self-reference for hierarchy"
        int sort_order "Display order"
    }

    products {
        bigint id PK
        int category_id FK
        varchar sku UK "Stock keeping unit"
        varchar name
        text description
        decimal price "Unit price"
        int stock_quantity
        boolean is_published
        timestamp created_at
    }

    %% Transaction Tables
    orders {
        bigint id PK
        bigint user_id FK
        varchar order_number UK "ORD-YYYYMMDD-XXXXX"
        varchar status "pending/confirmed/shipped/delivered"
        decimal subtotal
        decimal tax
        decimal total
        timestamp ordered_at
    }

    order_items {
        bigint id PK
        bigint order_id FK
        bigint product_id FK
        int quantity
        decimal unit_price "Price at purchase time"
        decimal subtotal
    }

    payments {
        bigint id PK
        bigint order_id FK
        varchar payment_method "card/bank/wallet"
        varchar status "pending/completed/failed"
        decimal amount
        timestamp paid_at
    }

    %% Relationships
    categories ||--o{ categories : "parent"
    categories ||--o{ products : "contains"
    users ||--o{ orders : "places"
    orders ||--|{ order_items : "contains"
    products ||--o{ order_items : "purchased_in"
    orders ||--o| payments : "paid_by"
```

## Index & Constraint Notation

For indexes and composite keys, use comments:

```mermaid
erDiagram
    order_items {
        bigint id PK
        bigint order_id FK "idx: order_items_order_id"
        bigint product_id FK "idx: order_items_product_id"
        int quantity
    }

    %% Composite unique constraint example
    user_roles {
        bigint user_id PK "Composite PK (part 1)"
        bigint role_id PK "Composite PK (part 2)"
        timestamp assigned_at "Assigned time"
    }
```
