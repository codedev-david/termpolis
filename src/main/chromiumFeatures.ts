// The Chromium features Termpolis turns off, as ONE --disable-features value: a second --disable-features switch
// replaces the first, so every name has to go in the same one.
import type { GpuPolicy } from './gpuPolicy'

/** Both spellings: Chromium 131 renamed the VAAPI features, and ignores a name it does not know. */
const VAAPI = ['VaapiVideoDecoder', 'VaapiVideoEncoder', 'AcceleratedVideoDecoder', 'AcceleratedVideoEncoder']

/**
 * OF-41. Chromium (on by default in Electron 43) holds a renderer's timer tasks after each key until the next
 * frame is drawn. xterm parses a write inside a setTimeout(0) unless its queue is empty at that moment, so a
 * keystroke's echo then waits for the next frame, and a frame that waits on a long raster (the Split View pane
 * remount: 95 to 273 ms on macOS CI, trace 48745094871) holds the echo with it, with main and the PTY done in 1 ms.
 * A terminal's echo must not depend on the frame clock, so the deferral is off.
 */
const TYPING = ['DeferRendererTasksAfterInput']

export function disabledChromiumFeatures(gpu: Pick<GpuPolicy, 'disableVaapi'>): string {
  return [...(gpu.disableVaapi ? VAAPI : []), ...TYPING].join(',')
}
