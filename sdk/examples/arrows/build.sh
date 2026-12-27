#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
out="$(realpath -m "$1")"
mkdir -p "$out"
stage="$(mktemp -d)"
trap 'rm -f -- "$stage"/{run,index.html,sps.json}; rmdir "$stage"' EXIT
cc -O2 -std=c17 -Wall -Werror geometry.c -lm -o "$stage/run"
cp sps.json "$stage/sps.json"
{
  cat layout.html
  printf '<script>\n'
  cat v1.js editor.js
  printf '\n</script></body></html>\n'
} > "$stage/index.html"
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -C "$stage" -czf "$out/arrows-1.0.0.tar.gz" index.html run sps.json
