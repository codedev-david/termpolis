/**
 * A very small IndexedDB stand-in: just enough surface for openIdbStore
 * (open with an upgrade step, one object store, get/put/delete requests that
 * answer later, and errors on demand).
 */
export interface FakeIdbOptions {
  /** Error the open request fails with. */
  openError?: unknown
  /** Error every get/put/delete request fails with. */
  requestError?: unknown
  /** Skip the upgrade step, as when the store already exists. */
  existing?: Map<string, unknown>
}

type Handler = (() => void) | null

class FakeRequest<T> {
  onsuccess: Handler = null
  onerror: Handler = null
  onupgradeneeded: Handler = null
  result!: T
  error: unknown = null
}

export function fakeIndexedDb(options: FakeIdbOptions = {}): {
  factory: IDBFactory
  data: Map<string, unknown>
  upgrades: () => number
  opened: () => { name: string; version: number | undefined }[]
} {
  const data = options.existing ?? new Map<string, unknown>()
  let upgrades = 0
  const opened: { name: string; version: number | undefined }[] = []

  const answer = <T>(request: FakeRequest<T>, run: () => T): FakeRequest<T> => {
    setTimeout(() => {
      if (options.requestError !== undefined) {
        request.error = options.requestError
        request.onerror?.()
        return
      }
      request.result = run()
      request.onsuccess?.()
    }, 0)
    return request
  }

  const objectStore = {
    get: (key: string) => answer(new FakeRequest<unknown>(), () => data.get(key)),
    put: (value: unknown, key: string) =>
      answer(new FakeRequest<string>(), () => {
        data.set(key, value)
        return key
      }),
    delete: (key: string) =>
      answer(new FakeRequest<undefined>(), () => {
        data.delete(key)
        return undefined
      }),
  }
  const db = {
    createObjectStore: () => objectStore,
    transaction: () => ({ objectStore: () => objectStore }),
  }

  const factory = {
    open: (name: string, version?: number) => {
      opened.push({ name, version })
      const request = new FakeRequest<typeof db>()
      request.result = db
      setTimeout(() => {
        if (options.openError !== undefined) {
          request.error = options.openError
          request.onerror?.()
          return
        }
        if (options.existing === undefined) {
          upgrades++
          request.onupgradeneeded?.()
        }
        request.onsuccess?.()
      }, 0)
      return request
    },
  }
  return {
    factory: factory as unknown as IDBFactory,
    data,
    upgrades: () => upgrades,
    opened: () => opened,
  }
}
