// What the eval harness bundles (build-pack.mjs runs esbuild on this file): the app's own brain modules, so the pack is
// built and checked with exactly the code the app runs, plus the fixture worlds the command section uses.
export { answerLocally } from '../../src/shared/brain/answer.ts'
export { runCommand } from '../../src/shared/brain/commands.ts'
export { buildIndex } from '../../src/shared/brain/retrieve.ts'
export { validateAnswer } from '../../src/shared/brain/validate.ts'
export { FAITHFUL_SHARE } from '../../src/shared/brain/validate.ts'
export { chainWorld, twoDatabaseWorld, tieWorld } from '../../tests/fixtures/brain/commandWorlds.ts'
export { BRAIN_CONTEXT, BRAIN_THREADS, BRAIN_ANSWER_TIMEOUT_MS } from '../../src/shared/brain/config.ts'
