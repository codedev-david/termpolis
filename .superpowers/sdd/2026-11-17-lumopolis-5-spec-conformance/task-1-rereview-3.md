# Re-review, fix round 3 (a3c4d1ec..a124e138)

Verdict: APPROVED (no Critical/Important). CI 44026244314 decides the visual outcome; not run locally.

## Verdicts
- (a) Measured fit - ADDRESSED. districtLabel() calls measure() on demand, which appends the element to labelRenderer.domElement, shows it hidden, reads offsetWidth/Height. So the first fit (inside draw, after the label exists) measures; it does not wait for a refit. If the host is not laid out yet (0 width) nothing is cached, the 64 fallback is used, and the ResizeObserver refit measures properly. Half = w/2 + 6 glow; end points drop by h/2; 2 passes.
- (b) Clamp - ADDRESSED. Districts are pin candidates every frame (layLabels each animate). clampIntoView shift is baked into the candidate position, so placeLabels sees the pinned position, then the shift is added back to the nudge. Hidden (non-placed) labels get no shift. Oversize boxes are centred.
- (c) Dialog - ADDRESSED. BuildItDialog is a child of the world-view root, which is position:relative with the pane width (worldPaneStyle), so 100% = pane. Dialog stays left-1/2 / -translate-x-1/2 centred, so 12 px each side; button reachable. Same class fixes the clone and design-start dialogs.

## Open (Minor)
- Clamp inset is 4 px but the glow reaches 6 px, so up to 2 px of glow can clip at the canvas edge; the box itself is whole.
- dialogFit.test.ts asserts the class string only, not the layout; the real check is e2e/CI.
- Earlier Minors from round 2 are unchanged.
