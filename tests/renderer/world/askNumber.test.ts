import { afterEach, describe, expect, it, vi } from 'vitest'

// FLAKES R4 (FR4-1, Opus L2): a pane's numbers are unique across loads of the page, so a run asked for before a reload
// never carries a number the new load gives. Each load of the module is a load of the page.
const load = async (words?: [number, number]): Promise<() => number> => {
  vi.resetModules()
  if (words) {
    vi.spyOn(crypto, 'getRandomValues').mockImplementationOnce(<T extends ArrayBufferView | null>(a: T): T => {
      const r = a as unknown as Uint32Array
      r[0] = words[0]
      r[1] = words[1]
      return a
    })
  }
  return (await import('../../../src/renderer/src/components/World/askNumber')).nextAsk
}

describe('askNumber', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('starts each load from its own random base below 2^48, and counts up by one within a load', async () => {
    const first = await load([0x10001, 5]) // the high word keeps only its low 16 bits
    expect(first()).toBe(0x100000000 + 6)
    expect(first()).toBe(0x100000000 + 7)
    const reloaded = await load([0x2ffff, 0xffffffff])
    expect(reloaded()).toBe(0xffff * 0x100000000 + 0xffffffff + 1)
    expect(Number.isSafeInteger(0xffff * 0x100000000 + 0xffffffff + 1)).toBe(true)
  })

  it('two loads with the real random source give different numbers', async () => {
    const a = (await load())()
    const b = (await load())()
    expect(a).not.toBe(b)
    for (const n of [a, b]) expect(Number.isSafeInteger(n) && n > 0 && n <= 2 ** 48).toBe(true)
  })
})
