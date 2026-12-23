// Hand control: the words and the one window event shared by Settings, the Lumopolis pane and the controller.

/** Dispatched when Settings ▸ Lumopolis ▸ Hand control flips (detail: the new value), so an open map shows or hides its toggle. */
export const HAND_CONTROL_EVENT = 'termpolis:worldHandControl'

/** The privacy line, shown with the switch and beside the toolbar toggle, word for word. */
export const HAND_PRIVACY_COPY = 'Hand control uses your camera to track your hand on this computer. Video is never recorded, stored or sent anywhere.'

/** Why hand control would not start, in plain words. Each one turns the toggle back off. */
export const HAND_WORDS = {
  noCamera: 'No camera was found. Plug one in, then try again.',
  denied: 'The camera is blocked. Allow Termpolis to use the camera in your system settings, then try again.',
  busy: 'The camera is being used by another app. Close that app, then try again.',
  silent: 'The camera did not start. Check that no other app is using it and that Termpolis is allowed to use it, then try again.',
  refused: 'Hand control is switched off. Turn it on in Settings, under Lumopolis.',
  noGraphics: 'Hand control needs graphics acceleration, and this computer is not giving it to the app.',
  flat: 'Hand control works on the 3D map. Switch the 2D map off first.',
  stopped: 'Hand control stopped because the camera or the tracking stopped answering. Turn it on again.',
  failed: 'Hand control could not start. Try again, or turn it off in Settings.',
} as const
export type HandWord = keyof typeof HAND_WORDS

/** The legend: what each hand shape does, as short lines. */
export const HAND_LEGEND: ReadonlyArray<{ shape: string; does: string }> = [
  { shape: 'Open palm, then move', does: 'Turn the map' },
  { shape: 'Pinch and move', does: 'Slide the map' },
  { shape: 'Two hands apart or together', does: 'Zoom' },
  { shape: 'Point and hold, or pinch to click', does: 'Choose a part' },
  { shape: 'Both hands pulled apart fast', does: 'Back to the whole map' },
  { shape: 'Fist', does: 'Pause' },
]
