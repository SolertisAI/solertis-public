relacionado con
- [D_Componentes_Global](../D_Componentes_Global.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)
- [00_Matriz_Resumen_Hardware](00_Matriz_Resumen_Hardware.md)
- [01_Cliente_Navegador_Edge](01_Cliente_Navegador_Edge.md)
- [03_Render_Backend_API_Workers](03_Render_Backend_API_Workers.md)

# Nodo 02: Vercel Edge Cloud Platform (`solertis-frontend`)

> **Rol en la topología (`D_Componentes.md` / `D_Despliegue_Global.md`):** Alojamiento del frontend **Next.js 16** (`prototipo/frontend`, proyecto Vercel `frontend` / `prj_eR6zif9qmYiNWulH5JeXKAgq2lUj`) bajo el dominio `solertis.dev` (DNS en DonDominio). Distribuye bundles estáticos/CSR globales por Vercel Edge CDN, inyecta headers globales de seguridad (CSP con `'wasm-unsafe-eval'`, HSTS, X-Frame-Options) y realiza rewrites HTTP de `/api/*` y `/v1/*` hacia `https://api.solertis.dev`.
> **Realidad actual:** No existe `vercel.json` ni `src/middleware.ts`; todas las rutas (`page.tsx`, `r/[slug]/page.tsx`, `rag/[id]/page.tsx`, `admin/page.tsx`, etc.) son **Client Components (`"use client"`)** servidos como shells estáticos desde el CDN, sin SSR pesado ni Server Actions.
> **Tipo de nodo:** **Nube con Autoescalado Elástico / CDN Edge** (Tier `Hobby / Pro` según `GUIA_DESPLIEGUE_PAAS.md`).

---

## 1. Presupuesto Máximo de Recursos y Margen de Seguridad

En Vercel Edge CDN + Serverless (plan Hobby / Pro), los límites reales son cuotas de plataforma por ejecución y transferencia mensual:

### Cálculo de Capacidad Útil Máxima (Fórmula de Margen de Seguridad)
- **Paso 1 — Overhead Fijo (Runtime Edge/Serverless):**
  - **RAM:** **128 MB** reservados por instancia Serverless/Node de Next.js para arranque de runtime (si se invoca alguna ruta dinámica) o ~**10%** en CDN Edge.
  - **vCPU:** **0.1 – 0.2 vCPU** de enrutamiento TLS/HTTP2 y evaluación de headers/rewrites.
- **Paso 2 — Margen de Seguridad (Nube con Autoescalado Elástico: 30% – 40%, usando 35%):**
  - **Capacidad Útil Máxima:** **65%** de la capacidad neta (absorbe *cold starts* y picos súbitos antes de que Vercel escale o aplique throttling de ancho de banda).

| Recurso | Presupuesto Bruto (Tier Hobby / Pro) | Overhead Fijo (Paso 1) | Capacidad Neta | Margen de Seguridad (35%) | Capacidad Útil Máxima (65% Neto) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **RAM** | **1,024 MB** (Hobby) / **2,048 MB** (Pro) por invocación Serverless *(CDN estático: gestionado)* | 128 MB (runtime Next.js) | 896 MB (Hobby) | 314 MB | **~582 MB** por función |
| **vCPU** | **0.6 – 1.0 vCPU** por invocación / **Edge distribuido** | 0.15 vCPU | 0.85 vCPU | 0.30 vCPU | **~0.55 vCPU** por invocación |
| **Disco** | **100 MB – 250 MB** (tamaño de deployment/bundles estáticos + `/tmp` 512 MB) | 20 MB (framework Next) | 230 MB | 80 MB | **~150 MB** de artefactos |
| **Ancho de banda** | **100 GB/mes** (Hobby) / **1 TB/mes** (Pro) — equivalente sostenido ~**0.3 – 3.0 Mbps** promedio mensual, con ráfagas CDN de **1,000+ Mbps** | 5% overhead TLS/headers | 95 GB (Hobby) | 33.25 GB | **~61.75 GB/mes** (Hobby) / **~617 GB/mes** (Pro) |
| **Cuotas de tiempo** | **Máximo operativo / espera:** | — | — | — | • Serverless Timeout: **10 s** (Hobby) / **60 s** (Fluid/Pro)<br/>• Edge Rewrite/Middleware: **25 s** límite inicial respuesta<br/>• CDN TTFB objetivo: **< 100 ms** |

---

## 2. Servicios en el Nodo — Valores Promedio (Uso Normal)

En operación normal (~5–15 usuarios concurrentes), Vercel sirve principalmente chunks JS/CSS estáticos cacheados en Edge (`304`/`200 HIT`) y aplica los headers CSP/HSTS configurados en `next.config.ts`. Nota: el frontend apunta mayormente directo a `NEXT_PUBLIC_API_BASE_URL=https://api.solertis.dev/api` (`D_Despliegue_Global.md`), usando rewrites `/api/*` y `/v1/*` solo cuando se invoca el mismo origen.

| Servicio | Carga (RPS ) | Réplicas | CPU | RAM Total | Red (Mbps Pico) | Disco | Pool Conexiones DB | [Ordenes_Complejidad_Big_O](Ordenes_Complejidad_Big_O.md) por consulta/usuario |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Vercel Global CDN (Assets estáticos Next.js 16 + `pdf.worker.min.mjs`)** (`CU01–CU22`) | 2 – 8 RPS | Edge PoPs globales (auto) | < 0.05 vCPU equivalente | Gestión CDN (0 MB SSR) | 5 – 15 Mbps | ~35 MB build estático | 0 | $O(1)$ lookup de hash de asset en caché Edge |
| **Next.js App Router Shells (`"use client"` en `/`, `/r/[slug]`, `/rag/[id]`, `/admin`, `/docs`)** | 0.5 – 2 RPS | Auto-escalado Edge/CDN | < 0.05 vCPU | < 64 MB | 1 – 3 Mbps | Incluido en build | 0 | $O(1)$ match en manifiesto de rutas estáticas |
| **Edge Headers (`next.config.ts` `/:path*` CSP + HSTS + X-Frame-Options)** | 2.5 – 10 RPS | Edge PoPs globales | < 0.02 vCPU | < 16 MB | < 0.2 Mbps | 0 MB | 0 | $O(1)$ evaluación de regla glob `/:path*` |
| **Rewrites Proxy (`/api/:path*`, `/v1/:path*` → `api.solertis.dev`)** | 0.2 – 1 RPS | Edge/Proxy Vercel | < 0.05 vCPU | < 64 MB | 0.5 – 2 Mbps | 0 MB | 0 | $O(1)$ reescritura de URL + proxy HTTP |
| **TOTAL NODO (Promedio)** | **~2.5 – 10 RPS** | **Edge Global** | **< 0.15 vCPU** | **< 144 MB** | **~6.5 – 20 Mbps** | **~35 MB** | **0** | — |

---

## 3. Servicios en el Nodo — Valores Pico (100 Usuarios Activos a la Vez)

Con **100 usuarios activos simultáneamente** (ej. campaña de tráfico o lanzamiento), si 100 usuarios cargan `/` o `/r/[slug]` en una ventana de 10–15 segundos, cada carga descarga el shell HTML + ~15–25 chunks JS/CSS + `pdf.worker` (si entra a ingesta), generando un pico de RPS de assets estáticos en el CDN.

| Servicio | Carga (RPS ) | Réplicas | CPU | RAM Total | Red (Mbps Pico) | Disco | Pool Conexiones DB | [Ordenes_Complejidad_Big_O](Ordenes_Complejidad_Big_O.md) por consulta/usuario |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Vercel Global CDN (Bundles JS/CSS + Fonts + Icons)** (`CU01–CU22`) | **80 – 250 RPS** (ráfagas de carga de página) | Edge PoPs globales (auto) | ~0.20 – 0.40 vCPU agregadas | Gestión CDN | **80 – 180 Mbps** (ráfaga inicial; amortiguada por caché navegador `immutable`) | ~35 MB build estático | 0 | $O(1)$ entrega desde Edge cache |
| **Next.js App Router Shells (`"use client"`)** | **15 – 40 RPS** | Auto-escalado Edge/CDN | ~0.10 – 0.20 vCPU | < 128 MB | 10 – 25 Mbps | Incluido en build | 0 | $O(1)$ match de ruta |
| **Edge Headers (`next.config.ts` `/:path*`)** | **95 – 290 RPS** | Edge PoPs globales | ~0.05 – 0.10 vCPU | < 32 MB | < 2 Mbps | 0 MB | 0 | $O(1)$ aplicación de headers |
| **Rewrites Proxy (`/api/:path*`, `/v1/:path*` → `api.solertis.dev`)** | **10 – 30 RPS** (si clientes usan rutas relativas) | Edge/Proxy Vercel | ~0.10 – 0.25 vCPU | ~128 – 256 MB | 10 – 30 Mbps | 0 MB | 0 | $O(1)$ proxy pass-through (limitado por timeout `10s` en Hobby si pasa por Serverless) |
| **TOTAL NODO (Pico 100 Usuarios)** | **~100 – 300 RPS** | **Edge Global** | **~0.45 – 0.95 vCPU** *(dentro de capacidad)* | **~256 – 416 MB** *(bajo 582 MB útiles)* | **~100 – 235 Mbps ráfaga** *(vigilar cuota mensual 61.75 GB Hobby)* | **~35 MB** | **0** | — |

### Veredicto de Capacidad (Realidad Actual)
- **Cómputo y Latencia:** Vercel Edge absorbe **sin saturación** 100 usuarios concurrentes porque todas las páginas son Client Components estáticos sin SSR costoso ni `middleware.ts`.
- **Puntos de atención reales:**
  1. **Transferencia mensual (Hobby 100 GB/mes):** Un pico sostenido de 100 usuarios cargando bundles pesados o rewrites puede consumir varios GB/día; en `Plan_Contingencia_Alta_Demanda.md` se prevé activar **Vercel Firewall (Attack Challenge Mode / Rate Limit)** en `/api/*` y `/r/*` ante tráfico abusivo.
  2. **Rewrites vs. llamada directa:** Las llamadas SSE (`/chat`) y de ingesta (`60s`) deben ir directo a `https://api.solertis.dev` (`NEXT_PUBLIC_API_BASE_URL`) para no chocar con el timeout de `10s` del tier Hobby en rewrites Serverless.
