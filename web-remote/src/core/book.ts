import { DEFAULT_AUTO_LOCK_MINUTES, normaliseAutoLockMinutes } from './idleLock'

/** Everything the vault holds, once decrypted: the desktops this browser is
 *  paired with (each with the private key made for it) and the one setting. */
export interface StoredDesktop {
  /** The desktop's public key. Also this record's id. */
  desktopPublicKey: string
  sessionRoomId: string
  relayUrl: string
  deviceId: string
  /** What the person calls this desktop. */
  label: string
  pairedAt: number
  /** This browser's private key for talking to this desktop. */
  secretKey: string
}

export interface Book {
  v: 1
  desktops: StoredDesktop[]
  /** `desktopPublicKey` of the desktop in use. */
  activeId: string | null
  autoLockMinutes: number
}

export const MAX_DESKTOPS = 16
export const MAX_DESKTOP_LABEL = 64

export function emptyBook(): Book {
  return { v: 1, desktops: [], activeId: null, autoLockMinutes: DEFAULT_AUTO_LOCK_MINUTES }
}

/** The records in `value`, or an empty book when it is not one. Anything that
 *  survived decryption was written by this page, so this only guards against a
 *  future version's shape rather than against an attacker. */
export function readBook(value: unknown): Book {
  const raw = value as Partial<Book> | null
  if (raw === null || typeof raw !== 'object' || raw.v !== 1 || !Array.isArray(raw.desktops)) {
    return emptyBook()
  }
  const desktops = raw.desktops.filter(isStoredDesktop).slice(0, MAX_DESKTOPS)
  const activeId = desktops.some((d) => d.desktopPublicKey === raw.activeId)
    ? (raw.activeId as string)
    : (desktops[0]?.desktopPublicKey ?? null)
  return { v: 1, desktops, activeId, autoLockMinutes: normaliseAutoLockMinutes(raw.autoLockMinutes) }
}

function isStoredDesktop(value: unknown): value is StoredDesktop {
  const d = value as Partial<Record<keyof StoredDesktop, unknown>> | null
  return (
    d !== null &&
    typeof d === 'object' &&
    typeof d.desktopPublicKey === 'string' &&
    typeof d.sessionRoomId === 'string' &&
    typeof d.relayUrl === 'string' &&
    typeof d.deviceId === 'string' &&
    typeof d.label === 'string' &&
    typeof d.pairedAt === 'number' &&
    typeof d.secretKey === 'string'
  )
}

export function activeDesktop(book: Book): StoredDesktop | null {
  return book.desktops.find((d) => d.desktopPublicKey === book.activeId) ?? null
}

/** A label that no other desktop here already has: "Office", "Office (2)". */
export function uniqueLabel(book: Book, wanted: string, ignoreKey: string | null = null): string {
  const taken = new Set(
    book.desktops.filter((d) => d.desktopPublicKey !== ignoreKey).map((d) => d.label),
  )
  if (!taken.has(wanted)) return wanted
  for (let n = 2; ; n++) {
    const candidate = `${wanted} (${n})`
    if (!taken.has(candidate)) return candidate
  }
}

/** Adds (or replaces, when this desktop was paired before) a record and makes it
 *  the active one. */
export function withDesktop(book: Book, desktop: StoredDesktop): Book {
  const others = book.desktops.filter((d) => d.desktopPublicKey !== desktop.desktopPublicKey)
  const label = uniqueLabel({ ...book, desktops: others }, desktop.label)
  return {
    ...book,
    desktops: [...others, { ...desktop, label }],
    activeId: desktop.desktopPublicKey,
  }
}

export function withoutDesktop(book: Book, key: string): Book {
  const desktops = book.desktops.filter((d) => d.desktopPublicKey !== key)
  const activeId =
    book.activeId === key ? (desktops[0]?.desktopPublicKey ?? null) : book.activeId
  return { ...book, desktops, activeId }
}

export function withActive(book: Book, key: string): Book {
  return book.desktops.some((d) => d.desktopPublicKey === key) ? { ...book, activeId: key } : book
}

/** Renames one desktop. An empty name keeps the old one. */
export function withLabel(book: Book, key: string, label: string): Book {
  const trimmed = label.trim().slice(0, MAX_DESKTOP_LABEL)
  if (trimmed === '') return book
  const unique = uniqueLabel(book, trimmed, key)
  return {
    ...book,
    desktops: book.desktops.map((d) => (d.desktopPublicKey === key ? { ...d, label: unique } : d)),
  }
}

export function withAutoLock(book: Book, minutes: number): Book {
  return { ...book, autoLockMinutes: normaliseAutoLockMinutes(minutes) }
}
