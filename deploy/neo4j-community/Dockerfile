# ==============================================================================
# Solertis — Neo4j Community Edition 5 (Self-Hosted Multi-Tenant Layer: render_community)
# ==============================================================================
# Diseñado para desplegarse en Render.com como Private Service (`pserv`) con
# Persistent Disk montado en `/data` sobre un contenedor Standard (2 GB RAM).
#
# Presupuesto explícito de memoria (~1.22 GB heap+pagecache < 2.0 GB límite cgroup, anti-OOMKilled):
#   - JVM Heap Initial: 512 MB
#   - JVM Heap Max:     768 MB
#   - Page Cache:       450 MB
#   - OS / Direct / Netty / Bolt overhead: ~780 MB libres de margen de seguridad
# ==============================================================================

FROM neo4j:5.26-community

# Límites estrictos de memoria JVM y PageCache para contenedor de 2 GB RAM (Fase 1.3)
ENV NEO4J_server_memory_heap_initial__size=512m \
    NEO4J_server_memory_heap_max__size=768m \
    NEO4J_server_memory_pagecache_size=450m \
    NEO4J_db_memory_transaction_total_max=256m \
    NEO4J_db_memory_transaction_max=64m

# Timeouts duros de transacción y bloqueo para frenar queries costosas ("noisy neighbors")
ENV NEO4J_db_transaction_timeout=15s \
    NEO4J_db_lock_acquisition_timeout=10s

# Red interna Render: Bolt + HTTP :7474 (para HEALTHCHECK liviano, Fase 1.3).
# HTTPS se mantiene deshabilitado para ahorrar RAM.
ENV NEO4J_server_bolt_enabled=true \
    NEO4J_server_bolt_listen__address=0.0.0.0:7687 \
    NEO4J_server_http_enabled=true \
    NEO4J_server_https_enabled=false \
    NEO4J_server_http_listen__address=0.0.0.0:7474 \
    NEO4J_server_bolt_thread__pool__min__size=2 \
    NEO4J_server_bolt_thread__pool__max__size=32

# Seguridad y telemetría mínima
ENV NEO4J_dbms_usage__report_enabled=false \
    NEO4J_server_config_strict__validation_enabled=false

# Directorios sobre el Persistent Disk montado en /data
VOLUME ["/data"]

EXPOSE 7687 7474

# Fase 1.3: HEALTHCHECK HTTP liviano a :7474 (evita la segunda JVM efímera de
# cypher-shell +80-150 MB cada 30s). Usa bash /dev/tcp (sin dependencia de curl).
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=5 \
  CMD bash -c 'exec 3<>/dev/tcp/127.0.0.1/7474; printf "GET / HTTP/1.0\r\nHost: localhost\r\n\r\n" >&3; read -r statusline <&3; case "$statusline" in *200*) exit 0;; *) exit 1;; esac'
