#!/usr/bin/env bash
# Rebuilds assets/fight-demo.gif and assets/how-it-works.gif.
# Needs: node, ffmpeg, ImageMagick (magick), and a Chromium browser
# (Brave by default; set CHROME_PATH to use Chrome or Edge).
set -euo pipefail
cd "$(dirname "$0")"
[ -d node_modules/puppeteer-core ] || npm install --no-save --silent puppeteer-core@23

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# loop_fade <dir> <total frames> <fade frames>: blend the last frames into frame 0
loop_fade() {
  local dir=$1 total=$2 n=$3
  for i in $(seq 0 $((n - 1))); do
    local f; f=$(printf "%s/f%04d.png" "$dir" $((total - n + i)))
    magick "$f" "$dir/f0000.png" -compose blend -define compose:args=$(( (i + 1) * 100 / (n + 1) )) -composite "$f"
  done
}

# to_gif <dir> <fps> <colors> <out> [dither]
to_gif() {
  ffmpeg -v error -y -framerate "$2" -i "$1/f%04d.png" \
    -vf "scale=880:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${3}:stats_mode=full[p];[b][p]paletteuse=dither=${5:-sierra2_4a}:diff_mode=rectangle" \
    "$4"
}

node render.mjs demo.html "$work/demo" 10 25 880 600
to_gif "$work/demo" 25 256 ../fight-demo.gif bayer:bayer_scale=4

node render.mjs how.html "$work/how" 10 12.5 880 460
loop_fade "$work/how" 125 6
to_gif "$work/how" 12.5 128 ../how-it-works.gif

ls -la ../fight-demo.gif ../how-it-works.gif
