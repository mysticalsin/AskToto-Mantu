#!/usr/bin/env bash
# Push the same refspecs to GitHub AND Forgejo in one command.
#
# The Forgejo push-mirror force-syncs GitHub and deletes any ref Forgejo does
# not hold, so a ref pushed to only one remote is a ref scheduled for deletion.
# Requires github=github.com/mysticalsin and origin=tony on METIS_FORGEJO_HOST.
# Usage: METIS_FORGEJO_HOST=<trusted host> bash scripts/push-both.sh <refspec> [...]
set -u
[ $# -ge 1 ] || { echo "usage: bash scripts/push-both.sh <refspec> [...]" >&2; exit 2; }

preflight_error() {
  echo "preflight: $*; no refs were pushed" >&2
  exit 2
}

# Use Git's effective push URLs so pushurl and url.* rewrites cannot silently
# redirect a correctly named remote. A multi-URL remote is not safe here.
single_push_url() {
  local remote="$1" urls
  urls=$(git remote get-url --push --all "$remote" 2>/dev/null) ||
    preflight_error "missing or unreadable $remote remote"
  [ -n "$urls" ] && [[ "$urls" != *$'\n'* ]] ||
    preflight_error "$remote must have exactly one push URL"
  printf '%s' "$urls"
}

# Accept the standard HTTPS and Git SSH URL forms, but never local paths,
# embedded credentials, query strings, or ambiguous host/path components.
parse_url() {
  local url="$1"
  if [[ "$url" =~ ^https://([^/]+)/(.+)$ ]] ||
     [[ "$url" =~ ^ssh://git@([^/]+)/(.+)$ ]] ||
     [[ "$url" =~ ^git@([^:]+):(.+)$ ]]; then
    url_host="${BASH_REMATCH[1]}"
    url_path="${BASH_REMATCH[2]}"
  else
    return 1
  fi
  [[ "$url_host" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*(:[0-9]+)?$ ]] || return 1
  [[ "${url_host%%:*}" != *'.' && "${url_host%%:*}" != *'..'* ]] || return 1
  [[ "$url_path" != *[[:space:]\?#]* ]] || return 1
  url_host=$(printf '%s' "$url_host" | tr '[:upper:]' '[:lower:]')
  url_path="${url_path%.git}"
}

[[ "${METIS_FORGEJO_HOST:-}" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*(:[0-9]+)?$ ]] ||
  preflight_error "set METIS_FORGEJO_HOST to the trusted Forgejo host only (no scheme or path)"
trusted_host=$(printf '%s' "$METIS_FORGEJO_HOST" | tr '[:upper:]' '[:lower:]')
[[ "${trusted_host%%:*}" != *'.' && "${trusted_host%%:*}" != *'..'* ]] ||
  preflight_error "METIS_FORGEJO_HOST must be a canonical host name"
[ "${trusted_host%%:*}" != github.com ] || preflight_error "Forgejo host cannot be github.com"

github_url=$(single_push_url github) || exit 2
origin_url=$(single_push_url origin) || exit 2
parse_url "$github_url" || preflight_error "github push URL has an unsupported or unsafe form"
github_host="$url_host"
github_path="$url_path"
[ "$github_host" = github.com ] || preflight_error "github remote is not GitHub"
case "$github_path" in
  mysticalsin/AskToto-Mantu|mysticalsin/Metis-Releases) repo="${github_path#*/}" ;;
  *) preflight_error "github remote is not an expected Métis release repository" ;;
esac

parse_url "$origin_url" || preflight_error "origin push URL has an unsupported or unsafe form"
[ "$url_host" = "$trusted_host" ] || preflight_error "origin remote is not the configured Forgejo host"
[ "$url_path" = "tony/$repo" ] || preflight_error "origin remote is not the matching Forgejo repository"
[ "$github_host/$github_path" != "$url_host/$url_path" ] ||
  preflight_error "github and origin resolve to the same destination"

ok=0
fail=0
for remote in github origin; do
  if git push "$remote" "$@"; then
    echo "OK   $remote: $*"
    ok=$((ok + 1))
  else
    echo "FAIL $remote: $*" >&2
    fail=$((fail + 1))
  fi
done
if [ "$fail" -ne 0 ]; then
  if [ "$ok" -ne 0 ]; then
    echo "PARTIAL push: $ok/$((ok + fail)) remotes succeeded; reconcile the failed remote before mirror sync" >&2
  else
    echo "FAILED push: neither remote accepted the refs" >&2
  fi
  exit 1
fi
