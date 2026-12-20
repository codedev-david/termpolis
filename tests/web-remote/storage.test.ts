// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  activeDesktop,
  emptyBook,
  MAX_DESKTOP_LABEL,
  MAX_DESKTOPS,
  readBook,
  uniqueLabel,
  withActive,
  withAutoLock,
  withDesktop,
  withLabel,
  withoutDesktop,
  type Book,
  type StoredDesktop,
} from '../../web-remote/src/core/book'
import { openIdbStore } from '../../web-remote/src/core/idb'
import { fakeIndexedDb } from './fakeIdb'

const desktop = (n: number, label = `Desk ${n}`): StoredDesktop => ({
  desktopPublicKey: String(n).padStart(64, '0'),
  sessionRoomId: 'ab'.repeat(16),
  relayUrl: 'wss://relay.termpolis.com',
  deviceId: '12faa049f0ec7720',
  label,
  pairedAt: 1000 + n,
  secretKey: 'cd'.repeat(32),
})

describe('book', () => {
  it('starts empty with the default auto-lock', () => {
    expect(emptyBook()).toEqual({ v: 1, desktops: [], activeId: null, autoLockMinutes: 15 })
    expect(activeDesktop(emptyBook())).toBeNull()
  })

  it('adds a desktop and makes it the active one', () => {
    const book = withDesktop(emptyBook(), desktop(1))
    expect(book.activeId).toBe(desktop(1).desktopPublicKey)
    expect(activeDesktop(book)?.label).toBe('Desk 1')
  })

  it('pairing the same desktop again replaces it instead of adding a second', () => {
    let book = withDesktop(emptyBook(), desktop(1))
    book = withDesktop(book, { ...desktop(1), pairedAt: 99, label: 'Desk 1' })
    expect(book.desktops).toHaveLength(1)
    expect(book.desktops[0]?.pairedAt).toBe(99)
  })

  it('gives a clashing label a number', () => {
    let book = withDesktop(emptyBook(), desktop(1, 'Office'))
    book = withDesktop(book, desktop(2, 'Office'))
    book = withDesktop(book, desktop(3, 'Office'))
    expect(book.desktops.map((d) => d.label)).toEqual(['Office', 'Office (2)', 'Office (3)'])
    expect(uniqueLabel(book, 'Home')).toBe('Home')
  })

  it('renames, trimming and capping, refusing an empty name, and not clashing with itself', () => {
    let book = withDesktop(withDesktop(emptyBook(), desktop(1, 'A')), desktop(2, 'B'))
    const key = desktop(1).desktopPublicKey
    expect(withLabel(book, key, '   ')).toBe(book)
    expect(withLabel(book, key, '  Laptop  ').desktops[0]?.label).toBe('Laptop')
    expect(withLabel(book, key, 'A').desktops[0]?.label).toBe('A')
    expect(withLabel(book, key, 'B').desktops[0]?.label).toBe('B (2)')
    expect(withLabel(book, key, 'x'.repeat(200)).desktops[0]?.label).toHaveLength(MAX_DESKTOP_LABEL)
    book = withLabel(book, 'nobody', 'Z')
    expect(book.desktops.map((d) => d.label)).toEqual(['A', 'B'])
  })

  it('forgets a desktop and moves the active one on only if it was the active one', () => {
    const book = withDesktop(withDesktop(emptyBook(), desktop(1)), desktop(2))
    expect(book.activeId).toBe(desktop(2).desktopPublicKey)
    const noFirst = withoutDesktop(book, desktop(1).desktopPublicKey)
    expect(noFirst.activeId).toBe(desktop(2).desktopPublicKey)
    const noActive = withoutDesktop(book, desktop(2).desktopPublicKey)
    expect(noActive.activeId).toBe(desktop(1).desktopPublicKey)
    const none = withoutDesktop(noActive, desktop(1).desktopPublicKey)
    expect(none.activeId).toBeNull()
    expect(none.desktops).toEqual([])
  })

  it('switches active only to a desktop that exists', () => {
    const book = withDesktop(withDesktop(emptyBook(), desktop(1)), desktop(2))
    expect(withActive(book, desktop(1).desktopPublicKey).activeId).toBe(desktop(1).desktopPublicKey)
    expect(withActive(book, 'missing')).toBe(book)
  })

  it('sets auto-lock to an offered choice only', () => {
    expect(withAutoLock(emptyBook(), 30).autoLockMinutes).toBe(30)
    expect(withAutoLock(emptyBook(), 7).autoLockMinutes).toBe(15)
  })

  describe('readBook', () => {
    it('reads back what it wrote', () => {
      const book = withAutoLock(withDesktop(withDesktop(emptyBook(), desktop(1)), desktop(2)), 5)
      expect(readBook(JSON.parse(JSON.stringify(book)))).toEqual(book)
    })

    it('returns an empty book for anything that is not a book', () => {
      expect(readBook(null)).toEqual(emptyBook())
      expect(readBook('x')).toEqual(emptyBook())
      expect(readBook(5)).toEqual(emptyBook())
      expect(readBook({ v: 2, desktops: [] })).toEqual(emptyBook())
      expect(readBook({ v: 1, desktops: 'no' })).toEqual(emptyBook())
    })

    it('drops damaged desktop entries and keeps the good ones', () => {
      const good = desktop(1)
      const damaged: unknown[] = [
        null,
        'x',
        { ...good, desktopPublicKey: 5 },
        { ...good, sessionRoomId: 5 },
        { ...good, relayUrl: 5 },
        { ...good, deviceId: 5 },
        { ...good, label: 5 },
        { ...good, pairedAt: '5' },
        { ...good, secretKey: 5 },
      ]
      const book = readBook({ v: 1, desktops: [...damaged, good], activeId: good.desktopPublicKey, autoLockMinutes: 60 })
      expect(book.desktops).toEqual([good])
      expect(book.autoLockMinutes).toBe(60)
    })

    it('falls back to the first desktop when the active one is missing, and to none when empty', () => {
      const two = [desktop(1), desktop(2)]
      expect(readBook({ v: 1, desktops: two, activeId: 'gone' }).activeId).toBe(desktop(1).desktopPublicKey)
      expect(readBook({ v: 1, desktops: [], activeId: 'gone' }).activeId).toBeNull()
      expect(readBook({ v: 1, desktops: two, activeId: desktop(2).desktopPublicKey }).activeId).toBe(desktop(2).desktopPublicKey)
    })

    it('keeps no more than the limit, and repairs a bad auto-lock', () => {
      const many = Array.from({ length: MAX_DESKTOPS + 5 }, (_, i) => desktop(i + 1))
      const book: Book = readBook({ v: 1, desktops: many, activeId: null, autoLockMinutes: 'soon' })
      expect(book.desktops).toHaveLength(MAX_DESKTOPS)
      expect(book.autoLockMinutes).toBe(15)
    })
  })
})

describe('openIdbStore', () => {
  it('opens version 1, creates the store once, and round trips a string', async () => {
    const fake = fakeIndexedDb()
    const store = await openIdbStore(fake.factory)
    expect(fake.upgrades()).toBe(1)
    expect(fake.opened()).toEqual([{ name: 'termpolis-remote', version: 1 }])
    expect(await store.get('k')).toBeNull()
    await store.set('k', 'v')
    expect(await store.get('k')).toBe('v')
    await store.delete('k')
    expect(await store.get('k')).toBeNull()
  })

  it('does not run the upgrade step when the store already exists', async () => {
    const fake = fakeIndexedDb({ existing: new Map([['k', 'old']]) })
    const store = await openIdbStore(fake.factory)
    expect(fake.upgrades()).toBe(0)
    expect(await store.get('k')).toBe('old')
  })

  it('reads anything that is not a string as missing', async () => {
    const fake = fakeIndexedDb({ existing: new Map<string, unknown>([['k', 42]]) })
    await expect((await openIdbStore(fake.factory)).get('k')).resolves.toBeNull()
  })

  it('fails to open with the browser error, or a plain one when it gives none', async () => {
    const boom = new Error('boom')
    await expect(openIdbStore(fakeIndexedDb({ openError: boom }).factory)).rejects.toBe(boom)
    await expect(openIdbStore(fakeIndexedDb({ openError: 'odd' }).factory)).rejects.toThrow('Could not open the browser storage.')
  })

  it('fails a read or write with the browser error, or a plain one', async () => {
    const boom = new Error('disk')
    const failing = await openIdbStore(fakeIndexedDb({ existing: new Map(), requestError: boom }).factory)
    await expect(failing.get('k')).rejects.toBe(boom)
    await expect(failing.set('k', 'v')).rejects.toBe(boom)
    const odd = await openIdbStore(fakeIndexedDb({ existing: new Map(), requestError: 'odd' }).factory)
    await expect(odd.delete('k')).rejects.toThrow('Browser storage failed.')
  })
})
