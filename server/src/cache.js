/** Simple TTL + LRU memory cache for wrap payloads. */

export function createCache({ ttlMs = 5 * 60_000, max = 200 } = {}) {
  const map = new Map();

  function get(key) {
    const hit = map.get(key);
    if (!hit) return null;
    if (Date.now() > hit.expires) {
      map.delete(key);
      return null;
    }
    map.delete(key);
    map.set(key, hit);
    return hit.value;
  }

  function set(key, value) {
    if (map.has(key)) map.delete(key);
    map.set(key, { value, expires: Date.now() + ttlMs });
    while (map.size > max) {
      const oldest = map.keys().next().value;
      map.delete(oldest);
    }
  }

  function stats() {
    return { size: map.size, max, ttlMs };
  }

  return { get, set, stats };
}
