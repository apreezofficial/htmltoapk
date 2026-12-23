#!/usr/bin/env bash
# Builds one safe and one blocked project through a running converter.
# Accepts the proxy's self-signed certificate, so use it for localhost tests only.
set -euo pipefail
base="${1:-https://localhost}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

field() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s)[process.argv[1]]??""))' "$1"; }
convert() {
  id="$(curl -ksf -X POST -H 'X-Html2apk: 1' --data-binary "@$1" "$base/api/builds?filename=$(basename "$1")" | field id)"
  for _ in $(seq 1 180); do
    job="$(curl -ksf "$base/api/builds/$id")"
    [ "$(field status <<<"$job")" != building ] && return 0
    sleep 5
  done
  echo "Build did not finish"; return 1
}

for _ in $(seq 1 30); do curl -ksf "$base/" >/dev/null && break; sleep 2; done

cp examples/vanilla/index.html "$work/safe.html"
convert "$work/safe.html"
[ "$(field status <<<"$job")" = done ] || { echo "$job"; exit 1; }
curl -ksf -o "$work/app.apk" "$base/api/builds/$id/apk"
[ -s "$work/app.apk" ]

cp security/fixtures/credential-exfil/index.html "$work/blocked.html"
convert "$work/blocked.html"
[ "$(field status <<<"$job")" = blocked ] || { echo "$job"; exit 1; }
echo "Smoke test passed."
