relacionado con
- [D_Entidad_Relacion](D_Entidad_Relacion.md)
- [CU01_Crear_Configurar_Nodo_RAG](../casos_de_uso/CU01_Crear_Configurar_Nodo_RAG.md)
- [CU04_Crear_Financiar_Campana_Escrow](../casos_de_uso/CU04_Crear_Financiar_Campana_Escrow.md)
- [CU08_Consulta_Chat_RAG_ReAct](../casos_de_uso/CU08_Consulta_Chat_RAG_ReAct.md)
- [CU11_Gateway_OpenAI_Compatible](../casos_de_uso/CU11_Gateway_OpenAI_Compatible.md)
- [CU12_Consumir_RAG_Servidor_MCP](../casos_de_uso/CU12_Consumir_RAG_Servidor_MCP.md)
- [CU17_CU18_Financiero_Tesoreria](../casos_de_uso/CU17_CU18_Financiero_Tesoreria.md)
- [CU20_Recargar_Saldo_PayPal](../casos_de_uso/CU20_Recargar_Saldo_PayPal.md)

# DER 01 — Dominio de Identidad, Billetera, API Keys y Pagos PayPal

Modela a los usuarios (`users`), sus insignias ganadas (`user_badges`) y pre-reservadas por email (`pending_badges`), llaves de consumo (`consumer_api_keys`), movimientos contables (`transactions`), órdenes idempotentes de PayPal (`paypal_payments`), retenciones en garantía (`escrow_holds`) e ingresos mensuales por creador (`user_monthly_revenue`).

## 1. Diagrama Entidad-Relación del Dominio

```mermaid
erDiagram
    users {
        uuid id PK
        text username
        text headline
        text bio
        text email UK
        text location
        text website
        text avatar_style
        text avatar_seed
        text preferred_role
        text pronouns
        text_array skills
        text github
        text twitter
        text linkedin
        integer rags_created
        integer contributions
        numeric trust_score
        numeric credits
        timestamptz created_at
        text avatar_url
        boolean contributor_mode
    }
    user_badges {
        uuid id PK
        uuid user_id FK
        text badge_type UK
        timestamptz earned_at
    }
    pending_badges {
        uuid id PK
        text email UK
        text badge_type UK
        timestamptz created_at
    }
    consumer_api_keys {
        uuid id PK
        uuid user_id FK
        text rag_id FK
        timestamptz created_at
        varchar provider_name
        text provider_api_key_encrypted
        text api_key_hash UK
        text api_key_prefix
        text name
        text status
        timestamptz revoked_at
    }
    transactions {
        uuid id PK
        uuid user_id FK
        numeric amount
        text type
        text description
        timestamp created_at
        uuid reference_id
        text resource_id
        text resource_type
        integer platform_fee_cents
        integer creator_earnings_cents
    }
    paypal_payments {
        uuid id PK
        text paypal_order_id UK
        text capture_id
        uuid user_id FK
        numeric amount
        text badge_type
        text status
        timestamp created_at
        timestamp captured_at
        timestamptz updated_at
    }
    escrow_holds {
        uuid id PK
        uuid user_id FK
        numeric amount
        text status
        timestamptz expires_at
        timestamptz settled_at
        numeric real_cost
        text description
        timestamptz created_at
        integer amount_cents
        text idempotency_key
        jsonb response_payload
    }
    user_monthly_revenue {
        uuid id PK
        uuid user_id FK
        date year_month
        integer revenue_cents
        integer transactions_count
        timestamptz created_at
    }
    users ||--o{ consumer_api_keys : "user_id"
    users ||--o{ escrow_holds : "user_id"
    users ||--o{ paypal_payments : "user_id"
    users ||--o{ transactions : "user_id"
    users ||--o{ user_badges : "user_id"
    users ||--o{ user_monthly_revenue : "user_id"
```

---

## 2. Tablas Incluidas en este Dominio (8)

- `public.users` (22 columnas)
- `public.user_badges` (4 columnas)
- `public.pending_badges` (4 columnas)
- `public.consumer_api_keys` (11 columnas)
- `public.transactions` (11 columnas)
- `public.paypal_payments` (10 columnas)
- `public.escrow_holds` (12 columnas)
- `public.user_monthly_revenue` (6 columnas)
