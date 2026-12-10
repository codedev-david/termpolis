/**
 * DSN-F1: how long each part of a design draft may take, in one place, so the dialog, main and the end-to-end test that
 * waits for a draft agree. Every step has a deadline: a draft ends in the design or in the dialog's error, never in a wait
 * with no end.
 */

/** The agent's own run (main, designer.ts). */
export const DEFAULT_DESIGN_TIMEOUT_MS = 90_000
/** Each step main takes before the agent runs: the design's folder, then the run environment (designer.ts). */
export const DEFAULT_DESIGN_PREP_TIMEOUT_MS = 15_000
/** The dialog's read of the Lumopolis settings, for the model, before it asks main to draft (DesignStart.tsx). */
export const DRAFT_SETTINGS_WAIT_MS = 10_000
