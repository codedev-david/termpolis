// The entry of dist-world/world-brain.js: gives the exported page globalThis.TermpolisBrain. See createBrain.ts.
import { Wllama } from '@wllama/wllama'
import { createBrain, type WllamaClass } from './createBrain'

;(globalThis as { TermpolisBrain?: unknown }).TermpolisBrain = createBrain({ Wllama: Wllama as unknown as WllamaClass })
