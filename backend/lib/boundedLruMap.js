'use strict';

/**
 * Bounded LRU Map con TTL opcional basado en el orden de inserción nativo de `Map`.
 * Sin dependencias externas ni timers (`setTimeout`/`setInterval`).
 */
class BoundedLruMap {
  /**
   * @param {number | { maxSize?: number, ttlMs?: number }} [maxSizeOrOptions=500]
   * @param {number} [ttlMs=0]
   */
  constructor(maxSizeOrOptions = 500, ttlMs = 0) {
    let maxSize = 500;
    let resolvedTtl = 0;

    if (maxSizeOrOptions && typeof maxSizeOrOptions === 'object') {
      if (maxSizeOrOptions.maxSize !== undefined) maxSize = maxSizeOrOptions.maxSize;
      if (maxSizeOrOptions.ttlMs !== undefined) resolvedTtl = maxSizeOrOptions.ttlMs;
    } else {
      if (maxSizeOrOptions !== undefined) maxSize = maxSizeOrOptions;
      if (ttlMs !== undefined) resolvedTtl = ttlMs;
    }

    const numericMax = Number(maxSize);
    this.maxSize = Number.isFinite(numericMax) && numericMax >= 1 ? Math.floor(numericMax) : 500;
    const numericTtl = Number(resolvedTtl);
    this.ttlMs = Number.isFinite(numericTtl) && numericTtl > 0 ? numericTtl : 0;

    this._map = new Map();
    this._hasExpiringEntries = this.ttlMs > 0;
  }

  _isExpired(entry, now) {
    return entry.expiresAt > 0 && entry.expiresAt <= now;
  }

  /**
   * Elimina todas las entradas expiradas.
   * @param {number} [now=Date.now()]
   * @returns {number} Cantidad de entradas eliminadas.
   */
  pruneExpired(now = Date.now()) {
    if (!this._hasExpiringEntries) return 0;
    let removed = 0;
    let stillHasExpiring = this.ttlMs > 0;

    for (const [key, entry] of this._map.entries()) {
      if (entry.expiresAt > 0) {
        if (entry.expiresAt <= now) {
          this._map.delete(key);
          removed += 1;
        } else {
          stillHasExpiring = true;
        }
      }
    }

    this._hasExpiringEntries = stillHasExpiring;
    return removed;
  }

  get(key) {
    const entry = this._map.get(key);
    if (!entry) return undefined;

    if (this._isExpired(entry, Date.now())) {
      this._map.delete(key);
      return undefined;
    }

    // Refrescar recencia LRU moviendo la entrada al final
    this._map.delete(key);
    this._map.set(key, entry);
    return entry.value;
  }

  set(key, value, ttlMsOverride) {
    let effectiveTtl = this.ttlMs;
    if (ttlMsOverride !== undefined) {
      const numericOverride = Number(ttlMsOverride);
      effectiveTtl = Number.isFinite(numericOverride) && numericOverride > 0 ? numericOverride : 0;
    }

    const expiresAt = effectiveTtl > 0 ? Date.now() + effectiveTtl : 0;
    if (expiresAt > 0) this._hasExpiringEntries = true;

    if (this._map.has(key)) {
      this._map.delete(key);
    }
    this._map.set(key, { value, expiresAt });

    while (this._map.size > this.maxSize) {
      const oldestKey = this._map.keys().next().value;
      this._map.delete(oldestKey);
    }

    return this;
  }

  has(key) {
    const entry = this._map.get(key);
    if (!entry) return false;

    if (this._isExpired(entry, Date.now())) {
      this._map.delete(key);
      return false;
    }

    return true;
  }

  delete(key) {
    return this._map.delete(key);
  }

  clear() {
    this._map.clear();
    this._hasExpiringEntries = this.ttlMs > 0;
  }

  get size() {
    if (this._hasExpiringEntries) {
      this.pruneExpired();
    }
    return this._map.size;
  }

  *keys() {
    const now = Date.now();
    for (const [key, entry] of this._map.entries()) {
      if (this._isExpired(entry, now)) {
        this._map.delete(key);
        continue;
      }
      yield key;
    }
  }

  *values() {
    const now = Date.now();
    for (const [key, entry] of this._map.entries()) {
      if (this._isExpired(entry, now)) {
        this._map.delete(key);
        continue;
      }
      yield entry.value;
    }
  }

  *entries() {
    const now = Date.now();
    for (const [key, entry] of this._map.entries()) {
      if (this._isExpired(entry, now)) {
        this._map.delete(key);
        continue;
      }
      yield [key, entry.value];
    }
  }

  [Symbol.iterator]() {
    return this.entries();
  }
}

module.exports = { BoundedLruMap };
