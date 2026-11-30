/**
 * The built World chunk's one fixed name. Lumopolis's Try again loads it again at
 * `lumopolis-world.js?attempt=N` (worldChunk.ts), so the build gives it this name
 * (electron.vite.config.ts) and scripts/verifyWorldChunk.cjs fails a build that does not.
 */
export const WORLD_CHUNK = 'lumopolis-world.js'
