// The database transaction is also the lock between tabs/windows. Never
// replace a payload that has already been accepted for the same UTC date.
export function createDailyPayloadCache(indexedDBImpl = globalThis.indexedDB) {
  const memory = new Map();
  let dbPromise;
  const open = () => {
    if (!indexedDBImpl) return Promise.resolve(null);
    dbPromise ??= new Promise((resolve) => {
      try {
        const request = indexedDBImpl.open('tether-daily-payload-v1', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('payloads');
        request.onsuccess = () => resolve(request.result);
        request.onerror = request.onblocked = () => resolve(null);
      } catch { resolve(null); }
    });
    return dbPromise;
  };

  const transact = async (mode, action) => {
    const db = await open();
    if (!db) throw new Error('Daily cache database unavailable');
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction('payloads', mode);
        const store = tx.objectStore('payloads');
        let value;
        action(store, (result) => { value = result; });
        tx.oncomplete = () => resolve(value);
        tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Daily cache transaction failed'));
      } catch (error) { reject(error); }
    });
  };

  // Keep a session mirror only of previously accepted values, never an
  // uncommitted candidate from a failed shared transaction.
  const committed = (key, value) => {
    if (!memory.has(key) && value != null) memory.set(key, value);
    return memory.get(key) ?? null;
  };

  return {
    get: async (key) => {
      if (!indexedDBImpl) return committed(key, null);
      try {
        const value = await transact('readonly', (store, finish) => {
          const request = store.get(key);
          request.onsuccess = () => finish(request.result ?? null);
        });
        return committed(key, value);
      } catch {
        return committed(key, null);
      }
    },
    accept: async (key, payload) => {
      // A browser without IndexedDB has no shared persistent state.
      // If IndexedDB exists but fails, its previous value is unknown:
      // fail closed rather than accepting a possibly conflicting puzzle.
      if (!indexedDBImpl) return committed(key, payload);
      try {
        const value = await transact('readwrite', (store, finish) => {
          const request = store.get(key);
          request.onsuccess = () => {
            const accepted = request.result ?? memory.get(key) ?? payload;
            if (!request.result) store.add(accepted, key);
            // Bound storage per endpoint, retaining the last seven UTC dates.
            const separator = key.lastIndexOf('|');
            const prefix = key.slice(0, separator + 1);
            const cutoff = new Date(Date.parse(key.slice(separator + 1) + 'T00:00:00Z') - 6 * 86400000)
              .toISOString().slice(0, 10);
            const keys = store.getAllKeys();
            keys.onsuccess = () => {
              for (const oldKey of keys.result) {
                if (typeof oldKey === 'string' && oldKey.startsWith(prefix)
                  && oldKey.slice(prefix.length) < cutoff) store.delete(oldKey);
              }
            };
            finish(accepted);
          };
        });
        return committed(key, value);
      } catch {
        return committed(key, null);
      }
    },
  };
}
