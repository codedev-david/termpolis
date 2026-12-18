import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { resolveWakeModelDir, WAKE_MODEL_FILES } from '../../src/main/wakeIpc'

let root: string
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-models-')) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })
const fill = (dir: string, files: readonly string[] = WAKE_MODEL_FILES): string => { fs.mkdirSync(dir, { recursive: true }); for (const f of files) fs.writeFileSync(path.join(dir, f), 'x'); return dir }

describe('resolveWakeModelDir', () => {
  it('finds the models in the installed resources folder', () => {
    const d = fill(path.join(root, 'res', 'models', 'wake'))
    expect(resolveWakeModelDir(path.join(root, 'res'), path.join(root, 'nowhere'))).toBe(d)
  })
  it('falls back to the repo folder in development', () => {
    const d = fill(path.join(root, 'cwd', 'resources', 'models', 'wake'))
    expect(resolveWakeModelDir(undefined, path.join(root, 'cwd'))).toBe(d)
  })
  it('null when a model is missing or the folder is not there', () => {
    fill(path.join(root, 'res', 'models', 'wake'), WAKE_MODEL_FILES.slice(0, 2))
    expect(resolveWakeModelDir(path.join(root, 'res'), path.join(root, 'nowhere'))).toBeNull()
  })
  it('the repo ships the three models', () => {
    expect(resolveWakeModelDir(undefined, path.resolve(__dirname, '../..'))).not.toBeNull()
  })
})
