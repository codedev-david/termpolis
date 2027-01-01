/** SIGNED OFF 2026-11-27 (signoff-decisions.md) (M6): what a call says when the world host exited, did not start or did not answer in time. Which of
 *  them, and the exit code or the call, goes to the log only. */
export const HOST_STOPPED_MESSAGE = 'Lumopolis stopped responding. Try again.'

/**
 * A read, made once more when the host stopped under it: the next call starts a fresh one. For a question, which the
 * person would otherwise have to ask again. Once only: a map that stops its host every time must not keep starting one.
 */
export const onceMoreIfStopped = async <T>(read: () => Promise<T>): Promise<T> => {
  try {
    return await read()
  } catch (e) {
    if (!(e instanceof Error && e.message === HOST_STOPPED_MESSAGE)) throw e
    return read()
  }
}
