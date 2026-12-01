# Re-review 5c (34a73af5..1e8d2207)

Finding (click 2 px off a building opened no card; Chromium floors click coordinates): ADDRESSED. createWorldViewer.ts clickAt() picks at the recorded pointerup when floor(up) equals the click's whole pixel, else the click's own point; used by onClick and onDblClick.

Checks:
- Missing/stale pointerup: a stale `up` is only used when it lies under the click's own whole pixel, so the error is under 1 px (the same pixel). Keyboard-generated clicks (clientX/Y 0 or element centre), a pointerup outside the canvas, and a different pixel all fall back to the click's point. Touch and pen: pointerup precedes click and carries the same fractional point, so the fix applies equally.
- Drag guard: measured from the fractional point against the fractional pointerdown, with DRAG_PX unchanged; with no pointerup it falls back as before. The existing drag test still passes the fallback.
- dblclick explode path: only the pick point changes; the node-only, external and exploded toggle logic is untouched.
- Dispose: pointerup listener removed alongside the others.
- Unit test: fails without the fix (pick would be called with 1111,341, not 1111.4,341.3). It also covers dblclick and the two other-pixel fallbacks.
- e2e: diff adds only a pre-click diagnostic string, a screenshot on miss, and a longer failure message. No assertion is changed or weakened.

New breakage: None (Minor, non-blocking: `up` is never cleared, which is harmless given the same-pixel guard).
Out-of-scope: None.

Verdict: All findings addressed, no new Critical/Important breakage.
