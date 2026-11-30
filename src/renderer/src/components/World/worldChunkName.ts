/**
 * The built World chunk's one fixed name. Lumopolis's Try again loads it again at
 * `lumopolis-world.js?attempt=N` (worldChunk.ts), so the build gives it this name
 * (electron.vite.config.ts) and scripts/verifyWorldChunk.cjs fails a build that does not.
 */
export const WORLD_CHUNK = 'lumopolis-world.js'

/**
 * The start of a retry's address, next to the entry chunk: `./lumopolis-world.js?attempt=` (worldChunk.ts adds N).
 * A string of its own, which only the retry uses, so scripts/verifyWorldChunk.cjs can find the retry's address in
 * the built entry and not take the log line's file name for it.
 */
export const WORLD_RETRY = './lumopolis-world.js?attempt='
