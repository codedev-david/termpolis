# Hand-control test video

`hands.mjpeg` is what the fake camera shows in `e2e/world-everything-freeze.spec.ts`: 210 JPEG frames of 640x480, each
played three times (30 fps, about 21 s, then round again). In order: an empty room, an open hand held and swept
(turns the map), a pointing hand held twice (selects), two open palms moved apart and together (lifts the districts
and puts them back), a fist (pause) and an open hand (go on). No pinch: the map's pan and zoom gestures are not in it.

The hands are MediaPipe's own test photos (`fist.jpg`, `pointing_up.jpg`, `left_hands.jpg`, `right_hands.jpg`;
MediaPipe project, Apache-2.0, see `NOTICE`), cut out and moved over a plain background. The tracker shipped with the
app recognised every gesture above in it. If the hand model or `src/renderer/src/lib/hand/recognizer.ts` changes, the
spec's "gestures were seen" check says whether the video still works.
