#!/usr/bin/env bash
# Generate apps/desktop/build/icon.icns (and the intermediate icon.png and
# icon.iconset/) from the Web shell favicon, using only macOS built-ins
# (`sips` and `iconutil`). `sips` rasterizes the SVG at its declared 50px
# intrinsic size, so this script first rewrites the width/height to 1024 (the
# `viewBox` stays 0 0 50 50, so the vector logo scales losslessly), strips the
# dark-mode `@media` rule so the mark renders with its inline `#000` fill on
# every appearance, and then downsamples to the standard iconset sizes.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
svg="$here/../web/public/favicon.svg"
build_dir="$here/build"
png="$build_dir/icon.png"
iconset="$build_dir/icon.iconset"
icns="$build_dir/icon.icns"

if [[ ! -f "$svg" ]]; then
  echo "gen-icon: favicon not found at $svg" >&2
  exit 1
fi

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
highres_svg="$tmp_dir/icon-1024.svg"

# Remove the prefers-color-scheme override and scale the intrinsic size to 1024.
sed -E \
  -e '/<style>/,/<\/style>/d' \
  -e 's/width="[0-9.]+"/width="1024"/' \
  -e 's/height="[0-9.]+"/height="1024"/' \
  "$svg" > "$highres_svg"

mkdir -p "$build_dir"
sips -s format png "$highres_svg" --out "$png" >/dev/null

rm -rf "$iconset"
mkdir -p "$iconset"
for size in 16 32 128 256 512; do
  double=$((size * 2))
  sips -z "$size" "$size" "$png" --out "$iconset/icon_${size}x${size}.png" >/dev/null
  sips -z "$double" "$double" "$png" --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done

# Prefer the native `iconutil`; fall back to the deterministic Node assembler
# for build environments where iconutil cannot write its intermediate files.
if iconutil -c icns "$iconset" -o "$icns" 2>/dev/null; then
  :
else
  node "$here/scripts/build-icns.mjs" "$iconset" "$icns"
fi
echo "gen-icon: wrote $icns"
