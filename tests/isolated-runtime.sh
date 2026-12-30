#!/usr/bin/env bash
# Run from the project root after installing the candidate npm package.
# Outer test container has a private network with loopback only and no installed Codex.
set -euo pipefail
cli="$(realpath "$(command -v "${SPS_CLI:-sps}")")"
pkg="$(dirname "$(dirname "$cli")")"
node="$(realpath "$(command -v node)")"
runtime="$pkg"
if test -d "$pkg/node_modules/specelys-linux-x64"; then
  runtime="$pkg/node_modules/specelys-linux-x64"
fi
test -x "$runtime/vendor/codex/bin/codex-app-server"
test -f "$PWD/tests/runtime.test.mjs"
unshare -Urn bash -ceu '
  ip link set lo up
  exec "$4/vendor/codex/codex-resources/bwrap" \
    --unshare-all --share-net --die-with-parent --new-session --clearenv \
    --ro-bind /usr/bin /usr/bin --ro-bind /usr/lib /usr/lib --ro-bind /usr/lib64 /usr/lib64 \
    --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
    --dev /dev --proc /proc --tmpfs /tmp --tmpfs /home/empty \
    --ro-bind "$1" /opt/sps --ro-bind "$2" /opt/node/node \
    --ro-bind "$3" /check/tests/runtime.test.mjs --ro-bind "$1/package.json" /check/package.json \
    --chdir /check --setenv PATH /opt/node:/usr/bin:/bin --setenv HOME /home/empty \
    --setenv LANG C.UTF-8 --setenv SPS_MEASURE 1 --setenv SPS_CLI /opt/sps/bin/sps.mjs \
    /bin/bash -ceu "
      test ! -e /home/empty/.codex
      for bin in codex cargo rustc; do
        if command -v \$bin; then exit 1; fi
      done
      ip -o link
      node --test tests/runtime.test.mjs
    "
' fixture "$pkg" "$node" "$PWD/tests/runtime.test.mjs" "$runtime"
