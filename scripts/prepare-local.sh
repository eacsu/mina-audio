#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
for name in ui charts; do
  package="mina-$name"
  repo="${MINA_LIBS:-..}/$package"
  archive="$repo/artifacts/eacsu-$package-0.5.0-alpha.0.tgz"
  if [[ ! -r "$archive" ]]; then
    echo "请先在 $repo 执行 pnpm pack:ui" >&2
    exit 1
  fi
  mkdir -p "artifacts/$package"
  tar xzf "$archive" --strip-components=1 -C "artifacts/$package"
done
