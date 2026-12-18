// The size of one "Hey Lumo" frame (80 ms at 16 kHz). The same number as main's src/main/wakePipeline.ts: the renderer
// does not import from main, and a test pins the two together.
export const WAKE_FRAME = 1280
