# Wake-word test recordings

Four 16 kHz mono 16-bit WAV files, cut by `scripts/wake/mkfix.py` from held-out synthetic clips (the voices were
never in training): `hey-lumo.wav` (the phrase once, with 1.6 s of room before and 2.4 s after), two recordings of
other speech (`not-hey-lumo-1.wav`, `not-hey-lumo-2.wav`) and `silence.wav`. No recording of a person.
`tests/electron/wakeRealModels.test.ts` runs them through the shipped nets; `e2e/world-wake.spec.ts` plays them as
the fake microphone. If `resources/models/wake/hey_lumo.onnx` is retrained, re-check them (and re-cut with mkfix.py
if a case no longer holds).
