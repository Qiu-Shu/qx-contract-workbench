#!/bin/sh
# Usage: prepare-python.sh [verified Python archive] [empty build parent]
set -eu
here=$(CDPATH= cd "$(dirname "$0")" && pwd)
repo=$(CDPATH= cd "$here/../../.." && pwd)
build_parent=${2:-"$repo/.local/mac-build"}
archive_name='cpython-3.12.13+20260718-aarch64-apple-darwin-install_only.tar.gz'
archive=${1:-"$build_parent/cache/$archive_name"}
[ "$(uname -s)-$(uname -m)" = Darwin-arm64 ] || { echo 'Requires an Apple Silicon Mac' >&2; exit 1; }
[ ! -e "$build_parent/python" ] || { echo 'Python destination already exists. Use a new build parent.' >&2; exit 1; }
mkdir -p "$build_parent" "$(dirname "$archive")"
if [ ! -f "$archive" ]; then
    curl --fail --location --retry 2 -o "$archive" "https://github.com/astral-sh/python-build-standalone/releases/download/20260718/$archive_name"
fi
actual=$(shasum -a 256 "$archive" | cut -d ' ' -f 1)
[ "$actual" = 62aeee6161d57303a71a138b75fd5cc6fb8c89c4b1d9c7f0a052d89fa0b6652b ] || { echo 'Python archive SHA-256 mismatch' >&2; exit 1; }
staging=$(mktemp -d "$build_parent/.python-XXXXXX")
trap 'rm -rf "$staging"' EXIT
tar -xzf "$archive" -C "$staging"
uv pip sync --python "$staging/python/bin/python3" --break-system-packages --link-mode copy --require-hashes "$here/requirements.lock"
mv "$staging/python" "$build_parent/python"
