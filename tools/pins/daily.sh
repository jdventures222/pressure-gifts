#!/bin/bash
# Hourly on the Mac mini (launchd: bar.pressure.gifts.pins.plist). Adds the day's Pinterest pins to the site's RSS feeds:
# shallow-fetches gh-pages of the site repo with only the deploy key, runs feeds.mjs for today in Los Angeles and, when a
# feed changed, commits as jdventures222 and pushes gh-pages fast-forward only (no force, no tags, no other branch).
# Does nothing when the feeds would not change. Writes one line per run to pins.log.
# Usage: daily.sh [--dry-run]   (--dry-run fetches and writes the feeds in its clone, then commits and pushes nothing)
# Install, after the security review: this file, feeds.mjs and known_hosts (github.com's published host keys, the only
# ones this job trusts) in ~/pressure-gifts-pins/, the deploy key (write access to this one repo only) at
# ~/.ssh/pressure_gifts_deploy.
# For tests only: PINS_REMOTE (a local bare repo), PINS_DATE (YYYY-MM-DD), PINS_HOME (the folder for the clone and log).
set -euo pipefail
DRY=
case "${1:-}" in --dry-run) DRY=1 ;; '') ;; *) echo "usage: daily.sh [--dry-run]" >&2; exit 2 ;; esac
HERE=$(cd "$(dirname "$0")" && pwd)
DIR=${PINS_HOME:-$HOME/pressure-gifts-pins}
REMOTE=${PINS_REMOTE:-git@github.com:jdventures222/pressure-gifts.git}
KEY=$HOME/.ssh/pressure_gifts_deploy
CLONE=$DIR/repo
LOG=$DIR/pins.log
DATE=${PINS_DATE:-$(TZ=America/Los_Angeles date +%Y-%m-%d)}
mkdir -p "$DIR"

outcome=error; line=
trap 'line=$LINENO' ERR
trap 'rc=$?
  [ $rc -eq 0 ] || [ "$outcome" != error ] || outcome="error: exit $rc at line ${line:-?}"
  printf "%s %s%s\n" "$(TZ=America/Los_Angeles date "+%Y-%m-%d %-I:%M:%S %p PT")" "${DRY:+dry-run: }" "$outcome" >> "$LOG"' EXIT

# Only the deploy key, never the agent's or ~/.ssh/config's; only the host keys in this job's known_hosts, never the
# shared ones, and never updated from the server; a stalled connection ends after about a minute. No global or system
# git config, so no hook path, credential helper or URL rewrite reaches this repo.
export GIT_SSH_COMMAND="ssh -F /dev/null -o IdentityFile=\"$KEY\" -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=\"$HERE/known_hosts\" -o GlobalKnownHostsFile=/dev/null -o UpdateHostKeys=no -o ConnectTimeout=30 -o ServerAliveInterval=15 -o ServerAliveCountMax=4"
# With the key file missing, ssh -i would offer ~/.ssh/id_* instead, keys that may reach more than this repo; -o IdentityFile
# never does, and this check says so in the log.
case $REMOTE in git@*) [ -f "$KEY" ] || { outcome="error: no deploy key at $KEY"; exit 1; } ;; esac
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
export GIT_AUTHOR_NAME=jdventures222 GIT_COMMITTER_NAME=jdventures222
export GIT_AUTHOR_EMAIL=264902396+jdventures222@users.noreply.github.com GIT_COMMITTER_EMAIL=264902396+jdventures222@users.noreply.github.com
g() { git -C "$CLONE" "$@"; }

[ -d "$CLONE/.git" ] || { git init -q "$CLONE"; g remote add origin "$REMOTE"; }
# A symlink in the fetched tree checks out as a plain file, so feeds.mjs never reads or writes through one.
g config core.symlinks false
[ "$(g remote get-url origin)" = "$REMOTE" ] || g remote set-url origin "$REMOTE"
g fetch -q --depth 1 --no-tags origin +refs/heads/gh-pages:refs/remotes/origin/gh-pages
g checkout -q -B gh-pages refs/remotes/origin/gh-pages
g reset -q --hard refs/remotes/origin/gh-pages
g clean -q -fdx
tip=$(g rev-parse --short HEAD)

node "$HERE/feeds.mjs" --site "$CLONE" --date "$DATE" --max-new 2 > /dev/null
others=$(g status --porcelain --untracked-files=all | grep -v '^.. feeds/' || true)
[ -z "$others" ] || { outcome="error: feeds.mjs changed $(printf '%s\n' "$others" | wc -l | tr -d ' ') file(s) outside feeds/, first $(printf '%s\n' "$others" | head -n 1)"; exit 1; }
n=$(g status --porcelain --untracked-files=all -- feeds | wc -l | tr -d ' ')
if [ "$n" = 0 ]; then outcome="no change: feeds for $DATE already on $tip"; exit 0; fi
if [ -n "$DRY" ]; then outcome="would push $n feed file(s) for $DATE onto $tip"; exit 0; fi

g add -- feeds
g -c commit.gpgsign=false commit -q --no-verify -m "Pinterest feeds for $DATE"
g push -q --no-verify --no-follow-tags origin HEAD:refs/heads/gh-pages
outcome="pushed $(g rev-parse --short HEAD) onto $tip: $n feed file(s) for $DATE"
