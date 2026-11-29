# ASR accuracy bench

The Grok end-to-end swarm scores the packaged QA app's speech engine with the
committed corpus. The command calls the same Parakeet host the live feed and
the careful pass use. It does not launch the QA app. Set `ASKTOTO_ASR_MODEL_DIR`
to that app's Parakeet pack (encoder, decoder, joiner, and tokens) when the
checkout has no bundled weights. The run writes `asr-bench-report.json` and
`asr-bench-report.md` in `--out`. Attach both files to the swarm result.

```bash
ASKTOTO_ASR_MODEL_DIR="<qa parakeet pack>" \
  node scripts/asr-bench/run.mjs \
  --corpus test-fixtures/asr-bench --out "$RUN_DIR"
```

Run that through `isolate.sh` with an explicit `cd` into this checkout.
The printed A/A spread is the band a later accuracy change has to beat.
