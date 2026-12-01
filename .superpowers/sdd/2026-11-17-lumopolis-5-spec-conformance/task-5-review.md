# Task 5 review (3b913c73)

Spec: PASS (with the Important finding below on design worlds).
Quality: APPROVED WITH FIXES (one Important, two Minor).

Rulings checked: person kind and validate defaults (P3), only world:annotate writes person evidence, claim built in ipc (P2), design-world merge in compile (P7, but see I1), shared EvidenceView (P10), e2e 7 chip / 8 console last, escaping with img-onerror test, trimmed-empty rejection, hashed atomic async store, cap 20 keeps newest, nameState-gated AI label.

## Deviation: data-evidence as escaped JSON - ACCEPT
Self-contained, so a click needs no index into a list that can change between render and click (the brief's `<i>` index would need claim-list context in the handler). Content is esc()'d at render, only the pane's own DOM feeds JSON.parse. Minor M1: JSON.parse in WorldCard has no try/catch or shape check; wrap it so a malformed attribute cannot throw in a click handler.

## generatedAt bump and design-save race - bump ACCEPT, race is real
- Bump (Math.max(now, old+1)) is needed because the pane skips equal generatedAt; fine.
- I1 (Important): designer.ts saves via main's store after a long AI call, outside the host `serial(key)` lock, and never calls mergeAnnotations. A person annotation made while a design refine runs is overwritten in the doc; it stays in the annotation store but design worlds are never recompiled, so it stays invisible until the next annotate on that design (which re-merges everything). Not "self-healing on next compile" for design worlds. Fix: have the designer save path (or store.load for design: keys) merge the annotation store, or re-merge in worldHost get for design keys. Add a test.
- M2: the annotate load -> save window against a project compile is covered by serial(key); only the designer path is unlocked.
