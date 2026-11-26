#!/bin/sh
set -eu
workspace=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export MEMORY_ROOT="${MEMORY_ROOT:-$workspace}"
cd "$workspace/memory-web"
# Keep the dependency install and generated assets local to this optional UI.
(
  flock 9
  deps=$(sha256sum package.json bun.lock | sha256sum)
  if [ ! -x node_modules/.bin/vite ] || [ "$(cat node_modules/.memory-web-deps 2>/dev/null || :)" != "$deps" ]; then
    bun install --frozen-lockfile
    echo "$deps" > node_modules/.memory-web-deps
  fi
  build=$(sha256sum package.json bun.lock index.html vite.config.js src/* | sha256sum)
  if [ ! -s dist/index.html ] || [ "$(cat dist/.memory-web-build 2>/dev/null || :)" != "$build" ]; then
    bun --bun run build
    echo "$build" > dist/.memory-web-build
  fi
) 9<package.json
exec bun server.js "$@"
