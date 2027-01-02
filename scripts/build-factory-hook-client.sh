#!/bin/sh
# Compiles a checkout's native hook relay client beside the JS that runs it,
# and on macOS the writer-session helper too. scripts/after-pack.js compiles
# a preview's own.
set -eu
cd "$(dirname "$0")/.."
out=dist/main/main/factory
mkdir -p "$out"
case "$(uname -s)" in
  Darwin)
    xcrun clang -O2 -Wall -Wextra -Werror -fobjc-arc -framework Foundation scripts/factory-hook-relay-client.m -o "$out/hook-relay-client"
    xcrun clang -O2 -Wall -Wextra -Werror scripts/factory-writer-session.c -o "$out/writer-session"
    ;;
  Linux)
    cc -O2 -Wall -Wextra -Werror scripts/factory-hook-relay-client-linux.c -o "$out/hook-relay-client"
    ;;
  *)
    echo "build-factory-hook-client: no client for $(uname -s)" >&2
    exit 1
    ;;
esac
# hook-relay.ts runs no client that another account can write, and a compiler
# leaves one group-writable under Ubuntu's own umask.
chmod 755 "$out/hook-relay-client"
