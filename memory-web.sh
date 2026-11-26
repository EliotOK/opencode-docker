#!/bin/sh
set -eu
for arg do
  case "$arg" in
    -h|--help)
      cat <<'EOF'
Usage: ./memory-web.sh [--root DIR] [--space shared|private|both] [--port PORT]

Start the local read-only memory reader.
  --root DIR     Absolute workspace path (default: MEMORY_ROOT or this repository)
  --space SPACE  shared (default), private, or both for a combined timeline
  --port PORT    Loopback HTTP port (default: 14097)
  -h, --help     Print this help and exit without installing or starting anything

Example: ./memory-web.sh --space both --port 14101
EOF
      exit 0 ;;
  esac
done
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
