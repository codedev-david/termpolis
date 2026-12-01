
## Round 6b (5ddcc745)

Re-review of e935c1a3 found the ring too close for a slab (I1) and three minor items.
- I1: the ring of planned parts now lies max(SLOT_CLEARANCE, largest district radius + one-building slab + sibling gap) past the farthest district (PLAN_RING_GAP is now 35, the floor), and a moved district is centred on the wireframe. No district that stood before can refuse the move. Test: a nine-building district at the outer edge, at the wireframe's angle.
- M1: the ring is computed before any district moves.
- M2: a moved district keeps WIRE_ROOM (17) from every wireframe still waiting.
- M3: moves in one compile are settled together (checked against each other's new spots; the first failing one stays and the rest are checked again). Test builds two ring parts in one compile.
- Ring spots no longer hold -0 (JSON round trip changed them).
Film: the shop-build Catalog's district is new and holds only it, and every older district lies inside the ring by at least its room, so the move is refused only by a district new in the same compile or another waiting wireframe within 17. Not re-filmed here.
