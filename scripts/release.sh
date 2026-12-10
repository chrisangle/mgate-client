#!/bin/sh
# Release = an annotated tag on a commit that CONTAINS dist/ (consumers install by git tag; no prepare/postinstall runs on their side).
# Usage: scripts/release.sh vX.Y.Z      (package.json "version" must be X.Y.Z; the tag is created LOCALLY; push it with: git push origin vX.Y.Z)
set -eu
V="${1:-}"
case "$V" in v[0-9]*.[0-9]*.[0-9]*) ;; *) echo "usage: scripts/release.sh vX.Y.Z" >&2; exit 1 ;; esac
[ -z "$(git status --porcelain)" ] || { echo "working tree is not clean" >&2; exit 1; }
[ "$(node -p "require('./package.json').version")" = "${V#v}" ] || { echo "package.json version is not ${V#v}" >&2; exit 1; }
git rev-parse -q --verify "refs/tags/$V" >/dev/null && { echo "tag $V already exists" >&2; exit 1; }
BR="$(git rev-parse --abbrev-ref HEAD)"
pnpm run check
pnpm run build
git checkout -q --detach
git add -f dist
git commit -q -m "release $V (adds dist/)"
git tag -a "$V" -m "mgate-client $V"
git checkout -q "$BR"
pnpm run build >/dev/null   # dist is not tracked on main: rebuild it for local use (git checkout removed it)
echo "created tag $V (commit $(git rev-parse --short "$V")). Push it with: git push origin $V"
