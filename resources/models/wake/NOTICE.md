# Hey Lumo nets: credits and licences

- `melspectrogram.onnx` and `embedding_model.onnx` come unchanged from openWakeWord 0.6.0
  (https://github.com/dscripka/openWakeWord, David Scripka, Apache License 2.0). The embedding net is
  openWakeWord's conversion of Google's speech-embedding model (Apache License 2.0).
- `hey_lumo.onnx` is a small classifier trained by Termpolis (scripts/wake/) on synthetic speech only, with
  openWakeWord's front end. The speech was made with Piper (https://github.com/rhasspy/piper, MIT) and its
  LibriTTS voices (CC BY 4.0, from the LibriTTS corpus) plus other Piper voices named in scripts/wake/gen.py.
  No recording of a person was used or kept.
- Nothing here is downloaded at run time: the three files ship inside the installer.
