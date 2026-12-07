# ASR golden fixtures

Offline ground-truth clips for Wave 0+ WER / language-pin contracts.

## Layout

```
asr-fixtures/
  manifest.json          # index of clips + expected text + language
  en/numbers.txt         # ground truth (audio optional; synthetic PCM in tests)
  fr/greeting.txt
  mixed/names.txt
```

Real `.wav` assets are optional in CI (large). Contract tests assert:

1. Manifest integrity (every entry has `id`, `lang`, `expected`, `tags`).
2. Language-pin helpers treat these texts as non-English when `lang !== 'en'`.
3. Number/name tokens survive `transcript-filter` / correction pipelines.

To add a clip: drop `id.txt` (+ optional `id.wav` 16 kHz mono), register in `manifest.json`, extend the contract test.

## Measurement

The default suite scores each clip through the production decode seam
(`asr-fixture-wer.contract.test.ts`): the careful-pass window builder, then the Parakeet host that
Listen and the careful pass call, with a stub recognizer. Word error rate uses the manifest text as
the reference. The `.txt` file is not the hypothesis.

A live model stays off unless `ASKTOTO_ASR_EVAL=1` and a model directory is present
(`ASKTOTO_ASR_MODEL_DIR`, or `METIS_PERF_MODEL_DIR`). That skip is declared in
`scripts/check-skipped-tests.mjs`. Ordinary `npm test` does not load the model.
