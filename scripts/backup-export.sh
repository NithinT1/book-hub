#!/bin/bash
# Optional: save a Markdown copy of your whole library to a folder on your computer — a readable backup that also
# works as a note in Obsidian or any other notes app. Run it by hand, or weekly (see scripts/book-hub-backup.plist.example).
# For a copy that can rebuild the database, also run scripts/backup-db.sh.
#
# Settings live outside the project, in ~/.config/book-hub/backup.conf:
#   HUB_URL="https://book-hub.<your-subdomain>.workers.dev"
#   DEST="$HOME/Documents/Book Hub Library Export.md"
#   TOKEN_FILE="$HOME/.config/book-hub/export-token"   # holds your EXPORT_TOKEN secret (chmod 600)
#
# macOS: a scheduled job may not write into iCloud Drive or Documents ("Operation not permitted"). Pick a folder
# outside them (e.g. ~/.config/book-hub/exports/) or the job fails — and says so, in the log and with exit code 1.
set -euo pipefail
fail() { echo "$(date '+%Y-%m-%d %H:%M') EXPORT FAILED: $*" >&2; exit 1; }
CONF="${BOOK_HUB_CONF:-$HOME/.config/book-hub/backup.conf}"
[ -f "$CONF" ] || fail "missing $CONF — see the comments at the top of this script."
# backup.conf runs as shell code: keep it your own file, private to you (chmod 600).
# shellcheck source=/dev/null
source "$CONF"
: "${HUB_URL:?set HUB_URL in $CONF}" "${DEST:?set DEST in $CONF}" "${TOKEN_FILE:?set TOKEN_FILE in $CONF}"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
# The token goes in on standard input, so it never shows in the process list.
printf 'Authorization: Bearer %s\n' "$(cat "$TOKEN_FILE")" | curl -sf --max-time 60 -H @- "${HUB_URL%/}/api/export.md" -o "$TMP" || fail "couldn't download from $HUB_URL"
grep -q "^# Book Hub Library Export" "$TMP" || fail "the hub didn't return an export (wrong token or address?)" # never overwrite a good copy with an error page
mkdir -p "$(dirname "$DEST")" || fail "can't create the folder for $DEST"
cp "$TMP" "$DEST" || fail "can't write $DEST"
chmod 600 "$DEST" || fail "can't set permissions on $DEST"
echo "$(date '+%Y-%m-%d %H:%M') exported $(wc -l < "$DEST" | tr -d ' ') lines to $DEST"
