// The Lumopolis e2e hooks: a file whose text is the folder the folder picker answers, and one whose text is the path
// the export's save dialog answers. Like every other TERMPOLIS_TEST_* hook they do nothing outside a test run
// (NODE_ENV=test), whatever the env var says.
import { describe, expect, it, vi } from 'vitest'
import { testFileAnswer, testHostAnswer, testPickedFolder, testSavePath, withTestHostAnswer } from '../../src/main/world/testHooks'

describe('testPickedFolder', () => {
  it('in a test run, answers the trimmed text of the pick file; empty text is a cancel (null)', async () => {
    const read = vi.fn(async () => '  C:/fixture/project \n')
    expect(await testPickedFolder({ NODE_ENV: 'test', TERMPOLIS_TEST_WORLD_PICK_FILE: 'C:/ud/pick.txt' }, read)).toBe('C:/fixture/project')
    expect(read).toHaveBeenCalledWith('C:/ud/pick.txt')
    expect(await testPickedFolder({ NODE_ENV: 'test', TERMPOLIS_TEST_WORLD_PICK_FILE: 'p' }, async () => ' \n')).toBeNull()
  })

  it('outside a test run the env var is inert: undefined (use the real dialog) and the file is never read', async () => {
    const read = vi.fn(async () => 'C:/anything')
    for (const NODE_ENV of [undefined, 'production', 'development', '']) {
      expect(await testPickedFolder({ NODE_ENV, TERMPOLIS_TEST_WORLD_PICK_FILE: 'C:/ud/pick.txt' }, read)).toBeUndefined()
    }
    expect(await testPickedFolder({ NODE_ENV: 'test' }, read)).toBeUndefined()
    expect(await testPickedFolder({ NODE_ENV: 'test', TERMPOLIS_TEST_WORLD_PICK_FILE: '' }, read)).toBeUndefined()
    expect(read).not.toHaveBeenCalled()
  })
})

describe('testSavePath', () => {
  it('in a test run, answers the trimmed text of the save file; empty text is a cancel (null)', async () => {
    const read = vi.fn(async () => '  C:/out/Shop - Lumopolis.html \n')
    expect(await testSavePath({ NODE_ENV: 'test', TERMPOLIS_TEST_WORLD_SAVE_FILE: 'C:/ud/save.txt' }, read)).toBe('C:/out/Shop - Lumopolis.html')
    expect(read).toHaveBeenCalledWith('C:/ud/save.txt')
    expect(await testSavePath({ NODE_ENV: 'test', TERMPOLIS_TEST_WORLD_SAVE_FILE: 's' }, async () => ' \n')).toBeNull()
  })

  it('outside a test run the env var is inert: undefined (use the real dialog) and the file is never read', async () => {
    const read = vi.fn(async () => 'C:/anything.html')
    for (const NODE_ENV of [undefined, 'production', 'development', '']) {
      expect(await testSavePath({ NODE_ENV, TERMPOLIS_TEST_WORLD_SAVE_FILE: 'C:/ud/save.txt' }, read)).toBeUndefined()
    }
    expect(await testSavePath({ NODE_ENV: 'test' }, read)).toBeUndefined()
    expect(await testSavePath({ NODE_ENV: 'test', TERMPOLIS_TEST_WORLD_SAVE_FILE: '' }, read)).toBeUndefined()
    // the folder picker's file never answers the save dialog
    expect(await testSavePath({ NODE_ENV: 'test', TERMPOLIS_TEST_WORLD_PICK_FILE: 'C:/ud/pick.txt' }, read)).toBeUndefined()
    expect(read).not.toHaveBeenCalled()
  })
})

describe('testFileAnswer', () => {
  it('reads the file the named env var points at, only in a test run, and both hooks go through it', async () => {
    const read = vi.fn(async () => ' answer \n')
    expect(await testFileAnswer({ NODE_ENV: 'test', SOME_HOOK: 'f.txt' }, 'SOME_HOOK', read)).toBe('answer')
    expect(read).toHaveBeenCalledWith('f.txt')
    expect(await testFileAnswer({ NODE_ENV: 'test', SOME_HOOK: 'f.txt' }, 'OTHER_HOOK', read)).toBeUndefined()
    expect(await testFileAnswer({ NODE_ENV: 'production', SOME_HOOK: 'f.txt' }, 'SOME_HOOK', read)).toBeUndefined()
    expect(await testFileAnswer({ NODE_ENV: 'test', SOME_HOOK: 'f.txt' }, 'SOME_HOOK', async () => '')).toBeNull()
    expect(read).toHaveBeenCalledTimes(1)
  })
})

describe('testHostAnswer and withTestHostAnswer (the clone-host question)', () => {
  it('in a test run, yes answers true and no answers false, in any case and with spaces', () => {
    expect(testHostAnswer({ NODE_ENV: 'test', TERMPOLIS_TEST_WORLD_HOST_ANSWER: 'yes' })).toBe(true)
    expect(testHostAnswer({ NODE_ENV: 'test', TERMPOLIS_TEST_WORLD_HOST_ANSWER: ' YES ' })).toBe(true)
    expect(testHostAnswer({ NODE_ENV: 'test', TERMPOLIS_TEST_WORLD_HOST_ANSWER: 'no' })).toBe(false)
  })

  it('anything else in a test run, and every other run, leaves the question to the real dialog', () => {
    expect(testHostAnswer({ NODE_ENV: 'test' })).toBeUndefined()
    expect(testHostAnswer({ NODE_ENV: 'test', TERMPOLIS_TEST_WORLD_HOST_ANSWER: 'maybe' })).toBeUndefined()
    expect(testHostAnswer({ NODE_ENV: 'test', TERMPOLIS_TEST_WORLD_HOST_ANSWER: '' })).toBeUndefined()
    for (const NODE_ENV of [undefined, 'production', 'development', '']) {
      expect(testHostAnswer({ NODE_ENV, TERMPOLIS_TEST_WORLD_HOST_ANSWER: 'yes' })).toBeUndefined()
    }
  })

  it('the answer replaces the dialog; with none, the dialog is asked and its answer stands', async () => {
    const ask = vi.fn(async () => true)
    expect(await withTestHostAnswer({ NODE_ENV: 'test', TERMPOLIS_TEST_WORLD_HOST_ANSWER: 'no' }, ask)('x')).toBe(false)
    expect(ask).not.toHaveBeenCalled()
    expect(await withTestHostAnswer({ NODE_ENV: 'production', TERMPOLIS_TEST_WORLD_HOST_ANSWER: 'yes' }, ask)('x')).toBe(true)
    expect(ask).toHaveBeenCalledWith('x')
    const askNo = vi.fn(async () => false)
    expect(await withTestHostAnswer({}, askNo)('y')).toBe(false)
  })
})
