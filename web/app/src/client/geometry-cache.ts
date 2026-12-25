import type { Line } from '../geometry.ts';

// Library geometry in IndexedDB by `routeId@version` (SPEC §12.4), which never changes for a version:
// each route's line, and its heights once its detail has been open. Callers treat any failure (a private
// window, blocked storage) as a cache miss.

const STORES = ['lines', 'heights'] as const;
type Store = (typeof STORES)[number];

const open = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('ride-on', 2);
    request.onupgradeneeded = () => {
      for (const store of STORES)
        if (!request.result.objectStoreNames.contains(store))
          request.result.createObjectStore(store);
    };
    request.onsuccess = () => {
      // Another tab may need to upgrade, so this one never holds it up.
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });

const write = async (
  fill: (store: (name: Store) => IDBObjectStore) => void,
) => {
  const db = await open();
  try {
    const transaction = db.transaction(STORES, 'readwrite');
    fill((name) => transaction.objectStore(name));
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = transaction.onabort = () =>
        reject(transaction.error);
    });
  } finally {
    db.close();
  }
};

/**
 * The cached lines and heights for `keys`. Every other key goes, so old versions and deleted routes
 * don't pile up.
 */
export const cached = async (keys: readonly string[]) => {
  const wanted = new Set(keys);
  const lines = new Map<string, Line>();
  const heights = new Map<string, number[]>();
  await write((store) => {
    const read = (name: Store, into: Map<string, unknown>) => {
      const request = store(name).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (typeof cursor.key === 'string' && wanted.has(cursor.key))
          into.set(cursor.key, cursor.value);
        else cursor.delete();
        cursor.continue();
      };
    };
    read('lines', lines);
    read('heights', heights);
  });
  return { lines, heights };
};

export const saveLines = (lines: ReadonlyMap<string, Line>) =>
  write((store) => {
    for (const [key, line] of lines) store('lines').put(line, key);
  });

export const saveHeights = (key: string, heights: number[]) =>
  write((store) => {
    store('heights').put(heights, key);
  });
