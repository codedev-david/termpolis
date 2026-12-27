import { readFileSync, existsSync, mkdirSync } from 'fs'
import { dirname } from 'path'
import { atomicWriteText } from './agentConfigIO'

export function readConfigFile(filePath: string): string {
  if (!existsSync(filePath)) return ''
  return readFileSync(filePath, 'utf-8')
}

export function writeConfigFile(filePath: string, content: string): void {
  const dir = dirname(filePath)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  atomicWriteText(filePath, content) // the user's own shell config: a full disk must not leave it empty
}
