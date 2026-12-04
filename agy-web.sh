#!/bin/sh
set -eu
workspace=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec bun "$workspace/agy-web/server.js" "$@"
