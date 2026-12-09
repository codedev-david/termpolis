// sweepfollow-r2 R-6 (81ce6c3ea "a late listing never writes over newer notes"): of two listings of one root, the notes
// left are the newer listing's, whichever comes back last. A failed listing still writes nothing (WP6 ruling).
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Listing = { files: string[]; nestedCapped: boolean; unreadable: string[]; nested: string[] } | null
const pending = vi.hoisted(() => [] as Array<(l: Listing) => void>)
vi.mock('../../src/main/repoFileList', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/repoFileList')>()),
  listRepo: vi.fn(() => new Promise<Listing>((resolve) => { pending.push(resolve) })),
}))

import { discoverRepoFiles, repoListingNotes } from '../../src/main/codeIngest'

const listing = (unreadable: string[]): Listing => ({ files: ['a.ts'], nestedCapped: false, unreadable, nested: [] })
let n = 0
beforeEach(() => {
  pending.length = 0
})

describe('R-6: listing notes follow the newer listing', () => {
  it('an older listing that comes back after a newer one leaves the newer listing\'s notes', async () => {
    const root = `/repo-notes-${++n}`
    const older = discoverRepoFiles(root)
    const newer = discoverRepoFiles(root)
    await vi.waitFor(() => expect(pending).toHaveLength(2))
    pending[1](listing(['new.bin']))
    await newer
    expect(repoListingNotes(root)?.unreadable).toEqual(['new.bin'])
    pending[0](listing(['old.bin']))
    await older
    expect(repoListingNotes(root)?.unreadable).toEqual(['new.bin'])
  })

  it('in order, the later listing\'s notes replace the earlier\'s; a failed listing writes nothing', async () => {
    const root = `/repo-notes-${++n}`
    const first = discoverRepoFiles(root)
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    pending[0](listing(['one.bin']))
    await first
    const second = discoverRepoFiles(root)
    await vi.waitFor(() => expect(pending).toHaveLength(2))
    pending[1](listing(['two.bin']))
    await second
    expect(repoListingNotes(root)?.unreadable).toEqual(['two.bin'])
    const failed = discoverRepoFiles(root)
    await vi.waitFor(() => expect(pending).toHaveLength(3))
    pending[2](null)
    expect(await failed).toEqual([])
    expect(repoListingNotes(root)?.unreadable).toEqual(['two.bin'])
  })
})
