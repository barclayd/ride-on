import { createApi } from '@ride-on/core/api';

declare const __API_URL__: string;
export const API_URL = __API_URL__;

// The token lives in the extension's own IndexedDB, not storage.local: it persists the same, but
// content scripts get the page's IndexedDB, so only the background (the API caller) can read it.
const auth = (
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest,
) =>
  new Promise<unknown>((resolve, reject) => {
    const open = indexedDB.open('ride-on');
    open.onupgradeneeded = () => open.result.createObjectStore('auth');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const request = op(
        open.result.transaction('auth', mode).objectStore('auth'),
      );
      open.result.close(); // closes once the transaction finishes
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    };
  });
export const getSecret = async <T>(key: string) =>
  (await auth('readonly', (store) => store.get(key))) as T | undefined;
export const setSecret = (key: string, value: unknown) =>
  auth('readwrite', (store) =>
    value == null ? store.delete(key) : store.put(value, key),
  );
export const getToken = () => getSecret<string>('token');
export const setToken = (token: string | null) => setSecret('token', token);

// Background only: content scripts and the popup never call the API directly. Marked pure so it stays
// out of their bundles.
export const api = /* @__PURE__ */ createApi({
  baseUrl: API_URL,
  getToken,
  setToken,
});
