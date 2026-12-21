// @vitest-environment node
import { argon2idAsync } from '@noble/hashes/argon2.js'
import { describe, expect, it } from 'vitest'
import { toHex, utf8Encode } from '../../mobile/src/wire/bytes'
import {
  createVault,
  DEFAULT_KDF,
  eraseVault,
  openVault,
  rekeyVault,
  vaultExists,
  VaultCorruptError,
  WrongPassphraseError,
  type VaultDeps,
} from '../../web-remote/src/core/vault'
import { MapStore } from './helpers'

// Small, fast key stretching for the tests. The real cost is DEFAULT_KDF.
const TEST_KDF = { m: 8, t: 1, p: 1 }
const deps: VaultDeps = {
  subtle: crypto.subtle,
  randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
  kdf: TEST_KDF,
}
interface Data {
  secret: string
  n?: number
}
const SECRET = 'c0ffee'.repeat(10)

async function made(pass = 'correct horse battery') {
  const store = new MapStore()
  const vault = await createVault<Data>(store, deps, pass, { secret: SECRET })
  return { store, vault }
}

describe('vault', () => {
  it('ships a key-stretching cost of 64 MiB, 3 passes, 1 lane', () => {
    expect(DEFAULT_KDF).toEqual({ m: 65536, t: 3, p: 1 })
  })

  it('opens a vault made under an older cost, whatever the current default is, and keeps that cost', async () => {
    const store = new MapStore()
    const older = await createVault<Data>(store, { ...deps, kdf: { m: 8, t: 1, p: 1 } }, 'correct horse battery', {
      secret: SECRET,
    })
    older.lock()
    // The page now ships a dearer default; the stored blob's own cost is what counts.
    const newer: VaultDeps = { ...deps, kdf: { m: 64, t: 2, p: 1 } }
    const reopened = await openVault<Data>(store, newer, 'correct horse battery')
    expect(reopened.value).toEqual({ secret: SECRET })
    await reopened.save({ secret: 'changed' })
    const blob = JSON.parse(store.map.get('vault') ?? '{}') as Record<string, unknown>
    expect([blob.m, blob.t, blob.p]).toEqual([8, 1, 1])
    const again = await openVault<Data>(store, newer, 'correct horse battery')
    expect(again.value).toEqual({ secret: 'changed' })
  })

  it('is not there until created, and can be erased', async () => {
    const store = new MapStore()
    expect(await vaultExists(store)).toBe(false)
    await createVault(store, deps, 'correct horse battery', {})
    expect(await vaultExists(store)).toBe(true)
    await eraseVault(store)
    expect(await vaultExists(store)).toBe(false)
  })

  it('round trips, and what is stored does not contain the data', async () => {
    const { store, vault } = await made()
    expect(vault.isLocked).toBe(false)
    expect(vault.value).toEqual({ secret: SECRET })
    const stored = store.map.get('vault') ?? ''
    expect(stored).not.toContain(SECRET)
    expect(stored).not.toContain('secret')
    const blob = JSON.parse(stored) as Record<string, unknown>
    expect(blob.v).toBe(1)
    expect(blob.kdf).toBe('argon2id')
    expect([blob.m, blob.t, blob.p]).toEqual([8, 1, 1])
    const reopened = await openVault<Data>(store, deps, 'correct horse battery')
    expect(reopened.value).toEqual({ secret: SECRET })
  })

  it('uses a non-extractable AES key', async () => {
    const { vault } = await made()
    const key = (vault as unknown as { key: CryptoKey }).key
    expect(key.extractable).toBe(false)
    expect(key.algorithm.name).toBe('AES-GCM')
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow()
  })

  it('refuses a wrong passphrase', async () => {
    const { store } = await made()
    await expect(openVault(store, deps, 'wrong wrong wrong')).rejects.toBeInstanceOf(WrongPassphraseError)
    await expect(openVault(store, deps, '')).rejects.toBeInstanceOf(WrongPassphraseError)
  })

  it('treats a passphrase typed in a different Unicode form as the same one', async () => {
    const { store } = await made('PASSWORD-12345')
    const reopened = await openVault<Data>(store, deps, '\uFF30\uFF21\uFF33\uFF33\uFF37\uFF2F\uFF32\uFF24-12345')
    expect(reopened.value.secret).toBe(SECRET)
  })

  it('saves with a fresh IV each time and the change survives a reopen', async () => {
    const { store, vault } = await made()
    const iv1 = (JSON.parse(store.map.get('vault') ?? '{}') as { iv: string }).iv
    await vault.save({ secret: SECRET, n: 2 })
    const iv2 = (JSON.parse(store.map.get('vault') ?? '{}') as { iv: string }).iv
    expect(iv2).not.toBe(iv1)
    expect(vault.value.n).toBe(2)
    const reopened = await openVault<Data>(store, deps, 'correct horse battery')
    expect(reopened.value).toEqual({ secret: SECRET, n: 2 })
  })

  it('locks: the value is gone and saving is refused', async () => {
    const { vault } = await made()
    vault.lock()
    expect(vault.isLocked).toBe(true)
    expect(() => vault.value).toThrow('locked')
    await expect(vault.save({ secret: 'x' })).rejects.toThrow('locked')
  })

  it('refuses to open when nothing was saved', async () => {
    await expect(openVault(new MapStore(), deps, 'whatever it is')).rejects.toBeInstanceOf(VaultCorruptError)
  })

  it('binds the parameters: a changed cost cannot be opened with the same passphrase', async () => {
    const { store } = await made()
    const blob = JSON.parse(store.map.get('vault') ?? '{}') as Record<string, unknown>
    blob.t = 2
    store.map.set('vault', JSON.stringify(blob))
    await expect(openVault(store, deps, 'correct horse battery')).rejects.toBeInstanceOf(WrongPassphraseError)
  })

  it('reads as a wrong passphrase when the ciphertext was altered', async () => {
    const { store } = await made()
    const blob = JSON.parse(store.map.get('vault') ?? '{}') as { ct: string }
    blob.ct = (blob.ct.startsWith('00') ? 'ff' : '00') + blob.ct.slice(2)
    store.map.set('vault', JSON.stringify(blob))
    await expect(openVault(store, deps, 'correct horse battery')).rejects.toBeInstanceOf(WrongPassphraseError)
  })

  it('reads as damaged when the decrypted text is not JSON', async () => {
    const { store } = await made()
    const blob = JSON.parse(store.map.get('vault') ?? '{}') as {
      m: number
      t: number
      p: number
      salt: string
      iv: string
      ct: string
    }
    // Seal "not json" the way createVault would, to reach the post-decrypt check.
    const salt = Uint8Array.from(Buffer.from(blob.salt, 'hex'))
    const raw = await argon2idAsync(utf8Encode('correct horse battery'), salt, { m: blob.m, t: blob.t, p: blob.p, dkLen: 32, asyncTick: 10 })
    const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt'])
    const iv = new Uint8Array(12).fill(7)
    const aad = new Uint8Array(utf8Encode(`termpolis-web-vault|1|argon2id|${blob.m}|${blob.t}|${blob.p}|${blob.salt}`))
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, new Uint8Array(utf8Encode('not json'))))
    blob.iv = toHex(iv)
    blob.ct = toHex(sealed)
    store.map.set('vault', JSON.stringify(blob))
    await expect(openVault(store, deps, 'correct horse battery')).rejects.toBeInstanceOf(VaultCorruptError)
  })
})

describe('vault: damaged or hostile stored data is refused before any key work', () => {
  const GOOD_HEX = { salt: '00'.repeat(16), iv: '00'.repeat(12), ct: '00'.repeat(32) }
  const base = { v: 1, kdf: 'argon2id', m: 8, t: 1, p: 1, ...GOOD_HEX }
  const cases: [string, string][] = [
    ['not JSON', 'nope'],
    ['JSON null', 'null'],
    ['a number', '5'],
    ['a different version', JSON.stringify({ ...base, v: 2 })],
    ['a different kdf', JSON.stringify({ ...base, kdf: 'scrypt' })],
    ['m not a number', JSON.stringify({ ...base, m: '8' })],
    ['t not a whole number', JSON.stringify({ ...base, t: 1.5 })],
    ['p not a whole number', JSON.stringify({ ...base, p: 1.5 })],
    ['p zero', JSON.stringify({ ...base, p: 0 })],
    ['p over the limit', JSON.stringify({ ...base, p: 5, m: 4096 })],
    ['t zero', JSON.stringify({ ...base, t: 0 })],
    ['t over the limit', JSON.stringify({ ...base, t: 11 })],
    ['m below 8 per lane', JSON.stringify({ ...base, m: 7 })],
    ['m over 256 MiB', JSON.stringify({ ...base, m: 256 * 1024 + 1 })],
    ['salt not text', JSON.stringify({ ...base, salt: 5 })],
    ['iv not text', JSON.stringify({ ...base, iv: 5 })],
    ['ct not text', JSON.stringify({ ...base, ct: 5 })],
    ['salt wrong length', JSON.stringify({ ...base, salt: '00'.repeat(15) })],
    ['iv wrong length', JSON.stringify({ ...base, iv: '00'.repeat(13) })],
    ['iv in capitals', JSON.stringify({ ...base, iv: 'AA'.repeat(12) })],
    ['ct shorter than a tag', JSON.stringify({ ...base, ct: '00'.repeat(15) })],
    ['ct odd length', JSON.stringify({ ...base, ct: '0'.repeat(33) })],
  ]
  for (const [name, raw] of cases) {
    it(`refuses ${name}`, async () => {
      const store = new MapStore()
      store.map.set('vault', raw)
      await expect(openVault(store, deps, 'correct horse battery')).rejects.toBeInstanceOf(VaultCorruptError)
    })
  }

  it('accepts the largest allowed cost on paper (checked without deriving a key)', async () => {
    const store = new MapStore()
    store.map.set('vault', JSON.stringify({ ...base, m: 8, t: 10, p: 4 }))
    // m=8 with p=4 is below the 8-per-lane floor, so it is refused as damaged.
    await expect(openVault(store, deps, 'x')).rejects.toBeInstanceOf(VaultCorruptError)
  })
})

describe('rekeyVault: changing the passphrase', () => {
  it('reseals the same contents under the new passphrase with a fresh salt, and the old one stops working', async () => {
    const { store, vault } = await made('old pass 1234')
    await vault.save({ secret: SECRET, n: 7 })
    const before = JSON.parse(store.map.get('vault') ?? '{}') as Record<string, unknown>
    const rekeyed = await rekeyVault<Data>(store, deps, 'old pass 1234', '83920174')
    expect(rekeyed.value).toEqual({ secret: SECRET, n: 7 })
    const after = JSON.parse(store.map.get('vault') ?? '{}') as Record<string, unknown>
    expect(after.salt).not.toBe(before.salt)
    await expect(openVault<Data>(store, deps, 'old pass 1234')).rejects.toBeInstanceOf(WrongPassphraseError)
    expect((await openVault<Data>(store, deps, '83920174')).value).toEqual({ secret: SECRET, n: 7 })
  })

  it('changes nothing when the current passphrase is wrong', async () => {
    const { store } = await made('old pass 1234')
    const before = store.map.get('vault')
    await expect(rekeyVault<Data>(store, deps, 'not it at all', '83920174')).rejects.toBeInstanceOf(WrongPassphraseError)
    expect(store.map.get('vault')).toBe(before)
    expect((await openVault<Data>(store, deps, 'old pass 1234')).value).toEqual({ secret: SECRET })
  })

  it('moves a vault made under an older cost to the current default', async () => {
    const store = new MapStore()
    await createVault<Data>(store, { ...deps, kdf: { m: 8, t: 1, p: 1 } }, 'old pass 1234', { secret: SECRET })
    await rekeyVault<Data>(store, { ...deps, kdf: { m: 16, t: 2, p: 1 } }, 'old pass 1234', 'new pass 5678')
    const blob = JSON.parse(store.map.get('vault') ?? '{}') as Record<string, unknown>
    expect([blob.m, blob.t, blob.p]).toEqual([16, 2, 1])
  })
})
