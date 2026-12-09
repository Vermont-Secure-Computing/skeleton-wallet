#!/usr/bin/env sh
# Regenerate PNG icons from the SVG sources (needs rsvg-convert: librsvg).
# icon-small.svg is a simplified drawing for 16/32 px; icon.svg for 48/128 and the Wallet Standard icon.
set -e
cd "$(dirname "$0")/../src/icons"
for s in 48 128; do rsvg-convert -w $s -h $s icon.svg -o icon-$s.png; done
for s in 16 32; do rsvg-convert -w $s -h $s icon-small.svg -o icon-$s.png; done
echo "icons regenerated"
