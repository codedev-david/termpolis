// When the 3D map's drawing buffer is fitted to its view (threeRenderer's fitBufferFor), in a module of its own: the
// e2e specs read it without loading three.

/**
 * How long the view's size must hold before the drawing buffer is fitted to it, once the view has drawn (resize).
 * Fitting the buffer gives the canvas a new size, which waits for the frames the GPU still has to draw (in software
 * rendering, a frame of a big world: 250 ms and more), so a pane divider dragged, which resizes the view every frame,
 * stretches the buffer it has over the new size and has it fitted once, when the drag holds still.
 */
export const BUFFER_SETTLE_MS = 150

/**
 * The performance measure each settled fit records (performance.measure, from the timer's call to the end of the
 * fit), so a check of the page's own work can leave out the fit by its name and count everything else.
 */
export const BUFFER_FIT_MEASURE = 'world-buffer-fit'

/**
 * The performance measure each resize records inside a frame-time window (perfBegin to perfEnd, the e2e harness's
 * __worldPerf), from the resize's start to its end: a check can then find it in a trace of the page and read its own
 * work on the thread's clock. Outside a window nothing is named, so a session's resizes leave nothing on the timeline.
 */
export const RESIZE_MEASURE = 'world-resize'

/**
 * The performance measure each look check after a settle records (threeRenderer's settleCheck in the task after the
 * fit's), and each later slice of the search a failed check starts (LOOK_SLICE_MS), so a check of the page's own work
 * can time them apart (look plan A2.1 note (10), Round 10; Round 11b: each held to the drag check's lookOwn).
 */
export const LOOK_CHECK_MEASURE = 'world-look-check'

/**
 * How much of the thread a look check's search takes at a time (threeRenderer lineShot, Round 11b): its looks are
 * tried until this many ms have passed, then it waits for the next frame, the camera keeping its look until it ends.
 * A search tries up to some 120 looks, a few ms each in a big world (its raycasts), 200 ms and more in all.
 */
export const LOOK_SLICE_MS = 8
/**
 * How many ms of its own task a new framing's line search runs before the rest of it goes on a slice a frame (Round 12,
 * LR-4): the flight sets off at once to the best look found so far and is re-aimed to the look the search lands on.
 */
export const LOOK_SHOT_MS = 16
/**
 * The units of work a step of a line search spends at most (threeRenderer's units, Round 13 LR13-1): a step that would
 * spend more yields first, so the slice's deadline (LOOK_SLICE_MS, LOOK_SHOT_MS) is checked between pieces of work no
 * bigger than this, however big the world. On the 1002-building all-miss fixture a unit costs 0.05 to 0.16 us warm on
 * the dev laptop (the biggest single piece is 1440 units), so a full step is about 1 to 2.6 ms here and stays under 8 ms
 * on a runner three times slower; the unit-cap test logs each OS's step times (its "step wall ms" line). A step goes
 * past the cap only by the one piece it begins with, which cannot be split: a ray at one object (a line's pick tube,
 * 728 units), an end's probe points (432 at the 12 floors a building has at most), a chain of matrices. The sort of a
 * ray's hits and the pick's two scans of them are no such piece: each is charged a unit a hit it looks at and spread over
 * steps (Rounds 14 and 15).
 */
export const LOOK_UNITS = 16000
