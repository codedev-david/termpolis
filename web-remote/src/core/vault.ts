import { argon2idAsync } from '@noble/hashes/argon2.js'
import { fromHex, toHex, utf8Decode, utf8Encode } from '../../../mobile/src/wire/bytes'
import type { KeyValueStore } from './kv'

/** Keys at rest: the page's secrets (the device private key and the pairing
 *  records) are kept in browser storage ONLY as an AES-256-GCM blob under a key
 *  derived from a passphrase the person chose when they paired. Nothing about a
 *  pairing is ever stored in the clear.
 *
 *  Argon2id, from @noble/hashes (audited, already a dependency of the wire code,
 *  so no new package ships in the page). Cost: 64 MiB of memory, 3 passes, one
 *  lane. That is above the OWASP floor (19 MiB, 2 passes) and the same memory
 *  and passes as RFC 9106's second profile, with one lane instead of four
 *  because the library is plain JavaScript on one thread. The figure this was
 *  chosen for: about 2 seconds to unlock on a normal laptop, once per visit
 *  (the smoke test in web-remote/e2e prints the measured time on every run). A
 *  phone-class device takes longer and is still usable.
 *  The cost is stored inside each blob and is what that blob opens with, so a
 *  vault made under an older, cheaper setting (32 MiB) still opens; it keeps its
 *  own cost until the person erases it and pairs again.
 *
 *  What the cost buys, honestly: a COPY of this browser's storage can be guessed
 *  against offline, on hardware that is faster than a browser tab, and the
 *  stretching only slows that down. A copied vault is only as strong as its
 *  passphrase, which is why the page refuses short and common ones and offers to
 *  generate one.
 *
 *  What cannot be non-extractable: the AES key IS (WebCrypto `extractable:
 *  false`), but the device's X25519 private key must exist as bytes in script
 *  memory while the page is unlocked, because the wire code does its key
 *  agreement in JavaScript (WebCrypto cannot do the ChaCha20-Poly1305 and
 *  HKDF-over-X25519 steps this protocol uses in a non-extractable form). Lock
 *  drops every reference; JavaScript cannot promise to overwrite the bytes. */

export interface KdfParams {
  /** Memory in KiB. */
  m: number
  /** Passes. */
  t: number
  /** Lanes. */
  p: number
}

export const DEFAULT_KDF: KdfParams = { m: 64 * 1024, t: 3, p: 1 }

/** Anything a stored blob asks for beyond this is refused instead of run: a
 *  tampered vault must not be able to hang the tab or exhaust its memory. */
const LIMITS = { mMax: 256 * 1024, tMax: 10, pMax: 4 }

const VAULT_KEY = 'vault'
const VERSION = 1
const SALT_BYTES = 16
const IV_BYTES = 12

export class WrongPassphraseError extends Error {
  constructor() {
    super('That passphrase is not right.')
    this.name = 'WrongPassphraseError'
  }
}

export class VaultCorruptError extends Error {
  constructor(message = 'The saved pairing could not be read.') {
    super(message)
    this.name = 'VaultCorruptError'
  }
}

export interface VaultDeps {
  subtle: SubtleCrypto
  randomBytes(length: number): Uint8Array
  /** The page passes DEFAULT_KDF; tests pass a cheap setting. */
  kdf: KdfParams
}

interface Blob {
  v: number
  kdf: 'argon2id'
  m: number
  t: number
  p: number
  salt: string
  iv: string
  ct: string
}

function validParams(m: unknown, t: unknown, p: unknown): boolean {
  return (
    Number.isInteger(m) &&
    Number.isInteger(t) &&
    Number.isInteger(p) &&
    (p as number) >= 1 &&
    (p as number) <= LIMITS.pMax &&
    (t as number) >= 1 &&
    (t as number) <= LIMITS.tMax &&
    (m as number) >= 8 * (p as number) &&
    (m as number) <= LIMITS.mMax
  )
}

/** TypeScript 5.7+ wants BufferSource backed by a plain ArrayBuffer; ours always is. */
function bs(bytes: Uint8Array): BufferSource {
  return bytes as unknown as BufferSource
}

function aadFor(params: KdfParams, salt: Uint8Array): Uint8Array {
  return utf8Encode(`termpolis-web-vault|${VERSION}|argon2id|${params.m}|${params.t}|${params.p}|${toHex(salt)}`)
}

async function deriveKey(
  deps: VaultDeps,
  passphrase: string,
  salt: Uint8Array,
  params: KdfParams,
): Promise<CryptoKey> {
  // NFKC so the same words typed on another keyboard or input method unlock it.
  const secret = utf8Encode(passphrase.normalize('NFKC'))
  let raw: Uint8Array
  try {
    raw = await argon2idAsync(secret, salt, {
      m: params.m,
      t: params.t,
      p: params.p,
      dkLen: 32,
      asyncTick: 10,
    })
  } finally {
    // The encoded passphrase is a copy only this function holds; clear it as soon
    // as the stretching is done (the string the person typed is not ours to clear).
    secret.fill(0)
  }
  try {
    return await deps.subtle.importKey('raw', bs(raw), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
  } finally {
    raw.fill(0)
  }
}

/** The vault while it is unlocked. `lock()` drops the key and the data. */
export class UnlockedVault<T> {
  private key: CryptoKey | null
  private data: T | null

  constructor(
    private readonly store: KeyValueStore,
    private readonly deps: VaultDeps,
    key: CryptoKey,
    private readonly salt: Uint8Array,
    private readonly params: KdfParams,
    data: T,
  ) {
    this.key = key
    this.data = data
  }

  get isLocked(): boolean {
    return this.key === null
  }

  /** What is inside. Throws once locked, so a stale reference cannot read it. */
  get value(): T {
    if (this.data === null) throw new Error('The vault is locked.')
    return this.data
  }

  /** Replaces the contents, sealing them under a fresh nonce. */
  async save(next: T): Promise<void> {
    if (this.key === null) throw new Error('The vault is locked.')
    const iv = this.deps.randomBytes(IV_BYTES)
    const sealed = await this.deps.subtle.encrypt(
      { name: 'AES-GCM', iv: bs(iv), additionalData: bs(aadFor(this.params, this.salt)) },
      this.key,
      bs(utf8Encode(JSON.stringify(next))),
    )
    const blob: Blob = {
      v: VERSION,
      kdf: 'argon2id',
      m: this.params.m,
      t: this.params.t,
      p: this.params.p,
      salt: toHex(this.salt),
      iv: toHex(iv),
      ct: toHex(new Uint8Array(sealed)),
    }
    await this.store.set(VAULT_KEY, JSON.stringify(blob))
    this.data = next
  }

  lock(): void {
    this.key = null
    this.data = null
  }
}

/** Is there a vault in this browser at all? */
export async function vaultExists(store: KeyValueStore): Promise<boolean> {
  return (await store.get(VAULT_KEY)) !== null
}

/** Removes the vault: this browser forgets every desktop. */
export async function eraseVault(store: KeyValueStore): Promise<void> {
  await store.delete(VAULT_KEY)
}

/** Derives a key from a NEW passphrase and writes `initial` under it. */
export async function createVault<T>(
  store: KeyValueStore,
  deps: VaultDeps,
  passphrase: string,
  initial: T,
): Promise<UnlockedVault<T>> {
  const params = deps.kdf
  const salt = deps.randomBytes(SALT_BYTES)
  const key = await deriveKey(deps, passphrase, salt, params)
  const vault = new UnlockedVault<T>(store, deps, key, salt, params, initial)
  await vault.save(initial)
  return vault
}

/** Changes the passphrase: opens the stored vault with `current` (so a wrong one
 *  throws `WrongPassphraseError` and nothing changes), then seals the same
 *  contents under `next` with a fresh salt and the current default cost. The new
 *  blob replaces the old one in a single write, so an interruption leaves either
 *  the old passphrase working or the new one, never neither. */
export async function rekeyVault<T>(
  store: KeyValueStore,
  deps: VaultDeps,
  current: string,
  next: string,
): Promise<UnlockedVault<T>> {
  const opened = await openVault<T>(store, deps, current)
  const data = opened.value
  opened.lock()
  return createVault<T>(store, deps, next, data)
}

function readBlob(raw: string): { blob: Blob; salt: Uint8Array; iv: Uint8Array; ct: Uint8Array } {
  let blob: Blob
  try {
    blob = JSON.parse(raw) as Blob
  } catch {
    throw new VaultCorruptError()
  }
  if (
    blob === null ||
    typeof blob !== 'object' ||
    blob.v !== VERSION ||
    blob.kdf !== 'argon2id' ||
    !validParams(blob.m, blob.t, blob.p) ||
    typeof blob.salt !== 'string' ||
    typeof blob.iv !== 'string' ||
    typeof blob.ct !== 'string' ||
    !/^(?:[0-9a-f]{2}){16}$/.test(blob.salt) ||
    !/^(?:[0-9a-f]{2}){12}$/.test(blob.iv) ||
    !/^(?:[0-9a-f]{2}){16,}$/.test(blob.ct)
  ) {
    throw new VaultCorruptError()
  }
  return { blob, salt: fromHex(blob.salt), iv: fromHex(blob.iv), ct: fromHex(blob.ct) }
}

/** Opens the stored vault. A wrong passphrase and a damaged blob both fail the
 *  AES-GCM tag; they are told apart only by the blob being well formed, which is
 *  checked first, so `WrongPassphraseError` is what a person sees for a typo. */
export async function openVault<T>(
  store: KeyValueStore,
  deps: VaultDeps,
  passphrase: string,
): Promise<UnlockedVault<T>> {
  const raw = await store.get(VAULT_KEY)
  if (raw === null) throw new VaultCorruptError('There is nothing saved in this browser.')
  const { blob, salt, iv, ct } = readBlob(raw)
  const params: KdfParams = { m: blob.m, t: blob.t, p: blob.p }
  const key = await deriveKey(deps, passphrase, salt, params)
  let plain: ArrayBuffer
  try {
    plain = await deps.subtle.decrypt(
      { name: 'AES-GCM', iv: bs(iv), additionalData: bs(aadFor(params, salt)) },
      key,
      bs(ct),
    )
  } catch {
    throw new WrongPassphraseError()
  }
  let data: T
  try {
    data = JSON.parse(utf8Decode(new Uint8Array(plain))) as T
  } catch {
    throw new VaultCorruptError()
  }
  return new UnlockedVault<T>(store, deps, key, salt, params, data)
}
