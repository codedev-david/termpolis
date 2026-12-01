# WP-SHELL re-review 1 (fix 75f79eab on base 917a86a2)

## I1: ADDRESSED
- `WorldPaneBoundary.tsx` componentDidUpdate (diff lines 21-24) retries only when `this.state.failed` AND `prev.request !== this.props.request || prev.root !== this.props.root`.
- No retry loop: a retry that fails again re-enters failed via getDerivedStateFromError, but the next componentDidUpdate sees identical props, so it does not retry. The guard also makes the setState safe (no unguarded setState in componentDidUpdate).
- `prev` is the previous props argument React supplies, so no stale comparison. A change while not failed is ignored.
- Focus: the heading ref callback (focusHeading) runs on mounting the failed view; retry unmounts it, and a later failure mounts a new heading and focuses it. Nothing lost.
- App.tsx:1258-1262 passes `root` (a string) and `request={worldPane.request}` (state value), so identity changes only on a real new open or a terminal switch; unrelated parent re-renders do not trigger a retry.
- Test (WorldPaneBoundary.test.tsx diff 78-98) covers: request change retries and recovers; root change retries (load called 2x); an unrelated prop change (width) does not retry (still 2x). Implementer reports it fails without the fix.

## M4: ADDRESSED
- WorldLegend.test.tsx:139 now renders `<WorldPaneOpening width={500} overlay={null} onClose={() => {}} />`.

## New Critical/Important breakage
None.

## Out of scope observations
- If the request changes while the load is still pending and the load then fails, the pane shows the error without an automatic retry (the Try again button covers it). Minor.

Verdict: Approved
