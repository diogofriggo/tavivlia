#!/usr/bin/env bash
# Stamps the build time and publishes this directory to GitHub Pages.
set -euo pipefail
message=${1:?Usage: ./publish.sh "What changed"}
cd "$(dirname "$0")"
now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
sed -i "s/^export const built = .*/export const built = \"$now\";/" build.js
sed -i "s/^const cacheName = .*/const cacheName = cachePrefix + \"$now\";/" sw.js
grep -q "$now" build.js && grep -q "$now" sw.js

clone=$(mktemp -d)
trap 'rm -rf "$clone"' EXIT
git clone -q --depth 1 git@github.com:diogofriggo/tavivlia.git "$clone"
rsync -a --delete --exclude .git --exclude .nojekyll ./ "$clone/"
git -C "$clone" add -A
git -C "$clone" commit -qm "$message"
git -C "$clone" push -q
echo "Pushed build $now. GitHub Pages takes about a minute to update."
