# Lumopolis Holotable Look: Design Spec (WP-LOOK)

**Status:** design, for David's review. **Date:** 2026-11-24. **Plan:** `docs/superpowers/plans/2026-11-24-wp-look-holotable.md`.

**Parent spec:** `docs/superpowers/specs/2026-11-15-world-view-design.md` (the 2.0 spec). This doc changes how Lumopolis looks and how it keeps its frame rate. It does not change the world grammar (2.0 spec §5.1): every rule there still holds, and §4 below says how each one is drawn in the new look.

**Visual target:** the look test `OneDrive - MSI\Documents\Work\AI Tools\Termpolis 2.0 Launch\Look test\Lumopolis - Look test Holotable - 2026-11-24.html` and its `Supporting files/` (`src/v1.js`, `parts.js`, `core.js`, `v1.css`, `perf.json`, `screenshots/`, `clips/`). We port the ideas from it, not the code. The spike is a throwaway page: it has no picking, semantic zoom, context-loss handling, export path or tests, and it uses MSAA, which the product must not.

---

## 1. Intent

David chose the Holotable look (2026-11-24) as Lumopolis's 2.0 face: "super professional like in the movie Iron Man". It is an **original** holographic style: a projector table that throws a city of light into the air. Nothing is copied from any film, game or product: no film logos, typefaces, interface layouts or colour schemes. The style is built from generic holographic ideas (additive light, scan lines, a projector disc and fresnel edges), and every mark in it tells the user something about the codebase.

The look must earn its place in three ways:
1. It reads as more professional than today's neon city at first sight. A first-run impression is the 2.0 goal ("correct, not fast").
2. It runs at 60 fps on ordinary laptops, falls back gracefully on weak and software GPUs, and never shows a blank or white map.
3. It stays honest. Every mark maps to data (2.0 spec rule #12), and nothing decorative can be mistaken for data.

## 2. Goals, non-goals

**Goals**
- The Holotable visual language described in §3 and §4, in the app pane and in exported worlds alike.
- Three quality tiers (High, Low, Flat) with an automatic drop when frames miss, hysteresis so a tier never flaps, and a user override.
- A frame-time sampler built into the app, and a CI perf soak on Linux, Windows and macOS.
- The 4K blank-canvas fix (deferral-audit #30) closed before any look work lands.
- Four data fixes the look test exposed (§9), plus the two engine items parked for WP-LOOK: VISFLAKE Minor 2 and WP2 M-a.

**Non-goals**
- New world grammar, new layers or new interactions. Hover, click, explode, tours, bookmarks, Ask and the 2D map behave as they do now.
- Real-time shadows, ray-marched volumes and MSAA. MSAA stays off at every tier (RESP).
- Web fonts or any network fetch. The renderer makes no network calls (#132), and exports work offline.

## 3. Visual language

### 3.1 Palette (theme `holotable`)

| Token | Value | Used for |
|---|---|---|
| `background` | `#010409` | clear colour, pane and canvas host background, export page body |
| `holo` | `#3fd0ff` | the cyan family: plates, slab edges, disc, conduit base glow |
| `ink` | `#d6f3ff` | label text, card text |
| `muted` | `rgba(150,205,230,.55)` | secondary text |
| `attention` | `#ffae42` | amber: built parts with no tests (grammar), hot links, the travelling pulse head, the user's focus ring |
| `orb` | `#7fdcff` | outside orbs |
| `heat` | `HEAT_COLOR #ff6a2b` (unchanged) | live latency (heat) |
| `seal` | `#4ade80` (unchanged) | the verified ring |
| `select` | see §10, decision D1 | the selection mark |

District hues fold into the blue family: `hue = 186 + ((h * 0.37) % 38)` degrees, saturation 0.9, lightness 0.56, where `h` is the district's existing hue from `sceneModel`. The brightness of a district's plate is multiplied by `min(1, 2.2 / sqrt(members))`, so a district with many buildings does not outshine the rest. Each district keeps its own hue, so neighbours stay tellable apart. Cargo colours (`doc.cargo[*].color`) are **not** folded: they are data, and the legend shows them as they are.

Blueprint and Glass stay as palettes on the new materials. What happens to Neon is decision D2 (§10).

### 3.2 Materials

Every Holotable material is an additive `ShaderMaterial` with `depthWrite: false`, except the opaque pick proxies, which never draw. Shaders are plain GLSL strings in one module section, the Shaders section of `themes.ts` (first written as `holoShaders.ts`; ruling LB-1 merged the look's modules into `themes.ts`). They run under WebGL2 through three's `ShaderMaterial`, so `fwidth` needs no extension. Uniforms are built by pure functions that can be unit-tested.

- **Hologram slab** (a floor or a block, instanced through the existing `batching.ts` pools): a fresnel fill, edge lines from `fwidth`, scan lines `sin(worldY * 6.5 - t * 2.2)`, a slow vertical sweep band and a brighter roof. Per-instance state uses the spike's encoding: selected ≥ 1.5, hovered ≥ 0.75, related 0.25 to 0.75, dimmed ≤ -0.5. Gain is `1 + 0.8 hover + 0.35 related + 0.9 selected`, and dimmed parts are multiplied by 0.14. The spike's per-slab flicker is **dropped** (§7, photosensitivity).
- **District plate** (a hex SDF on one quad per district): rim, inner rim, a 5-unit grid, a halo and a faint wall. The expanding wave runs only on a change animation (`animateChanges` rise) or when a district is focused, never idly. Focus eases at `easeShare` by time, not 0.15 a frame: lit is 0.5 to 0.7, dimmed is -0.5.
- **Conduit ribbon**: a screen-space-width ribbon on the existing quadratic curve, with the control point raised by `d * 0.22 + 4`. All conduits are merged into two draw calls, one solid and one dashed, with per-vertex edge index and state attributes. Width is `conduitStyle().width` mapped to pixels (1.5 × pixel ratio at the reference width, 3.0 when focused). Colour is the cargo colour, with additive glow. Lit lines are 4× brighter, dimmed lines × 0.08.
- **Orb**: instanced spheres with fresnel and a scrolling latitude/longitude grid. The selected orb is × 2.2. Heat mixes toward `heat`.
- **Stage** (§4.3): the projector disc shader, light shafts, dust points and the outside-ring track.

Picking does not change. Buildings pick through their existing per-part objects and `toleratedPick`. Lines pick through their CPU curves (`linePoints`, `screenPoint`). The ribbons only draw.

### 3.3 Glow and bloom budget

- Post chain in High: RenderPass, then UnrealBloomPass (strength 0.6, radius 0.5, threshold 0.3), then a grade pass (vignette 0.5, grain 0.03), then OutputPass. ACESFilmic tone mapping, exposure 0.95.
  - **Departure (Task 11), PENDING SIGN-OFF: the grade pass runs after OutputPass, not before it.** This is the spike's order (`core.js`: render, bloom, output, grade), so the vignette and grain act on the finished, tone-mapped sRGB picture. Before OutputPass the grain (±0.015, from amplitude 0.03) would be added in linear light, and the sRGB encode makes a small linear step large near black. The `#010409` background, which tone maps to about (0, 0.2, 0.4)/255, would be lifted by up to about (12, 22, 16)/255 through ACES at exposure 1, or (11, 21, 15)/255 at 0.95, and by up to about (33, 34, 36)/255 with no tone mapping. That is visible noise on black. After OutputPass the same grain moves each channel by at most about 4/255 (0.015 × 255). The 48/255 first quoted for this was the whole 0.03 added in linear light with no tone mapping, about (49, 49, 51)/255. The grain adds at most half that amplitude, and OutputPass tone maps it, so that figure overstates the lift.
- Low: the same chain, with the bloom pass at half size (a quarter of the pixels) and no grain.
- Flat: no composer. The scene renders straight to the canvas with emissive gains raised to make up for the missing bloom.
- **White-out budget.** `world-visual` keeps `MAX_WHITE_FRACTION = 0.005`: no more than 0.5% of the canvas may be saturated white, at the overview, the building close-up and the line close-up. The spike breaks this: its selected tower burns white. The product holds it in three ways:
  - each additive material clamps its own output;
  - the slab fill alpha falls with the slab count along a view ray (the instance's `stack` attribute, the number of floors above it, scales the fill by `1 / (1 + 0.12 * stack)`);
  - the selection column's alpha is at most 0.35.
  The threshold is never raised to make the look fit.
  - **Departure (Task 12), PENDING SIGN-OFF: at Flat the slabs blend by MAX, not by adding.** At Flat the slab materials use `CustomBlending` with `MaxEquation` (One, One), so where floors overlap the brightest layer wins. High and Low still add, and the plates add at every tier.
    - The numbers: with additive blending at Flat, the overlapping floors went 1.5 to 2% white, even with the fill cut to 0.08. With MAX, the worst case over every world, theme and tier is 0.197% white.
    - Why a gain cut was not enough: at Flat each layer is tone-mapped and encoded on its own straight to the screen. The edge lines on overlapping two-sided slabs still summed to white, and cutting the gain further made the scene too dim. MAX keeps the Termpolis overview's mean brightness over the background at about 30.
    - The cost: at Flat, a dimmed, fogged or fading slab drawn over its brighter lit plate disappears instead of tinting it, because the brighter plate wins.
    - WebGL 1 without `EXT_blend_minmax` has no MAX equation, so there the Flat slabs add, on a cut gain (`SLAB_GAIN.flatAdded`).
- Bloom applies to the canvas only. CSS2D labels never bloom.

### 3.4 Scan lines and grid

- Scan lines are a fixed material texture, the same on every slab. They carry no data, so they move at one speed everywhere.
- The plate grid has a fixed 5-unit pitch in world units, so it gives a sense of scale.
- The disc's ticks and rings are stage marks (§4.3).
- Under reduced motion, every scan line, sweep and grid scroll is frozen at t = 0.

### 3.5 Selection, hover and pulse

- **Hover** lights the part (state 0.75 or above), its conduits (lit) and its neighbours (related), and dims the rest. The rules are today's `RenderFocus`; only the drawing changes.
- **Selection** draws three marks on the selected part:
  - a ring at the base, which rotates and pulses its scale by 4%;
  - a hex outer ring;
  - a light column up the part.
  The colour is decision D1. The shape alone tells selection apart from every data mark: no data state draws a column.
- **Pulse** (`pulse(edgeIds)`, the conversation playing an answer): a pulse head in `attention` amber travels the ribbon once per call. It never runs idly. Flowing marks on a solid conduit are packets, whose shape and colour come from the cargo. They are never dashes, because a dash means a guess or a planned line (grammar).

### 3.6 Labels

Labels stay CSS2D DOM, placed by today's `placeLabels` and decluttered by it, so the no-overlap guarantees in `world-visual` hold. Only their styling changes.

| Label | Style | Data |
|---|---|---|
| District | display font, weight 300, uppercase, letter-spacing .38em, cyan glow; a mono subtitle line | name, then "N parts · M files" |
| Building | display font 11px, a 1px cyan left rule, ink colour | building label (the jobs or tech layer) |
| Floor tag (exploded) | mono 10px on a dark plate with an amber left rule | `NN name count`: floor index, floor name, file count |
| Orb | mono 10px, ink colour | host or agent name |
| Line label | today's line label, restyled to the panel look | edge label |

- **Font stacks.** No web fonts are loaded. Display: `Bahnschrift, "DIN Alternate", "Roboto Condensed", "Segoe UI", system-ui, sans-serif`. Mono: `"Cascadia Mono", "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace`. Label widths differ by OS, so placement keeps measuring the real DOM boxes, as it does today.
- **Contrast.** Every label has a dark text halo (`0 0 1px #000` plus a 2px shadow in the background colour), so it keeps 4.5:1 against a lit slab behind it. Floor tags sit on an opaque plate.

### 3.7 Chrome: card, legend and toolbar

The chrome takes the panel look: a dark gradient, a 1px cyan border, an amber 2px left rule on the card, and mono overlines.

- **Software or Flat tier:** the card and legend are opaque, with no `backdrop-filter`. This is ASKFLAKE's rule and it stands. Blur is used only at High on hardware.
- The legend keeps its shapes and cargo colours as they are (#30), and gains one row that explains the selection mark.

### 3.8 Arrival

On the first open in a session, the world arrives in about 1.6 s:
1. the disc draws;
2. the buildings grow per district;
3. the conduits draw along their length;
4. the orbs fade in.

The spike's arrival took 3.6 s; this one is shorter. The arrival animates uniforms only: every object stands at its final position from frame one, so picking, `screenPoint` and the e2e checks work during it. A click or key press finishes it at once. It is skipped under reduced motion, at the Flat tier and on a restore after a context loss. `drawn().arrival` reports `'running' | 'done'`.

### 3.9 The view never changes the world

- **A frame depends only on the world and the view now**, never on the views before it. A draw, then resizes, then nothing, a restyle or a second draw, gives the whole scene (lines, pick tubes, packets, ribbons, grid, labels) that the same steps give drawn at the final view. Two anti-flap bands are the only exceptions, and the path tests may exclude only these, by name:
  - `PORTRAIT_HOLD` (1.1): a view whose width-to-height lies in [1, 1.1) stays portrait if it was portrait, so a pane dragged across the square does not flip the overview back and forth;
  - `LABEL_GAP` (6 px) / `LABEL_KEEP_GAP` (1 px): a label needs 6 px clear round it to appear, and one already shown stays while 1 px is clear, so labels do not blink as the view moves.
- **The world's scale is the world's own** (OF-44, lead option B): the pick tubes, hover reach and packets are sized from the world's overview fitted in a fixed reference view, `SCALE_LENS` (800 by 600, no panels, `BASE_FOV` 55, landscape), as `max(1, sqrt(dist / PROTO_OVERVIEW))`, never from the pane. At the reference view the widths are the ones a fit in the view itself gave. A resize therefore never builds the world again; it only fits the camera and the grid again.
- **A line takes a click or hover within `LINE_PICK_MIN_PX` (4 CSS px) of it on screen, in any pane** (OF-44, lead ruling 3): `max(LINE_PICK_REF_PX, 4)`. `LINE_PICK_REF_PX` (0.82 px) is what the reference view gives at the districts zoom, the half-width of the wide test city's thinnest pick tube; a 1.6 px target is too thin to aim at, so the 4 px floor rules. CSS pixels, so the reach is the same at any devicePixelRatio. A pick tube is sized by the world alone; where the click's ray meets nothing (open ground), the pick finds the line whose drawn path passes within 4 px of the click, the nearest when two are in reach, worked out at the pick from the view drawn now, so a resize still builds nothing. Hover picks the same way. In front of a building or slab only a line the ray really touches takes the click, as before, so the floor never takes a click from a building and the framing search's picks (`castSteps`, which cast the tubes alone) still hold at the click.

## 4. What maps to what data

The 2.0 spec's rule #12 says every Look and conduit property derives from a doc field. WP-LOOK extends it to every **mark**. A mark is one of two kinds:
- a **data mark**, which varies with doc fields and nothing else;
- a **stage mark**, from the closed list in §4.3, which varies only with the world's layout extent (its radius) and with time.

The conformance test (plan Task 10) pins both: `holoMarks(scene)` is the same for two docs that differ only in `generatedAt`, and every stage mark is the same for two docs with the same layout extent.

### 4.1 Data marks

| Mark | Data it shows |
|---|---|
| District plate (position, radius, hue) | district; `SceneDistrict.pos`, `radius`, `hue` (folded, §3.1) |
| Plate brightness | member count (`min(1, 2.2/sqrt(n))`) and focus |
| Plate wave | a change animation (`animateChanges.rise`) in that district |
| Slab stack (floors, height) | `SceneBuilding.floors`, `height`; floor order from `floorOrder` |
| Slab look | `Look`: solid = hologram; `wire` (proposed) = a pulsing wireframe with no fill; `amber` (gap: built, no tests) = amber edges; `fog` = fog; `fading` = fading |
| Verified ring | `ring` (status verified), drawn in `seal` green and rotating |
| Changed outline | `outline` |
| Process shell | `processShell` (the processes layer) |
| Slab and orb heat | `heat` (from `layers.live` latency) |
| Floor tag | floor index, floor name, member count |
| Conduit path, width, colour | from/to; `conduitStyle().width` (rate); cargo colour |
| Conduit dashes | `dashed` (planned or guessed) |
| Packets | cargo shape and colour, flow on solid conduits |
| Pulse head | `pulse()` calls (an answer being read) |
| Orb | external (`orbs`), its `fog`, its kind (agent: a ringed glyph; service: the latitude/longitude sphere) |
| District slab signals (far zoom) | `slabSignals` (heat, outline, fading, fog), as today |

### 4.2 Interaction marks

The selection mark, the hover light and dimming, and the focus ring come from the user, not the doc. They are tested by interaction, not by #12.

### 4.3 Stage marks (closed list)

| Stage mark | What it may vary with |
|---|---|
| Projector disc: rings, ticks, spokes, the slow amber arcs | layout extent (radius); time |
| Disc sweep | runs only while a compile or an Ask is in progress (the world is "working"); still otherwise |
| Outside-ring track (a 256-segment loop) | the orb ring radius; drawn only when there are orbs |
| Beams from the disc to each plate | one per district: the plate positions (data-derived positions, no data of their own) |
| Light shafts (2 in High, 1 in Low, 0 in Flat) | none |
| Dust (1800 in High, 600 in Low, 0 in Flat) and stars (existing) | none |
| Vignette and grain | tier |

The legend's "How to read this" note lists the stage marks as "the table", so no one reads them as data.

## 5. Quality tiers

| | High | Low | Flat |
|---|---|---|---|
| Pixel ratio | `min(dpr, 2)`, then the tier pixel budget | `min(dpr, 1) * 0.75` | `min(dpr, 1)` |
| Pixel budget (drawing buffer) | 8.3 MP (3840x2160) | 2.07 MP (1920x1080) | 2.07 MP |
| Composer | bloom full, grade with grain | bloom half size, no grain | none |
| Stage | disc, 2 shafts, 1800 dust, track, beams | disc, 1 shaft, 600 dust, track, beams | disc (static), track; no shafts, dust or beams |
| Scan lines and sweep | animated | animated | static |
| Card and legend | blur allowed on hardware | opaque | opaque |
| Draw-call budget (Termpolis repo, overview) | ≤ 80 | ≤ 55 | ≤ 40 |

- Software renderers (`softwareRenderer()`: SwiftShader, llvmpipe, WARP "basic render" and the like) start at **Flat** and keep today's RESP rules: the 1920x1080 pixel budget, one frame in flight, the fence, and the deferred first frame.
- The budget limits every render target, not only the canvas. The composer's targets and the bloom mip chain count toward it at their own sizes.
- `bufferCap` (MAX_RENDERBUFFER/TEXTURE/VIEWPORT) still caps everything, and `fitBuffer`'s order is kept.

### 5.1 Auto-drop rule and hysteresis

A pure `qualityGovernor` reads the frame sampler (§6) and decides the tier.
- **Samples.** Only frames the loop actually drew count, and only back-to-back ones: the gap from the previous frame counts only if that frame was drawn too. The first 5 frames after any wake, resize, tier change or context restore are skipped. Hidden-pane time never counts.
- **Window.** 120 counted frames, or 2 s, whichever comes first, with at least 30 frames.
- **Drop.** High drops to Low when two windows in a row have a p95 above 18.5 ms (the 16.7 ms budget plus a 10% margin). Low drops to Flat when two windows in a row have a p95 above 33 ms.
- **Rise.** A tier rises one step only after 10 s of windows whose p95 is under 60% of the higher tier's budget (10 ms to rise to High). It rises at most once per session.
- **No flapping.** A tier dropped from twice in a session is locked out of auto mode for the rest of the session.
- **User override.** Toolbar ▸ Quality: Auto (the default), High, Low or Flat. A chosen tier is never changed by the governor. The choice is kept in the world settings.
- **Context loss.** The first loss restores one tier lower than before. The second loss goes to the 2D map, as today. `forgetWebGL()` still runs on every loss, and the `hasWebGL()` cache is kept.

### 5.2 First frame

- **First painted frame:** the first frame drawn after `load(doc)`.
  - Hardware: ≤ 400 ms at 1080p on the reference iGPU.
  - Software: ≤ 3 s at the budget.
- Shaders compile with `renderer.compileAsync` (KHR_parallel_shader_compile) before the first full frame. Until then the frame draws the background and the static disc.
- `drawn().firstFrameMs` reports it.

### 5.3 No blank map (4K fix, plan Task 0)

The Linux CI incident drew a white canvas for 8 to 13 minutes at 3840x2160, with the DOM labels drawn over it. Some fixes have landed since:
- the context-loss handling (first loss, then the 2D map after a second);
- the size cap (`bufferCap`, `fitBuffer`);
- the software pixel budget, no MSAA, the fence, and the deferred first software frame.

WP2's rereview (M4) said the cap is not the white-map fix. WP-LOOK closes the rest:
1. **Never white.** The canvas, the canvas host and the label layer get `background: var(--world-bg)` (the theme background) in CSS. An undrawn or dropped canvas then shows the theme's dark background, never white or the window behind it.
2. **A budget at every tier**, not only in software (§5 table). A drawing buffer the browser silently shrinks (`gl.drawingBufferWidth < canvas.width`, which Chromium does when an allocation fails) counts as over budget. The pixel ratio steps down until the buffer matches. The pixels the browser gave a shrunk buffer are kept as its budget: a later resize asks at once for the largest ratio that fits it, up to the whole ratio, so a transient failure does not keep the view soft for the rest of the session.
3. **A first-frame watchdog** in `createWorldViewer`. It fires if no frame is presented within 4 s on hardware or 15 s in software, if `gl.isContextLost()` is true with no loss event, or if the shrunken-buffer check fails twice. It then drops one tier and retries. At Flat it shows the 2D map with the notice "Lumopolis switched to the 2D map because this graphics card could not draw the 3D view." (`graphics('flat')`). The drop is the governor's step down (Task 3): High, then Low, then Flat, then the 2D map. Each step starts the checks again at the lower tier (the 4 s or 15 s wait, two watchdog ticks for a lost context with no event, two shrunk-buffer failures), so a map that never draws on a GPU reaches the 2D map after about 12 s, not 4 s. The notice at the last step is the one quoted above, sent as `graphics('watchdog')` (not `'flat'`, which is the second context loss's), as before Task 3. **Known limit:** a frame counts as presented when it is handed to WebGL (`render()` returns), not when it reaches the screen. WebGL has no presented signal, and a `gl.finish()` or `readPixels` would stall every frame, so a GPU that takes the calls and never shows a frame does not trip the watchdog; the lost-context handler and the e2e painted check (4) cover that class.
4. **e2e** at 3840x2160 and 5120x2880, 0 retries, on all three OSes. The canvas, with its overlays hidden, must have a lit fraction above `MIN_LIT_FRACTION`, a white fraction below `MAX_WHITE_FRACTION`, and the background pixels nearest each corner that the frame leaves empty (read exactly, bloom excluded), each within the drawn-background tolerance; every pixel in each corner patch is not white.[^painted] **Deviation (CI):** the macOS runs (the soak's macOS copies and Tests' macOS job, `RESPONSIVE_REDUCED=1`) check 3840x2160 only: a 5120x2880 world drawn in software on SwiftShader's LLVM backend starves the macOS runner's few cores. Linux and Windows check both sizes. 5K on a Mac is drawn on its GPU in use, which Task 20's hardware run covers.

[^painted]: Amended 2026-12-03 (lead ruling, OPENDIFF painted check P and its Amendment A; signoff-decisions.md). The text was "its corner pixels within 8 levels of the theme background". The check proves the canvas painted its clear colour; its premise that the corners are empty held only through main's path-dependent grid size, and with the grid sized from the current fit a portrait pane rightly shows grid lines in its top corners. Each pixel is judged (stricter than a median), at least 16 per corner chosen from the geometry the app reports, nearest the corner first, up to 64. In world-responsive (High, bloom on) the bloom exclusion is a measured frame: a second shot of the shipped pipeline with only the bloom pass disabled by a test-only probe (the render and output passes still run, so the clear colour is tone mapped as shipped), which must differ from the first; a third shot after restoring the bloom must equal the first byte for byte. "Not white" and the lit fraction are judged on the first (shipped) shot. The looping motions are held at one phase for all three shots (a test-only probe), and no geometric bloom reach is used. A frame drawn at Flat (no composer, so no bloom; the governor can step a software-drawn 4K or 5K window down to it) has no bloom to turn off: there the second shot must equal the first byte for byte instead (amended 2026-12-11, LOOK-E, reported to lead). What the frame leaves empty is read exactly, not from geometry (amended 2026-12-11, lead ruling (1)): a test-only probe draws the held frame (as the second shot has it) once over black and once over white to the canvas and reads it back; a pixel is free only where it read exactly black over black and exactly white over white, so anything drawn there, however faint, covers it. The drawing-buffer mask is mapped to the shot by each shot pixel's footprint plus one buffer pixel each side, then grown by a 2 px disc. A corner with fewer than 16 free pixels near it fails as "cannot be judged"; a corner with none free in its quadrant is reported to lead with the mask shot, neither failed nor passed. Both sizes must be reached and judged where the run checks them. The same change adds one real-app hover check: a pointer 0.9 × `LINE_PICK_MIN_PX` (4 CSS px) off a line, at a point only the pick floor picks, hovers that line, and one 3 floors off hovers nothing (e2e/world-view.spec.ts test 8b, a test-only probe gives the points).

## 6. Performance measurement

- **Release bar:** at 1080p on integrated graphics in High, the frame-time p95 is at most 16.7 ms (60 fps). Low holds 60 fps on a weak GPU. The software floor is documented. The first frame is fast. A perf soak runs in CI on three OSes.
- **The spike's only measurement:** Intel Arc, 1080p, headless: High 81.9 fps (p95 14.3 ms), Low 146.6 fps (p95 7.2 ms). That is one GPU. A low-end proof is still owed (decision D3).

### 6.1 In-app sampler

`frameSampler.ts` is pure, with no WebGL:
- a ring buffer of the last 600 counted frame gaps;
- p50, p95, p99 and worst, by nearest rank (as `e2e/world-view.spec.ts` does);
- per-tier counts of frames and drops.

The renderer feeds it each drawn frame's rAF gap. `drawnCounts().perf` exposes `{ tier, auto, p50, p95, p99, worst, frames, drops, firstFrameMs, resizeWorstMs }`. With the probe flag on, a test hook `__worldPerf.begin()/end()` gives the e2e harness a window, the same API as the spike's `__lt.perfBegin/perfEnd`. Settings ▸ Lumopolis ▸ "Show frame rate" puts a small readout in the pane corner (`88 fps · 11.4 ms · high`). It is off by default. `resizeWorstMs` is a resize's own work before the next frame. Once the view has drawn, the drawing buffer is not refitted on every resize: the canvas stretches the buffer it has and the buffer is fitted when the size has held for 150 ms (`BUFFER_SETTLE_MS`), because a fit waits on the GPU's pending frames, 250 ms and more in software (PENDING SIGN-OFF, plan Task 5 deviation).

### 6.2 CI perf soak

`e2e/world-perf.spec.ts` runs scripted 10 s orbits at 1920x1080, three on the Termpolis repo fixture and three on the 168-file generated world, on ubuntu-24.04, windows-latest and macos-latest. Each run writes `test-results/world-perf/<os>-<fixture>-<tier>.json`, which the soak uploads.

CI runners have no real GPU: Linux runs SwiftShader, Windows usually WARP, and macOS a paravirtual GPU. So the **blocking** assertions test behaviour, and have wide margins:
- **Auto-drop works on real slow frames.** Force High in software at 1080p. The governor must reach Flat within 8 s, through Low, with no rise during the run. The spec forces it with `window.__worldStartTier = 'high'` (under the worldProbe test flag only; an Auto map in software otherwise starts at Flat, which it checks first), keeps the map drawing with orbits, and times Flat from the first frame. After Flat it orbits 20 s more, past the 10 s a rise needs, and the last of those orbits is the big world's orbit at Flat (`<os>-big-flat.json`), held to the big world's floor on Linux and Windows. **Deviation:** 8 s is the least the §5.1 rules allow (two windows of 2 s of counted time per step, two steps), and the wall clock runs past the counted time in software (frames held back to the software pace are not counted), so no run meets it. The CI runners reach Low at 4.8-5.8 s and Flat at 9.5-12.0 s (soaks 45763264132, 45763270474, 45763276618). The bound is per system, the worst seen x 1.3 as the other bounds: Linux 14.6 s (worst 11.2 s), Windows 13.1 s (worst 10.1 s); macOS is logged, not asserted (worst 12.0 s). The tiers seen must still be High, Low, Flat in that order, with no rise.
- **The other measures hold the Quality at High** (Task 3): the first frames and the counted orbits of both worlds are taken with the profile's Quality set to High, the tier their bounds below were measured at, so the tier never changes while one is taken (the orbit test checks it). world-responsive and world-visual hold it at High too, for their pixel checks: at Flat the background is drawn as it is, not tone mapped as the composer draws it, and less of the canvas is lit without the bloom. In Auto they would be drawn at Flat in software, where the first-frame guards, set from High's numbers, would be held against frames they were not measured on (re-measuring them at Flat is 16 launches per system, as in Task 2). **Deviation:** the floors stay the ones measured at High; at Flat only the big world's orbit is measured (the governor's run), and it is held to the High floor, which bounds it from above.
- **Software floor.** At Flat in software, the 1080p interaction frames (the orbit) have a p95 at or under the floor written in this spec. Each world gets one warm-up orbit first, not counted (it draws the parts for the first time and was the slowest orbit in 7 of 8 Termpolis copies on Linux), then three counted orbits; the gate takes their median p95, so one slow orbit on a shared runner does not fail it. Task 2 measured the floor per system and per world as the **worst** counted-orbit p95 seen over every soak copy on that system's runner, × 1.3, rounded up to 10 ms (the plan's 1.5 × median left an 11-12% margin on the worst copies, which flakes on shared runners): `SOFTWARE_FLOOR_P95_MS = { linux: { termpolis: 1100, big: 610 }, windows: { termpolis: 510, big: 300 } }` (Linux's raised from 810 / 440 in Task 3, below). The median orbit is also held to the runner's own speed: its p95 / the `glMs` timed before the warm-up stays under `ORBIT_PER_GL` (below), so an app that got slower on a fast runner fails although the floor in ms sits over the slowest runner seen. Asserted on Linux and Windows. On macOS the numbers are written and uploaded but not asserted: a Mac draws Lumopolis in software only in a VM or with its GPU blocklisted, and the macOS runner (SwiftShader's LLVM backend) swings 2-5× from one runner to the next on one commit (the big world's median orbit 100-504 ms), so a bound there tracks runners, not the app.
- **First frame.** The product target is `firstFrameMs` ≤ 3 s in software and ≤ 400 ms on the reference iGPU (§5.2), which Task 20 times on real hardware (`npm run perf:world`). CI cannot time that target: a GPU-less runner pays a cold cost for drawing in software (the GPU process's first raster task and the compositor holding swaps, as FLAKES found, and SwiftShader compiling shaders) that swings from 0.5 s to 5.7 s on macOS on one commit. So CI's guard is a ratio: the spec opens a small warm-up world first in the same launch, and each world's first frame must be at most **2.7 ×** the warm-up's own first frame, and under the 15 s the software watchdog waits before it drops the map to 2D (`FIRST_FRAME_MS_SW`). On one runner the two move together, so a slower runner moves the reference with it; the ratio grows when a world's first frame costs the app more. The ratio cannot see a cost that every first frame pays alike, so two more guards hold the first frames once both worlds are drawn, in software on Linux and Windows: each world's first frame stays under a time per system (`FIRST_FRAME_SW_MS`), and the first frames, measured in the runner's own speed, stay under `FIRST_FRAME_PER_GL` (the bounds below). On a GPU the CI bound is 1000 ms.
- **No blank map**, as in §5.3.

**Baseline (Task 2, 2026-11-25, commit 17cea296).** The orbit at 1920x1080, in software at the **High** tier: the renderer had no Flat tier yet (Task 3 adds it), so the floor is measured at High and bounds Flat from above until Task 3 re-measures it. Each row is the median over its copies; the p95 range is the lowest and highest copy.

| OS (soak run ids) | Renderer (`UNMASKED_RENDERER_WEBGL`) | World | Copies | p50 ms | p95 ms | p95 range ms | Frames in 10 s | Draw calls | Triangles | First frame ms (max) |
|---|---|---|---|---|---|---|---|---|---|---|
| ubuntu-24.04 (45562373003, 45562384134, 45562403486) | ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | Termpolis | 9 | 325.6 | 456.9 | 383.2-533.2 | 30 | 727 | 564,110 | 338 (384) |
| ubuntu-24.04 | same | big (168 files) | 9 | 178.2 | 262.1 | 229.5-288.7 | 56 | 110 | 53,654 | 1086 (1160) |
| windows-latest (45562415525) | ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver) | Termpolis | 3 | 291.8 | 318.4 | 236.5-321.9 | 38 | 728 | 566,822 | 406 (444) |
| windows-latest | same | big | 3 | 180.7 | 202.1 | 157.2-209.9 | 65 | 110 | 53,654 | 577 (687) |
| macos-latest (45562426781) | ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader driver) | Termpolis | 3 | 337.0 | 483.3 | 227.0-859.1 | 26 | 728 | 566,822 | 1328 (1546) |
| macos-latest | same | big | 3 | 104.6 | 226.5 | 110.8-257.5 | 88 | 110 | 53,654 | 2160 (2334) |

**Bounds (Task 2).** These are CI regression guards for GPU-less runners, kept apart from the targets above (60 fps; p95 ≤ 16.7 ms in High at 1080p on integrated graphics; Low at 60 fps on a weak GPU; first frame ≤ 400 ms on the iGPU and ≤ 3 s in software), which Task 20 measures on real machines. Samples: the baseline above; a proof soak at 7c9a4cfd (ubuntu 45564108979, windows 45564119886, macOS 45564129694), one orbit per copy; soaks at 42a57997 (45567026241, 45567049201, 45567067499), c81e0a7f (45568337544, 45568353314, 45568367623), a52b5f93 (45645879095, 45645901859, 45645931887) and a287b581 (45646550636, 45646568734, 45646589568), three orbits per copy.

| System | Termpolis worst p95 → floor | big worst p95 → floor | Worst first frame / warm-up |
|---|---|---|---|
| ubuntu-24.04 | 618.4 (counted orbit, 45646550636) → **810 ms**; 603.6 single orbit before; Task 3: 845.5 (45765629026) → **1100 ms** | 332.5 (45567026241) → **440 ms**; Task 3: 462.2 (45763264132) → **610 ms** | 2.04 (Termpolis, 45731354296) |
| windows-latest | 389.7 (single orbit, baseline) → **510 ms**; 328.8 counted | 225.3 (45568353314) → **300 ms** | 1.53 (big, 45646568734) |
| macos-latest | not asserted (183-1788 per orbit) | not asserted (100-582) | 1.25 |

**Deviation:** the macOS software floor and the macOS first-frame time and runner bounds are reported, not asserted: a Mac draws Lumopolis in software only in a VM or with its GPU blocklisted, and the macOS runner swings 2-5× from one runner to the next on one commit.

- Each floor is the worst p95 × 1.3, rounded up to 10 ms. A counted orbit is any orbit but a copy's first, which is what the warm-up orbit now draws; single-orbit copies (before 42a57997) are kept in the worst too, which is why Windows' Termpolis floor stays at 510. The worst median of counted orbits is 618.4 / 331.5 ms on Linux and 328.8 / 212.3 on Windows (Termpolis / big): every floor is at least 1.31 × it.
- **Linux's floor, raised in Task 3 (a slower runner):** in the look-a2 soaks 45763264132 and 45765629026, two Linux copies ran on a runner whose `glMs` was 103-111 ms, where every Linux runner before ran 62-79 ms. Their median orbits ran 705-846 ms (Termpolis) and 420-462 ms (big), over 810 / 440, at the same draw calls and triangles (688 and 535,730; 110 and 53,654) as the copies on the faster runners, which ran 394-422 / 243-272 ms, as in Task 2. Against the runner (below) they ran 6.34-8.01 / 3.78-4.48 × `glMs`, against 4.63-6.39 / 2.69-4.17 on every other Linux launch, so SwiftShader on that runner is slower than its `glMs` alone says, by up to a quarter. The app did not get slower: on the faster Linux runners Task 3's orbits ran as Task 2's, and on Windows, where Task 2 and Task 3 both ran on runners of `glMs` 104-114 ms, Task 3's Termpolis orbits ran 3.02-3.31 × against Task 2's 3.17. So the floor is the new worst × 1.3, 1100 / 610 ms. Windows' worst is still 344.4 / 209.7 ms, under 510 / 300.
- **The orbit against the runner (`ORBIT_PER_GL`):** the median orbit's p95 / `glMs` (runnerSpeed() before the warm-up, the unit of `FIRST_FRAME_PER_GL`), the worst seen × 1.3, rounded up to 0.1. Linux: Termpolis 4.63-8.01 → **10.5**, big 2.69-4.48 → **5.9** (soaks 45740645423, 45747049554, 45763264132, 45765629026, 45770181769; 17 and 15 launches). Windows: Termpolis 2.63-3.31 → **4.4**, big 1.47-1.94 → **2.6** (45747055496, 45763270474, 45765632881, 45770194385; 10 each). Twice the work on every frame doubles it: over the bound on every Windows launch seen; on Linux, where the orbit swings 1.7× against `glMs` from one runner to the next, on 14 of 17 Termpolis and 14 of 15 big launches. A staged 2× (every frame drawn twice; soaks 45770321841 and 45770335059, then 45798103299 and 45798109918 with the Termpolis bounds opened so the big world's check runs) failed it on every Windows run in both worlds (Termpolis 5.17-6.13 × against 4.4, big 3.05-3.66 × against 2.6), and on Linux on 5 of 7 Termpolis runs (9.59-16.64 × against 10.5) and 2 of 3 big ones (4.97-6.77 × against 5.9). **Known limit:** on Linux the guard sees most 2× regressions, not every one, because SwiftShader's orbit there is not timed by `glMs` closely enough; the orbit is measured on real machines in Task 20. macOS is reported only (0.54-2.23).
- The floors are per world: the Termpolis world draws 727 draw calls and about 564K triangles, the big world 110 and about 54K, so one floor for both would sit under the Termpolis orbit's own spread.
- They are per system: every runner draws on SwiftShader, because the e2e launch forces `--use-angle=swiftshader` (so Windows is not on WARP here), but macOS uses the LLVM backend, not Subzero.
- The first-frame ratio: the worst of 52 first frames (the a287b581 soaks and eight 2-copy soaks after them, up to 45731354296 and 45731375685) is 2.04 × the warm-up's (Linux, the Termpolis world, a copy whose warm-up drew in 779 ms against 1.0-1.3 s on the others); × 1.3 is 2.65, and the bound is **2.7**. Linux's Termpolis ratio alone spans 0.97-2.04. Timed alone, the first frame ran 0.4-1.6 s on Linux without a warm-up open and 1.1-2.4 s after one, and 2.2-4.6 s on macOS after one (0.5-5.7 s cold): a time bound alone would have to be re-raised for each slower runner, and could not see a 2× first frame (Linux's worlds ran more than 2× apart from one runner to the next).
- The first-frame time (`FIRST_FRAME_SW_MS`): each world's first frame in software, per system, at most the worst seen × 1.3 rounded up to 10 ms, and no more than the 3 s target where that is less. **Windows 1320 ms** (worst 1010 ms, the Termpolis world, 45740654778). **Linux 3140 ms** (worst 2411 ms, the Termpolis world, 45646550636). **CI-runner deviation:** Linux's bound is over the 3 s software target, because the Linux runner's SwiftShader (Subzero, two shared vCPUs) is slower than the software the target is for, and a 3 s bound fails runs the app did nothing to slow (the Linux worlds ran 1.0-2.4 s in the soaks 45646550636, 45651837832, 45728023782, 45731354296, 45733783131, 45740645423 and 45743471773). The 3 s target stands; Task 20's software run on real hardware is what times it. macOS is reported only (worst 4994 ms, 45733807004).
- The runner's speed (`FIRST_FRAME_PER_GL`): before the warm-up, the spec times the runner on a fixed job that runs no app code, `glMs` (compile, link and draw 6 shader programs never seen before in a fresh WebGL context, and read a pixel back: the median of 3). Two measures, per system, each the worst of 16 launches on one commit (5c97a9c1) × 1.3, rounded up to 0.1: the warm-up's first frame / `glMs`, and the median of the three first frames (the warm-up and both worlds) / `glMs`. **Linux** (45740645423, 45743471773): warm-up 13.1-22.1 → **28.8**, median 15.2-20.2 → **26.3**. **Windows** (45740654778, 45743478746): warm-up 8.9-11.8 → **15.4**, median 5.0-9.6 → **12.6**. A 2× first frame on every world doubles both: on Linux the median catches it (2 × 15.2 = 30.4), on Windows the warm-up does (2 × 8.9 = 17.8), where one launch's Termpolis world at 1010 ms spread the median 1.9×. Against the runner's JS time (a fixed allocate, sort and hash job) or the sum of both, the median spread 1.9-2.0× on Windows too, and the warm-up alone spread 1.7× on Linux, so each system checks both measures. A staged 2× (the e2e harness's `window.__worldFirstFrameSlowdown`, under the worldProbe test flag only) fails on Linux and Windows (proof soaks in the look-a1 report). macOS is reported only (3 launches, 45740663763: warm-up 8.4-12.4, median 5.2-12.4). A regression on the big worlds alone, one that leaves the warm-up's first frame as it was, is caught only when it crosses the time (`FIRST_FRAME_SW_MS`) or the ratio (2.7 ×); Task 20's run 4 (David's laptop drawing in SwiftShader) is the backstop. Before any first-frame bound is loosened, the staged 2× is run again: the Windows warm-up catch has a margin of only 1.16 × (2 × 8.9 = 17.8 against 15.4).
- **First frames since 2026-12-26 (replaces the ratio on Linux and Windows, and the `FIRST_FRAME_PER_GL` bounds above).** In software the city is now built between frames, a few programs at a time. The warm-up's first frame fell from 231-2740 ms to 100-974 ms on Linux while the Termpolis world's did not grow (62-1212 ms), so the ratio measured a quick warm-up, not a slow world (6.18 × on code that passed). It is held on macOS only, over its 2 s floor. Linux and Windows hold the warm-up, the median **and each world** to `glMs`, the worst × 1.3 of 24 Linux and 17 Windows launches (52976182664, 52976185960 and the runs of the five days before). **Linux:** warm-up **11.4**, median **11.5**, Termpolis **14.1**, big **11.9**. **Windows:** **10.2**, **8.0**, **8.0**, **7.8**. Of the 17 launches per system that drew all three, a 2 × first frame on every world is over a bound in 13 on Linux and 9 on Windows, a 3 × one in 16 and 13: one run can miss a 2 ×.
- High in software draws the Termpolis world at about 3 fps and the big world at about 5.5 fps: what the governor's drop to Flat (Task 3) is for.

Absolute fps on CI hardware is **reported, not asserted**. Real-GPU proof comes from a hardware run (`npm run perf:world`: Playwright on the built app with the GPU on). The JSON is committed under `docs/perf/lumopolis/`. Three runs are needed: David's laptop (Intel Arc), david-linux (a linked machine), and the low-end device in D3. The 3 s software first-frame target needs a software run as well, on real hardware with the GPU off (the e2e launch's `--use-angle=swiftshader`, so the map draws in software as a GPU-less machine would): at least one, on David's laptop. A GPU run cannot time it.

## 7. Accessibility

- **Reduced motion** (`prefers-reduced-motion` or the app setting):
  - the arrival, the scan lines, the sweep, the disc arcs, dust drift, the plate waves, the ring rotation, the selection pulse and the pulse-head travel all freeze at their resting state;
  - the camera flights stay instant, as today;
  - `drawn().visual` proves the freeze (the existing #45 test, extended).
- **Photosensitivity:** no flicker, and nothing flashes faster than 3 Hz. The spike's slab flicker is dropped. The selection pulse is 0.5 Hz at 4% scale.
- **Contrast:**
  - label text is 4.5:1 or better against the background and against the brightest lit slab behind it (text halo, §3.6);
  - the focus ring and the selection mark are 3:1 or better against both;
  - checked by `contrast.test.ts` on the palette tokens of all three palettes.
- **Not by colour alone:**
  - selection uses a column and rings;
  - verified uses a rotating ring;
  - a gap uses amber edges and its card status;
  - guesses use dashes;
  - cargo uses shape plus colour.
  The cyan-versus-green confusion for deuteranopes is covered because the ring is a shape.
- **Keyboard:** unchanged. The canvas's `aria-description` (`CANVAS_DESCRIPTION`) still points to the 2D map, the keyboard route through the parts. The 2D map takes the Holotable palette and keeps its keyboard focus order. The focus ring is `attention` amber, 2px.
- **Forced colours** (Windows High Contrast): the chrome falls back to system colours, and the 3D canvas keeps its own colours. The 2D map is the accessible route.

## 8. Fallbacks and export parity

- **Ladder:** High, then Low, then Flat, then the 2D map.
  - The 2D map appears: with no WebGL (`hasWebGL()` false); after a second context loss; or when the first-frame watchdog fails at Flat.
  - `forgetWebGL()` runs on every loss, and the per-page cache of the probe is kept.
- **Export:** `vite.world.config.ts` builds the same engine, so the exported page draws the same look with the same governor, watchdog and ladder.
  - `dist-world/world-viewer.js` (ESM), `world-validate.js` and `world-export.js` (IIFE) stay one chunk each.
  - `checkWorldExportBundle.cjs` and `checkWorldStandalone.cjs` gain checks: the Holotable shader marker (`HOLO_SLAB`) is present, there are no `http(s)://` font or asset URLs, and there is no dynamic `import(`.
  - The export page's `body` and `showMessage` panel take the palette's background and ink.
  - `world-export.spec.ts` asserts the exported page paints a non-blank canvas in the Holotable background. It also asserts that with WebGL disabled the page shows the 2D map in the same palette.

## 9. Data fixes

The look test drew the Termpolis repo honestly, and that showed four compiler bugs. They ship with WP-LOOK because the new look makes each one obvious.

1. **`.superpowers` became a district.** Top-level dot-folders are tooling (`.superpowers`, `.claude`, `.github`, `.husky`, `.vscode`, `.idea` and the like). They are left out of the world's districts and buildings. Their files are not parts, and their imports are not conduits. This applies to the world compiler only (`src/main/world`), not to the repo file list or to memory ingest.
2. **Test-fixture hosts became outside orbs** (`relay.test`, `t.example.com`, `h.io`). An `http-out` host becomes an orb only if at least one of its boundaries is in a non-test file (`TEST_FILE`, or under `tests/`, `test/`, `e2e/`, `__tests__/` or `fixtures/`). Reserved names never become orbs: the `.test`, `.example`, `.invalid` and `.localhost` TLDs, and `example.com`, `example.net` and `example.org` with their subdomains (RFC 2606 and RFC 6761).
3. **A 32-file "other" floor.** `fallbackFloors` put every member past the 11th into one floor called `other`. Now:
   - members are grouped by sub-folder, then by shared file-stem prefix;
   - the smallest adjacent groups are merged until there are at most 12 floors;
   - each floor is named after its group (`memory/`, `rerank*`);
   - no floor is called `other`;
   - no floor holds more than `ceil(n / 12) * 2` files when the folder structure allows it.
4. **A "TCP" tag on ptyHost.** `parentPort.postMessage(` and `MessageChannel` are message ports, not TCP. `KIND_WORD.port` becomes `Message port`, with the glossary line "Messages passed over a channel between two parts of the app". An older world's `TCP` tech word on a port boundary is renamed when it loads.

## 10. Decisions that are David's

- **D1: selection colour.** In the spike the selection is amber. The grammar (§5.1, decided) uses amber edges for "built but no tests". Options:
  - (a) Keep the amber selection and accept that two meanings share one hue, told apart by shape.
  - (b) **Recommended:** the selection is ice-white (`#eafaff` core, cyan rim), and amber means "needs attention" only (gaps, hot links, the pulse head).
- **D2: Neon.**
  - (a) **Recommended:** Holotable replaces Neon as the default theme. Blueprint and Glass stay as palettes on the Holotable materials, and a saved `neon` choice maps to `holotable`.
  - (b) Keep Neon as a fourth palette.
- **D3: the low-end proof device.** Which machine counts as "a weak GPU" for the Low ≥ 60 fps release bar? For example, an Intel UHD 620 class laptop, or david-linux if its GPU is weak. Without one, the bar can only be shown on the software floor and on the Arc laptop.

Everything else in this doc is a builder's call, recorded here so a reviewer can override it.

## 11. Risks

| Risk | Mitigation |
|---|---|
| The selected-tower white-out breaks the 0.5% white budget | per-material clamp, stack-scaled fill, column alpha cap (§3.3); the threshold is never raised |
| Only one GPU measured | a hardware perf run on three machines before the go/no-go (D3) |
| `threeRenderer.ts` (3236 lines) grows into a bigger knot | all new logic lives in new pure modules (`frameSampler`, `qualityGovernor`, `lineShotCache`) and in the look's sections of `themes.ts` (palette, marks, shaders; first `holoPalette`, `holoMarks`, `holoShaders`, merged by ruling LB-1); `threeRenderer` only wires them |
| Shader compile differs by backend (ANGLE D3D11, Metal, SwiftShader) | `world-engine` e2e asserts `drawn().shaderErrors === 0` on all three OSes; `renderer.debug.checkShaderErrors` and an `onShaderError` counter run in test mode |
| The CI perf numbers are noisy | blocking checks test behaviour only, with wide margins; absolute fps is reported |
| The governor flaps between tiers | two-window drop, 10 s rise, one rise per session, lockout after two drops; unit-tested on recorded gap traces |
| Merging conduits changes picking or line labels | picking stays on the CPU curves; the ribbons only draw; the `world-visual` line-card tests stay as they are |
| Label widths differ by OS with system fonts | placement already measures real DOM boxes; the no-overlap tests run on all three OSes |
| The arrival animation races the e2e checks | objects stand at their final positions from frame one; `drawn().arrival` is waited on where it matters; a click ends it |
| Export bundle size and chunk splitting | shaders are strings in one module; the bundle checks fail on a second chunk |
| Timing: go/no-go on 12-15, release 2027-01-01 | work packages are ordered so a cut after WP-LOOK-C still ships a complete, honest look |
