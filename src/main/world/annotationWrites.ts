// DSN R7 (D7-1): whether this process may write Lumopolis annotations. A launch that does not hold the single-instance lock
// is a second copy that quits at once, and until main holds the lock no annotation write may run: a second copy's start-up
// recovery would take back a note the first copy's live transaction wrote. Every write path (a transaction, start-up
// recovery, alias adoption) asks this first, and main arms it only once app.requestSingleInstanceLock() succeeded
// (startAnnotationWrites in annotations.ts). Kept in a module of its own, with no imports, so the test setup can arm it for
// the suite (a test process stands for the main that holds the lock) without loading the store.

let armed = false

/** Lets this process write annotations from now on: main calls it once it holds the single-instance lock. */
export function armAnnotationWrites(): void {
  armed = true
}

/** Whether this process may write annotations (armAnnotationWrites was called). */
export function annotationWritesArmed(): boolean {
  return armed
}
