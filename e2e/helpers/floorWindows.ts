// The floor spec's "a window that counted nothing measured nothing" rows (e2e/lumopolis-floor.spec.ts, test 7).
/** One scenario's window, as the floor spec records it. */
export interface FloorWindow { scenario: string; frames: number; heldStart: boolean; heldEnd: boolean }
/** One row: whether the window measured something, and the message it fails with. */
export interface FloorWindowRow { scenario: string; ok: boolean; message: string }

/** The frames an arrival must show to count as measured (LEAD ruling, floor :579). */
export const ARRIVAL_SHOWN_MIN = 10

/** Every window but the typing one (it yields to the keys, its own bar) must have measured something. The arrival is
 *  read from the frames it showed: its counted window drops the first frames after a wake (SAMPLER_SKIP_FRAMES), which
 *  in software can be all of a 2 s arrival (G1 48696880600: 0 counted, 21 shown). Every other window reads its counted
 *  frames. */
export function floorWindowRows(scenarios: readonly FloorWindow[], arrivalShown: number): FloorWindowRow[] {
  return scenarios.filter((x) => x.scenario !== 'typing').map((x) => x.scenario === 'arrival'
    ? {
        scenario: x.scenario,
        ok: arrivalShown > 0 && arrivalShown >= ARRIVAL_SHOWN_MIN,
        message: `the arrival window showed ${arrivalShown} frames, under ${ARRIVAL_SHOWN_MIN} (${x.frames} counted; loopsHeld ${x.heldStart} -> ${x.heldEnd})`,
      }
    : {
        scenario: x.scenario,
        ok: x.frames > 0,
        message: `the ${x.scenario} window counted no frames (loopsHeld ${x.heldStart} -> ${x.heldEnd})`,
      })
}
