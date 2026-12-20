import type { KeyValueStore } from './kv'

const DB_NAME = 'termpolis-remote'
const STORE = 'kv'

function asError(request: { error: unknown }, fallback: string): Error {
  return request.error instanceof Error ? request.error : new Error(fallback)
}

/** A KeyValueStore on IndexedDB, one object store, string keys and string values.
 *  The factory is a parameter so tests can hand in a stand-in; the page passes
 *  `window.indexedDB`. Nothing here is ever written to localStorage. */
export function openIdbStore(factory: IDBFactory): Promise<KeyValueStore> {
  return new Promise((resolve, reject) => {
    const opening = factory.open(DB_NAME, 1)
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore(STORE)
    }
    opening.onerror = () => reject(asError(opening, 'Could not open the browser storage.'))
    opening.onsuccess = () => {
      const db = opening.result

      function run<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
        return new Promise<T>((done, fail) => {
          const request = act(db.transaction(STORE, mode).objectStore(STORE))
          request.onsuccess = () => done(request.result)
          request.onerror = () => fail(asError(request, 'Browser storage failed.'))
        })
      }

      resolve({
        get: async (key) => {
          const value = await run<unknown>('readonly', (s) => s.get(key))
          return typeof value === 'string' ? value : null
        },
        set: async (key, value) => {
          await run('readwrite', (s) => s.put(value, key))
        },
        delete: async (key) => {
          await run('readwrite', (s) => s.delete(key))
        },
      })
    }
  })
}
