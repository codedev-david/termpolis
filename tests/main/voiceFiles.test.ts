import { describe, it, expect } from 'vitest'
import * as path from 'node:path'
import { resolveVoiceFiles, voiceThreads, VOICE_DIR_NAME } from '../../src/main/voice/voiceFiles'

describe('voiceThreads', () => {
  it('is half the cores, between 2 and 8', () => {
    expect(voiceThreads(22)).toBe(8)
    expect(voiceThreads(16)).toBe(8)
    expect(voiceThreads(8)).toBe(4)
    expect(voiceThreads(2)).toBe(2)
    expect(voiceThreads(1)).toBe(2)
  })
  it('uses 4 cores when the count is not a number', () => {
    expect(voiceThreads(NaN)).toBe(2)
  })
})

describe('resolveVoiceFiles', () => {
  const dir = (root: string): string => path.join(root, 'models', VOICE_DIR_NAME)
  it('finds the installed copy first', async () => {
    const seen: string[] = []
    const files = await resolveVoiceFiles({ resourcesPath: '/res', cwd: '/cwd' }, async (p) => { seen.push(p); return true })
    expect(files?.modelPath).toBe(path.join(dir('/res'), 'en-us-libritts-high.onnx'))
    expect(files?.configPath.endsWith('.onnx.json')).toBe(true)
    expect(files?.dictPath.endsWith('cmudict.dict')).toBe(true)
    expect(seen).toHaveLength(3)
  })
  it('falls back to the checkout when the installed copy is incomplete', async () => {
    const files = await resolveVoiceFiles({ resourcesPath: '/res', cwd: '/cwd' }, async (p) => !p.startsWith(path.join('/res')) || p.endsWith('.onnx'))
    expect(files?.modelPath).toBe(path.join('/cwd', 'resources', 'models', VOICE_DIR_NAME, 'en-us-libritts-high.onnx'))
  })
  it('uses only the checkout when there is no resources path', async () => {
    const files = await resolveVoiceFiles({ cwd: '/cwd' }, async () => true)
    expect(files?.modelPath).toContain(path.join('/cwd', 'resources'))
  })
  it('is null when a file is missing everywhere', async () => {
    expect(await resolveVoiceFiles({ resourcesPath: '/res', cwd: '/cwd' }, async (p) => !p.endsWith('cmudict.dict'))).toBeNull()
    expect(await resolveVoiceFiles({ cwd: '/cwd' }, async (p) => !p.endsWith('.onnx.json'))).toBeNull()
    expect(await resolveVoiceFiles({ cwd: '/cwd' }, async (p) => !p.endsWith('en-us-libritts-high.onnx'))).toBeNull()
  })
})
