# Re-review, fix round 5d (1e8d2207..49023538)

## Finding Verdicts
- **Big project's card (~330x410) covered the 416x586 city; no line label clickable (world-visual:629)** - ADDRESSED. worldPane.tsx cardMaxHeight caps it to 132 px (unit-tested: 586-164-264=158 -> 152 on a step, -20); WorldCard.tsx scrolls the body under a fixed title and absolute x; the capped box is what cardReserve measures (WorldView.tsx cardCap -> maxHeight). Report shows local e2e test 2 passing in 3 themes, no e2e assertion changed. Line cards and tour captions share WorldCard.

## Checks
- 120 px criterion vs the 45% ruling: it is a width gate (is there >=120 px of city beside the card?), not a height test. In the narrow case the cap is a ceiling (cap = height - ask - 45%), so a card that already fits is untouched and wide panes are unchanged. Consistent with the ruling's intent; the literal "less than 45% free" is only checked implicitly. Gate leaves a 472 px pane with a full-height card and 120 px beside it, which is viewMath's own rule. Acceptable. Minor, wording only.
- 132 px card: 132 - 24 padding - 2 border = ~106 px; sticky h3 ~27 px, leaving ~79 px for the muted tech line and the first h4 + a line or two. Title and the first status line show; the first section is partly visible and scrolls. Tight but usable. At the 96 px floor (stages under ~300 px tall) only the title plus ~1-2 lines show. Minor.
- Feedback loop: none. Cap inputs are stage clientWidth/Height, legend reserve and askReserve; the card's measured size feeds only viewer.setCardReserve. The stage is absolutely sized and does not depend on the card; stage RO is mounted always (stage div is in the single return path, no early return).
- Resize while open: stage ResizeObserver re-reads, cap recomputes, and the card RO re-measures; WorldView.test covers narrow -> wide. Fallback without RO reads once (same as the card). Fine.
- Accessibility: body is role=region, name "Details", tabIndex=0, focus-visible ring, thin visible scrollbar; test covers it. Minor: tabIndex=0 is also a tab stop when the card is uncapped and not scrollable; harmless.
- react-refresh lint: 1 more warning on an existing pattern, 0 errors. Acceptable.

## New Breakage in the Fix Diff
None Critical/Important.

## Out-of-Scope Observations
None.

## Verdict
**Fix round:** All findings addressed, no new Critical/Important breakage. Two Minor notes above (120 px gate wording; very short cards show little before scrolling).
