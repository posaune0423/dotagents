---
name: mermaid-er-diagram
description: Generate professional, accurate Mermaid ER diagrams with complete database metadata. Use when creating ER diagrams that need to display all database information including primary keys (PK), foreign keys (FK), indexes, composite keys, data types, cardinality (1:1, 1:n, n:n), and comments. Triggers on requests for database diagrams, schema visualization, table relationship diagrams, or any Mermaid erDiagram creation.
---

# Mermaid ER Diagram Skill

Generate precise, readable Mermaid ER diagrams with complete database metadata.

## Rules

- Draw a many-to-many relationship through its junction table: one 1:n line from each side, and no direct n:n line beside it.
- Label every relationship, and comment columns whose meaning is not obvious.

## Light and Dark Themes

Start every diagram you hand back with this header, so GitHub, VS Code, and Obsidian draw it the same way on light and dark pages. Relationship labels sit on `tertiaryColor` at 50% opacity, so keep text at `#111111`. Before handing a diagram back, run the checker from [diagram-contrast](../diagram-contrast/SKILL.md) and fix every `FAIL` line.

```text
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#ddf4ff", "primaryTextColor": "#111111", "primaryBorderColor": "#0969da", "lineColor": "#6e7781", "textColor": "#111111", "edgeLabelBackground": "#ffffff", "tertiaryColor": "#ffffff", "clusterBkg": "#f6f8fa", "titleColor": "#111111", "rowOdd": "#ffffff", "rowEven": "#f6f8fa"}}}%%
```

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

## Output Checklist

Before finalizing, verify:

- [ ] All PKs marked with `PK`
- [ ] All FKs marked with `FK`
- [ ] Composite keys are represented by marking each participating column as `PK`
- [ ] Data types are specified for all columns
- [ ] Cardinality accurately reflects business rules
- [ ] Relationship labels are meaningful
- [ ] Comments explain non-obvious columns
- [ ] Indexes noted in comments where relevant
- [ ] Tables logically grouped (masters vs transactions)
- [ ] Theme header present, and the diagram-contrast checker reports no `FAIL`
