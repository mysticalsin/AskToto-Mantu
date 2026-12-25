#!/usr/bin/env bash
# Merges sharded Vitest JSON reports for a single OS leg, runs the authoritative MQA-252
# skip baseline check for that OS platform, and emits the bounded root-report diagnostic.
set -uo pipefail
shopt -s nullglob

: "${MATRIX_OS:?MATRIX_OS is required}"
: "${PLATFORM:?PLATFORM is required}"
: "${EXPECTED_SHARDS:?EXPECTED_SHARDS is required}"
: "${PIPELINE_OUTCOME:?PIPELINE_OUTCOME is required}"
: "${GITHUB_RUN_ID:?GITHUB_RUN_ID is required}"
: "${GITHUB_RUN_ATTEMPT:?GITHUB_RUN_ATTEMPT is required}"

overall_fail=0
merged="${RUNNER_TEMP}/metis-ci-root-report-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}-${MATRIX_OS}.json"

echo "=== Merging ${MATRIX_OS} (${EXPECTED_SHARDS} shards, run ${GITHUB_RUN_ID} attempt <= ${GITHUB_RUN_ATTEMPT}) ==="
if ! node scripts/ci/merge-vitest-reports.mjs \
  --expected "$EXPECTED_SHARDS" \
  --workspace "$GITHUB_WORKSPACE" \
  --out "$merged" \
  --shard-dir "${RUNNER_TEMP}/shard-reports" \
  --run-id "$GITHUB_RUN_ID" \
  --max-attempt "$GITHUB_RUN_ATTEMPT" \
  --os "$MATRIX_OS"; then
  overall_fail=1
fi

audit_outcome="skipped"
if [ -f "$merged" ]; then
  if node scripts/check-skipped-tests.mjs --platform="$PLATFORM" "$merged"; then
    audit_outcome="success"
  else
    audit_outcome="failure"
    overall_fail=1
  fi
else
  audit_outcome="failure"
fi

METIS_CI_ROOT_REPORT="$merged" \
METIS_CI_MATRIX_OS="$MATRIX_OS" \
METIS_CI_PIPELINE_OUTCOME="$PIPELINE_OUTCOME" \
METIS_CI_AUDIT_OUTCOME="$audit_outcome" \
  node scripts/ci/root-report-diagnostic.mjs || overall_fail=1

if [ "$PIPELINE_OUTCOME" != "success" ]; then
  echo "::error::${MATRIX_OS} shard matrix ended with result=${PIPELINE_OUTCOME}"
  overall_fail=1
fi

exit "$overall_fail"
