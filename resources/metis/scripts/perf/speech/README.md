# Speech hop measurements

Synthetic audio only. Every command goes through `isolate.sh` with the pinned Node 22.22.3 first on `PATH`.
The harness does not read a user folder, a meeting, or a real brain.

```bash
NODE="/Users/tony/Developer/Metis/_relay/goal-loop/toolchains/node-v22.22.3-darwin-arm64/bin"
ISO="/Users/tony/Developer/Metis/_relay/goal-loop/isolate.sh"
PATH="$NODE:$PATH" "$ISO" bash -c \
  'cd <export>/resources/metis && node scripts/perf/speech/build-fixtures.mjs <abs-out-dir>'
```

`say` and the pinned smoke WAVs are used when they are present. Set `SPEECH_FIXTURES_SKIP_SAY=1` and
`SPEECH_FIXTURES_SKIP_SMOKE=1` only for the unit-test path.

If `resources/asr/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` is missing, fetch the pinned models the same way:
`node scripts/fetch-models.mjs`. The speaker model, when wanted, is `node scripts/fetch-speaker-model.mjs`.

```bash
PATH="$NODE:$PATH" "$ISO" bash -c 'cd <export>/resources/metis && \
  METIS_PERF_MODEL_DIR=<parakeet-dir> \
  METIS_PERF_FIXTURES=<fixture-dir> \
  METIS_PERF_SPEAKER_MODEL=<embedding.onnx> \
  METIS_PERF_OUT=<package>/perf-out/speech-hops.jsonl \
  npx vitest run --root . scripts/perf/speech/hop-harness.perf.test.ts'
```

`METIS_PERF_REPEATS` defaults to 5. Then:

```bash
node scripts/perf/speech/report.mjs <package>/perf-out/speech-hops.jsonl
```

Unit tests for the report math and the fixture manifest do not need a model. Parity transcripts are only in
`parity-*.json` next to the JSONL. `steady-bed` is a 6 s pink bed built in the harness, not a fixture file.
Its `worklet_ms_per_audio_s` is the per-quantum re-check. `turns-2ch` and `noisy-bed` stay the speech rows.
