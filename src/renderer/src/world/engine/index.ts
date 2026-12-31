// Public surface of the Lumopolis engine. vite.world.config.ts bundles this file (with Three.js
// inlined) as dist-world/world-viewer.js for the website and the in-app view.
export { createWorldViewer, hasWebGL } from './createWorldViewer'
export type { CameraState, GestureMove, SelectionKind, WorldDrawn, WorldDrawnVisual, WorldGraphics, WorldQuality, WorldSelection, WorldViewer, WorldViewerOptions } from './createWorldViewer'
export { bottleneckCard, buildingCard, edgeCard, techCard, usesTech, escapeHtml } from './cards'
export { renderFallback } from './fallback2d'
export { loadBookmarks, MAX_BOOKMARKS, removeBookmark, saveBookmark } from './bookmarks'
export type { Bookmark } from './bookmarks'
export { DEFAULT_LAYERS } from './sceneModel'
export type { LayerState } from './sceneModel'
export { DEFAULT_THEME, DISPLAY_FONT, focusRing, focusRingInset, MONO_FONT, normalizeTheme, PALETTES, PANEL_BLUR, PANEL_BORDER, PANEL_FILL, PANEL_SOLID, THEMES } from './themes'
export type { HoloPalette, Theme, ThemeName } from './themes'
export type { TierName } from './tierBudget'
export { validateWorld } from '../../../../shared/world/validate'
