# ASR accuracy bench

Historical: the bench runner `scripts/asr-bench/run.mjs` was removed from this repository on 2026-12-16. The command below no longer runs.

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

A bench run scores turn diarization when the corpus names at least two voices.
Each voice is embedded from that clip's PCM. When the embedding model is not
loaded, the report says diarization is unavailable and `separatedDer` is empty.
`collapsedDer` is still the error when every system-audio turn keeps the single
label Them: 2/3 on three voices and 1/2 on two. When PCM embeddings are present,
`aaSpread` is the gap between two clustering passes of those embeddings.
