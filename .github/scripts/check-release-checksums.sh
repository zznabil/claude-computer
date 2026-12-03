#!/usr/bin/env bash
set -euo pipefail

version="$1"
sha256sum "paotui-$version.tar.gz" "paotui-$version.zip" | diff -u SHA256SUMS -
