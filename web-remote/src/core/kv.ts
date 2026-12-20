/** The small string store the page keeps its state in. IndexedDB in the browser
 *  (`idb.ts`), a Map in tests. Values are strings the caller already encoded:
 *  the encrypted vault blob, and the plain unlock-attempt counter. */
export interface KeyValueStore {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}
