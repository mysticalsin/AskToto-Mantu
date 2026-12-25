#!/usr/bin/env bash
# M2-0525 — decides whether the macOS-only Native (mac-helper) job must run.
# The public repository has few concurrent macOS runners, so TypeScript/docs/Windows-only changes
# must not queue a macOS runner for `native/mac-helper/Tests/run-helper-tests.sh`.
#
# Prints `native=true|false` and appends it to $GITHUB_OUTPUT.
# - Protected branches (`main`, `master`, `m2/integration`, `release/*`), tags, and `workflow_dispatch`
#   always emit `native=true`.
# - `pull_request` diffs against `GITHUB_PR_BASE_SHA` (or merge-base with `origin/${GITHUB_BASE_REF:-main}`).
# - Feature-branch `push` diffs against merge-base with `origin/main` (fallback `origin/master`,
#   then `origin/m2/integration`).
# - Any doubt (missing base commit, git error) fails open and emits `native=true`.
set -euo pipefail

# Everything `Native (mac-helper)` (`bash native/mac-helper/Tests/run-helper-tests.sh`) reads or
# depends on. A file that job newly reads must be added here.
NATIVE_SURFACE=(
  native/mac-helper/
  .github/workflows/build.yml
  scripts/ci/native-changes.sh
)

emit() {
  echo "native=$1"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "native=$1" >> "$GITHUB_OUTPUT"; fi
  exit 0
}

resolve_base_for_push() {
  local ref
  for ref in refs/remotes/origin/main refs/remotes/origin/master refs/remotes/origin/m2/integration; do
    if base="$(git merge-base HEAD "$ref" 2>/dev/null)" && [ -n "$base" ]; then
      printf '%s\n' "$base"
      return 0
    fi
  done
  return 1
}

resolve_base_for_pr() {
  if [ -n "${GITHUB_PR_BASE_SHA:-}" ] && git cat-file -e "${GITHUB_PR_BASE_SHA}^{commit}" 2>/dev/null; then
    if base="$(git merge-base HEAD "$GITHUB_PR_BASE_SHA" 2>/dev/null)" && [ -n "$base" ]; then
      printf '%s\n' "$base"
      return 0
    fi
  fi
  local target="${GITHUB_BASE_REF:-main}"
  if base="$(git merge-base HEAD "refs/remotes/origin/${target}" 2>/dev/null)" && [ -n "$base" ]; then
    printf '%s\n' "$base"
    return 0
  fi
  resolve_base_for_push
}

case "${GITHUB_EVENT_NAME:-}" in
  pull_request)
    base="$(resolve_base_for_pr)" || emit true
    ;;
  push)
    case "${GITHUB_REF:-}" in
      refs/heads/main | refs/heads/master | refs/heads/m2/integration | refs/heads/release/*) emit true ;;
      refs/heads/*)
        base="$(resolve_base_for_push)" || emit true
        ;;
      *) emit true ;;
    esac
    ;;
  *)
    emit true
    ;;
esac

changed="$(git diff --name-only "$base" HEAD -- "${NATIVE_SURFACE[@]}")" || emit true
if [ -n "$changed" ]; then emit true; fi
emit false
