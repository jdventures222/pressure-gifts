#!/bin/bash
# Draws every pin in static/pins/pins.json that has no PNG yet (or the ids named) on the Mac mini, where headless Chrome
# runs, and copies the PNGs into static/pins/. Run it from the MacBook through the heavy queue, and only when no train
# chain, lane Mini job or 2k hold is on:
#   ~/.claude/scripts/push-quiet-wait.sh --window 86400 && tools/pins/render-on-mini.sh [id ...]
# Uses mini:fyt-affiliate-autopins and removes it when done; render.mjs removes its own Chrome profile.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/pins-work.XXXXXX")
trap 'rm -rf "$WORK"; ssh -o BatchMode=yes mini "rm -rf ~/fyt-affiliate-autopins"' EXIT
node "$ROOT/build.mjs" --out "$WORK/dist" > /dev/null
python3 -I "$ROOT/tools/pins/gen.py" "$WORK/dist" "$WORK/pins" "$@"
cp -R "$WORK/dist/fonts" "$WORK/pins/fonts"
cp "$ROOT/tools/pins/render.mjs" "$WORK/pins/"
rsync -a --delete "$WORK/pins/" mini:fyt-affiliate-autopins/
ssh -o BatchMode=yes mini 'cd ~ && node fyt-affiliate-autopins/render.mjs fyt-affiliate-autopins fyt-affiliate-autopins/out'
rsync -a mini:fyt-affiliate-autopins/out/ "$ROOT/static/pins/"
