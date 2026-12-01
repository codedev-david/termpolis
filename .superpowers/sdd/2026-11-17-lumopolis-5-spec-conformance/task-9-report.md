# Task 9 report: bookmarks and the 2D map

Status: DONE. Added bookmarks.ts, cameraState/setCamera (cameraRig.to, threeRenderer getCamera/flyTo), SVG map in renderFallback(doc, title), Bookmarks menu and 2D map switch in the toolbar, WorldView wiring (map2d kept in termpolis.world.map2d, display-name heading, probe cameraState).
Restore order: the card's framing flight finishes first, then setCamera(saved, false) takes over (otherwise the card flight overrode the saved pose). Reduced motion makes setCamera instant.
Tests: tests/renderer/world 505 pass; changed files 100% (stmts/branch/funcs/lines); tsc clean; eslint 0 errors; e2e world-view 9/9 pass (test 5 flaked once under load, passed on rerun; test 8 added, console check renumbered 9 and last).
Build note: used temporary Tailwind 3 postcss/index.css/tailwind.config for electron-vite build, then reverted.
