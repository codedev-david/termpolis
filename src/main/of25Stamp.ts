// OF25-DIAG (never lands): named spans of launch-time memory work, kept on this process's globalThis for the
// gpu-stuck spec. A span shorter than 1 ms is not kept (ensureHnsw's no-op on every search would flood it).

type Of25Store = { stamps: [string, number, number][] }

function store(): Of25Store {
  const g = globalThis as unknown as { __of25stamps?: Of25Store }
  return (g.__of25stamps ??= { stamps: [] })
}

export const of25Now = (): number => performance.timeOrigin + performance.now()

/** OF25-PREBURST (never lands): keep the span [a, b] under `name` whatever its length (the forced write's phases). */
export function of25Span(name: string, a: number, b: number): void {
  const s = store().stamps
  if (s.length >= 4000) s.shift()
  s.push([name, a, b])
}

export function of25Stamps(): [string, number, number][] { return store().stamps.slice() }

/** Run `fn` and keep its span (epoch ms) under `name`; a promise is timed to its settling. Never changes the result. */
export function of25Wrap<T>(name: string, fn: () => T): T {
  const a = of25Now()
  const done = (): void => {
    const b = of25Now()
    const s = store().stamps
    if (b - a >= 1) { if (s.length >= 4000) s.shift(); s.push([name, a, b]) }
  }
  let r: T
  try { r = fn() } catch (e) { done(); throw e }
  if (r && typeof (r as unknown as PromiseLike<unknown>).then === 'function') (r as unknown as PromiseLike<unknown>).then(done, done)
  else done()
  return r
}
