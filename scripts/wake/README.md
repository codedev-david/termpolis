# "Hey Lumo": how the wake-word model was made

The three nets in `resources/models/wake/` are the whole of the wake word. This folder is how `hey_lumo.onnx` was
trained, so it can be made again. None of it runs in the app or in CI; nothing is downloaded at run time.

openWakeWord (Apache-2.0, David Scripka) supplies the front end: `melspectrogram.onnx` and `embedding_model.onnx`,
copied unchanged from its 0.6.0 release. `hey_lumo.onnx` is a small classifier over the last 16 embeddings (about
1.3 s) that we trained on synthetic speech only. No recording of a person was used or kept.

0. Set up beside the scripts: `oww/` holds the two openWakeWord front-end nets, `pkgs/` holds `pip install openwakeword==0.6.0 --no-deps --target pkgs`
   (the same files as `resources/models/wake/`), plus torch, onnxruntime, numpy and scipy on the path.
1. `genall.sh` (needs `gen.py`, a CMU dictionary `cmudict.dict` beside it and Piper voices in `$WAKE_VOICES`) speaks
   "hey lumo" in many voices and ways, plus confusable phrases ("hey look", "lumber", "hey jarvis", ...) and ordinary
   sentences from this repository's docs. Voices: Piper LibriTTS (CC BY 4.0) and the other Piper voices named in `gen.py`.
2. `feats.py` adds room, noise, level and speed variation and turns each 4 s window into embeddings.
3. `train.py` trains the classifier; `export.py` writes the ONNX file.
4. `mine.py` streams minutes of continuous speech through the current model and keeps the windows it got wrong;
   `train.py` is run again with those weighted up. Three rounds were run.
5. `ev.py` scores held-out voices (recall) and long streams (false accepts per hour); `mkfix.py` cuts the test
   recordings in `tests/fixtures/wake/` from held-out clips; `cpu_ortweb.mjs` times the three nets on
   onnxruntime-web, the runtime the app uses.

The numbers are in `.superpowers/release-2.0/jarvis-report-convo.md`. They are measured on synthetic speech: what
real voices and real rooms do needs a real microphone.
