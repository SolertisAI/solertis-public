# Solertis

Plataforma para **crear, evaluar, monetizar y consumir nodos GraphRAG y herramientas MCP**, con economía de incentivos (escrow/campañas), arquitectura híbrida (**PostgreSQL + Neo4j / Pinecone**) y un módulo de **aprendizaje continuo** que evalúa y mejora el conocimiento a partir del uso real.

## Stack Tecnológico

| Capa | Tecnologías |
| :--- | :--- |
| **Frontend** | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, TanStack Query v5, Edge AI (`@huggingface/transformers`) |
| **Backend API** | Node.js 22 LTS, Express 5, arquitectura BCE + Patrones GoF, `@modelcontextprotocol/sdk`, ONNX (`onnxruntime-node`) |
| **Base de Datos y Auth** | Supabase (PostgreSQL 17.6, RLS 100%, Vault KMS, Supabase Auth + MFA TOTP) |
| **Grafo y Vectores** | Neo4j (`aura_personal` / `render_community` / BYODB) y Pinecone (BYODB) |
| **Caché y Estado** | Redis / Upstash Redis (con fallback en memoria local) |

## Estructura del Repositorio

- `frontend/`: Aplicación web Next.js 16 + React 19 + TypeScript.
- `backend/`: API REST/SSE/MCP en Node.js 22 + Express 5 + workers de background.
- `supabase/migrations/`: Migraciones SQL de esquema, RLS, índices y RPCs.
- `deploy/neo4j-community/`: Dockerfile de referencia para Neo4j 5 Community auto-hospedado.
- `render.yaml`: Blueprint de referencia para despliegue en Render.
- `docs/`: Documentación técnica y funcional sanitizada.
- `graphify-out/`: Mapa de conocimiento y dependencias del código fuente.

## Documentación

- **Índice de arquitectura y casos de uso**: [docs/general/INDEX.md](docs/general/INDEX.md)
- **Manual de usuario**: [docs/MANUAL_USUARIO.md](docs/MANUAL_USUARIO.md)
- **Mapa de código (Graphify)**: [graphify-out/GRAPH_REPORT.md](graphify-out/GRAPH_REPORT.md)

## Inicio Rápido (Desarrollo Local)

### Requisitos
- **Node.js 22 LTS** (o superior)
- **npm**
- Instancia de **Supabase** (PostgreSQL) y opcionalmente **Neo4j** / **Pinecone** / **Redis**.

### 1. Variables de entorno

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env.local
```

Completa los valores necesarios en `backend/.env` y `frontend/.env.local`. **Nunca subas archivos `.env` reales al repositorio.**

### 2. Iniciar el Backend (puerto `5000`)

```bash
cd backend
npm install
npm run dev
```

### 3. Iniciar el Frontend (puerto `3000`)

```bash
cd frontend
npm install
npm run dev
```

Abre [http://localhost:3000](http://localhost:3000).

## Verificación y Tests

```bash
# Backend (Jest)
cd backend && npm test

# Frontend (TypeScript)
cd frontend && npx tsc --noEmit
```

## Contribuir y Seguridad

- Guía de contribución: [CONTRIBUTING.md](CONTRIBUTING.md)
- Reporte de vulnerabilidades: [SECURITY.md](SECURITY.md)

## Licencia

Distribuido bajo la licencia **GNU Affero General Public License v3.0 (AGPL-3.0 — Open Source)**.  
`Copyright (c) 2026 SolertisAI (Simon Lozada)` — Ver el texto completo en [LICENSE](LICENSE).
